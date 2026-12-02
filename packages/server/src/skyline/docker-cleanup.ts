import { eq, sql } from "drizzle-orm";
import { scheduledJobs, scheduleJob } from "node-schedule";
import { db } from "../db";
import { member } from "../db/schema";
import { getWebServerSettings, updateWebServerSettings } from "../services/web-server-settings";
import { cleanupSelected } from "../utils/docker/utils";
import { sendDockerCleanupNotifications } from "../utils/notifications/docker-cleanup";
import { ensureSkylineSchema, skylineSettings } from "./db";

/* The daily Docker cleanup of the machine Skyline runs on, with its schedule and scope set from the Docker page.
   Remote servers keep the engine's fixed schedule. */

export interface DockerCleanupSettings {
	/** HH:MM in UTC. */
	time: string;
	/** Days of the week it runs on, 0 = Sunday. */
	days: number[];
	containers: boolean;
	images: boolean;
	builder: boolean;
	volumes: boolean;
	olderThanHours: number;
}

export interface DockerCleanupRun {
	at: string;
	failed: string[];
}

export const DOCKER_CLEANUP_JOB = "docker-cleanup";
const KEY = "docker-cleanup";
const LAST_KEY = "docker-cleanup-last";
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
// Same behaviour as the engine's fixed job: 23:50 UTC every day, volumes kept, 72 h of images and build cache kept.
export const DOCKER_CLEANUP_DEFAULTS: DockerCleanupSettings = { time: "23:50", days: ALL_DAYS, containers: true, images: true, builder: true, volumes: false, olderThanHours: 72 };

const normalize = (v: Partial<DockerCleanupSettings>, base: DockerCleanupSettings): DockerCleanupSettings => {
	const time = typeof v.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v.time) ? v.time : base.time;
	const days = Array.isArray(v.days) ? [...new Set(v.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : base.days;
	const hours = Math.round(Number(v.olderThanHours ?? base.olderThanHours));
	return {
		time,
		days: days.length ? days : base.days,
		containers: typeof v.containers === "boolean" ? v.containers : base.containers,
		images: typeof v.images === "boolean" ? v.images : base.images,
		builder: typeof v.builder === "boolean" ? v.builder : base.builder,
		volumes: typeof v.volumes === "boolean" ? v.volumes : base.volumes,
		olderThanHours: Number.isFinite(hours) ? Math.min(720, Math.max(1, hours)) : base.olderThanHours,
	};
};

const readKey = async (key: string) => {
	await ensureSkylineSchema();
	const [row] = await db.select().from(skylineSettings).where(eq(skylineSettings.key, key));
	return row?.value as unknown;
};

const writeKey = (key: string, value: object) =>
	db
		.insert(skylineSettings)
		.values({ key, value })
		.onConflictDoUpdate({ target: skylineSettings.key, set: { value, updatedAt: sql`now()` } });

export const getDockerCleanupSettings = async () =>
	normalize(((await readKey(KEY)) ?? {}) as Partial<DockerCleanupSettings>, DOCKER_CLEANUP_DEFAULTS);

export const getLastDockerCleanup = async () => ((await readKey(LAST_KEY)) ?? null) as DockerCleanupRun | null;

export const cronOfDockerCleanup = (s: DockerCleanupSettings) => {
	const [hh, mm] = s.time.split(":").map(Number);
	return `${mm} ${hh} * * ${s.days.length === 7 ? "*" : s.days.join(",")}`;
};

export const runLocalDockerCleanup = async () => {
	const s = await getDockerCleanupSettings();
	console.log(`Docker Cleanup ${new Date().toLocaleString()}] Running docker cleanup`);
	const failed = await cleanupSelected(s);
	await writeKey(LAST_KEY, { at: new Date().toISOString(), failed });
	const owner = await db.query.member.findFirst({ where: eq(member.role, "owner") });
	if (owner) await sendDockerCleanupNotifications(owner.organizationId);
	return failed;
};

/** (Re)plans the local cleanup job from the saved settings; cancels it when the cleanup is off. */
export const scheduleLocalDockerCleanup = async () => {
	scheduledJobs[DOCKER_CLEANUP_JOB]?.cancel();
	const web = await getWebServerSettings();
	if (!web?.enableDockerCleanup) return null;
	const s = await getDockerCleanupSettings();
	const job = scheduleJob(DOCKER_CLEANUP_JOB, { rule: cronOfDockerCleanup(s), tz: "Etc/UTC" }, () => {
		void runLocalDockerCleanup().catch((e) => console.error("[Docker cleanup] failed", e));
	});
	const next = job?.nextInvocation();
	return next ? new Date(next.getTime()).toISOString() : null;
};

export const getDockerCleanupState = async () => {
	const web = await getWebServerSettings();
	const next = scheduledJobs[DOCKER_CLEANUP_JOB]?.nextInvocation();
	return {
		enabled: !!web?.enableDockerCleanup,
		settings: await getDockerCleanupSettings(),
		nextRun: next ? new Date(next.getTime()).toISOString() : null,
		lastRun: await getLastDockerCleanup(),
	};
};

export const setDockerCleanup = async (input: { enabled: boolean } & Partial<DockerCleanupSettings>) => {
	const { enabled, ...rest } = input;
	const next = normalize(rest, await getDockerCleanupSettings());
	await writeKey(KEY, next);
	await updateWebServerSettings({ enableDockerCleanup: enabled });
	await scheduleLocalDockerCleanup();
	return getDockerCleanupState();
};
