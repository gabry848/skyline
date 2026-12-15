import { eq } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { quote } from "shell-quote";
import { db } from "../db";
import { applications, compose, libsql, mariadb, mongo, mysql, postgres, redis } from "../db/schema";
import { ServiceConvergenceError, waitForSwarmServiceConvergence } from "../utils/docker/utils";
import { execAsync, execAsyncRemote } from "../utils/process/execAsync";
import { getRemoteDocker } from "../utils/servers/remote-docker";
import { getEntitySettings, setEntitySetting } from "./entity-settings";

/* A service stopped by the user: its containers are gone, everything else stays, and only an explicit
   start or deploy brings it back. */

/** "deploy" fetches the source again (a push arrived while stopped), "redeploy" only applies changed settings. */
export type PendingDeploy = "deploy" | "redeploy";
export type StoppedService = { at: string; pending?: PendingDeploy };

type StatusTable = { table: PgTable; id: AnyPgColumn; status: AnyPgColumn; column: "applicationStatus" | "composeStatus" };
const app = <T extends PgTable & { applicationStatus: AnyPgColumn }>(table: T, id: AnyPgColumn): StatusTable => ({
	table,
	id,
	status: table.applicationStatus,
	column: "applicationStatus",
});
export const STOPPABLE_TYPES = ["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
export type StoppableType = (typeof STOPPABLE_TYPES)[number];
const TABLES: Record<StoppableType, StatusTable> = {
	application: app(applications, applications.applicationId),
	compose: { table: compose, id: compose.composeId, status: compose.composeStatus, column: "composeStatus" },
	postgres: app(postgres, postgres.postgresId),
	mysql: app(mysql, mysql.mysqlId),
	mariadb: app(mariadb, mariadb.mariadbId),
	mongo: app(mongo, mongo.mongoId),
	redis: app(redis, redis.redisId),
	libsql: app(libsql, libsql.libsqlId),
};

const KEY = "stopped";
const keyOf = (type: string, id: string) => `${type}:${id}`;

const setStatus = (type: StoppableType, id: string, status: "stopped" | "done" | "error") => {
	const t = TABLES[type];
	return db.update(t.table).set({ [t.column]: status }).where(eq(t.id, id));
};

export const isServiceStopped = async (type: StoppableType, id: string) => {
	const t = TABLES[type];
	const [row] = await db.select({ status: t.status }).from(t.table).where(eq(t.id, id));
	return row?.status === "stopped";
};

/** Keyed by `type:id`. An entry outlives a failed start, so check the service's status too. */
export const getStoppedServices = (services: { type: string; id: string }[]) =>
	getEntitySettings<StoppedService>(
		"service",
		services.map((s) => keyOf(s.type, s.id)),
		KEY,
	);

const stoppedEntry = async (type: StoppableType, id: string) => (await getStoppedServices([{ type, id }]))[keyOf(type, id)];

export const markServiceStopped = async (type: StoppableType, id: string, pending?: PendingDeploy) => {
	const already = (await isServiceStopped(type, id)) ? await stoppedEntry(type, id) : undefined;
	const entry: StoppedService = { at: already?.at ?? new Date().toISOString() };
	const next = already?.pending === "deploy" ? "deploy" : (pending ?? already?.pending);
	if (next) entry.pending = next;
	await setEntitySetting("service", keyOf(type, id), KEY, entry);
	await setStatus(type, id, "stopped");
};

/** Call once the service runs again. */
export const clearServiceStopped = (type: StoppableType, id: string) => setEntitySetting("service", keyOf(type, id), KEY, null);

/** Whether the service has not run since the user stopped it, e.g. while its first deploy after that is cancelled. */
export const notRunSinceStopped = async (type: StoppableType, id: string) => !!(await stoppedEntry(type, id));

/**
 * For deploys nobody asked for by hand (a push, a changed variable): a stopped service stays stopped and
 * remembers to deploy when it starts. False when the service is not stopped and the deploy should go on.
 */
export const deferDeployWhileStopped = async (type: StoppableType, id: string, pending: PendingDeploy) => {
	if (!(await isServiceStopped(type, id))) return false;
	await markServiceStopped(type, id, pending);
	return true;
};

type SwarmService = { id: string; appName: string; serverId?: string | null };

const scale = async (s: SwarmService, replicas: number) => {
	// Without --detach the command waits for every replica, forever when the container keeps crashing.
	const command = `docker service scale --detach ${quote([`${s.appName}=${replicas}`])}`;
	await (s.serverId ? execAsyncRemote(s.serverId, command) : execAsync(command));
};

const missing = async (inspect: () => Promise<unknown>) => {
	try {
		await inspect();
		return false;
	} catch (error) {
		if ((error as { statusCode?: number }).statusCode === 404) return true;
		throw error;
	}
};

const STOP_WAIT_MS = 60_000;

export const stopSwarmService = async (type: StoppableType, s: SwarmService, pending?: PendingDeploy) => {
	const docker = await getRemoteDocker(s.serverId);
	if (await missing(() => docker.getService(s.appName).inspect())) throw new Error("This service has no deployment to stop");
	await scale(s, 0);
	// A start right after must not find the old container still writing to the same volume.
	const deadline = Date.now() + STOP_WAIT_MS;
	while (Date.now() < deadline) {
		const tasks = await docker.listTasks({ filters: JSON.stringify({ service: [s.appName] }) });
		if (!tasks.some((t) => t.Status?.State === "running")) break;
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	await markServiceStopped(type, s.id, pending);
};

/**
 * Starts a service where its last deployment left it. Returns the deploy it needs instead when that is not
 * enough: something changed while it was stopped, or Docker no longer has the service or the image built here.
 */
export const startSwarmService = async (
	type: StoppableType,
	s: SwarmService & { replicas: number; builtHere?: boolean },
): Promise<PendingDeploy | null> => {
	const pending = (await stoppedEntry(type, s.id))?.pending;
	if (pending) return pending;
	const docker = await getRemoteDocker(s.serverId);
	const service = docker.getService(s.appName);
	if (await missing(() => service.inspect())) return "redeploy";
	if (s.builtHere) {
		const image: string = (await service.inspect()).Spec?.TaskTemplate?.ContainerSpec?.Image ?? "";
		if (await missing(() => docker.getImage(image).inspect())) return "redeploy";
	}
	await scale(s, Math.max(1, s.replicas));
	try {
		await waitForSwarmServiceConvergence(s.appName, s.serverId, { timeoutMs: 60_000, intervalMs: 1_000 });
	} catch (error) {
		if (error instanceof ServiceConvergenceError) await setStatus(type, s.id, "error");
		throw error;
	}
	await setStatus(type, s.id, "done");
	await clearServiceStopped(type, s.id);
	return null;
};

/** Docker restarts `restart: always` containers when the machine boots, even those stopped by hand. */
export const keepStoppedComposesDown = async () => {
	const rows = await db.query.compose.findMany({
		where: eq(compose.composeStatus, "stopped"),
		columns: { appName: true, serverId: true, composeType: true },
	});
	for (const row of rows) {
		if (row.composeType !== "docker-compose") continue;
		const command = `docker compose -p ${quote([row.appName])} stop`;
		await (row.serverId ? execAsyncRemote(row.serverId, command) : execAsync(command)).catch((error) => {
			console.error(`Failed to keep ${row.appName} stopped:`, error);
		});
	}
};
