import { appsWildcardDomain } from "./names";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { paths } from "../constants";
import { db } from "../db";
import {
	applications,
	compose,
	environments,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	redis,
} from "../db/schema";
import { createApplication } from "../services/application";
import { createCompose } from "../services/compose";
import { createDomain, generateTraefikMeDomain } from "../services/domain";
import { createLibsql, deployLibsql } from "../services/libsql";
import { createMariadb, deployMariadb } from "../services/mariadb";
import { createMongo, deployMongo } from "../services/mongo";
import { createMount } from "../services/mount";
import { createMysql, deployMySql } from "../services/mysql";
import { createPostgres, deployPostgres } from "../services/postgres";
import { createRedirect } from "../services/redirect";
import { createRedis, deployRedis } from "../services/redis";
import { createSecurity } from "../services/security";
import {
	getMariadbBackupCommand,
	getMysqlBackupCommand,
	getPostgresBackupCommand,
	getServiceContainerCommand,
} from "../utils/backups/utils";
import { rebuildDatabase } from "../utils/databases/rebuild";
import { execAsync, execAsyncRemote } from "../utils/process/execAsync";
import {
	getMariadbRestoreCommand,
	getMysqlRestoreCommand,
	getPostgresRestoreCommand,
	stripDatabaseSwitchCommand,
} from "../utils/restore/utils";
import { removeTraefikConfig, removeTraefikConfigRemote } from "../utils/traefik/application";
import { dbSnapshots, ensureSkylineSchema } from "./db";
import { getEntitySettings, setEntitySetting } from "./entity-settings";
import { getServiceCommands, setServiceCommands } from "./service-commands";
import { getServiceIcons, setServiceIcon } from "./service-icons";
import {
	getPrSettings,
	getPrSettingsMany,
	getServicePrEnabled,
	PR_DEFAULTS,
	type PrEnvironmentSettings,
	productionKeyOf,
	savePrSettings,
} from "./pr-settings";
import { saveStagedChange } from "./staged";

export const PR_SERVICE_TYPES = ["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
export type PrServiceType = (typeof PR_SERVICE_TYPES)[number];
export const PR_DATABASE_TYPES = ["postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
export type PrDatabaseType = (typeof PR_DATABASE_TYPES)[number];
/** Databases Skyline can dump and restore; Redis and libSQL always start empty. */
export const SNAPSHOT_TYPES = ["postgres", "mysql", "mariadb", "mongo"] as const;
export type SnapshotType = (typeof SNAPSHOT_TYPES)[number];

const isDatabaseType = (t: string): t is PrDatabaseType => (PR_DATABASE_TYPES as readonly string[]).includes(t);
const isSnapshotType = (t: string): t is SnapshotType => (SNAPSHOT_TYPES as readonly string[]).includes(t);

export const idKeyOf = (t: PrServiceType) => (t === "application" ? "applicationId" : `${t}Id`);
export const serviceKeyOf = (t: PrServiceType, id: string) => `${t}:${id}`;
export const parseServiceKey = (key: string) => {
	const i = key.indexOf(":");
	return { type: key.slice(0, i) as PrServiceType, id: key.slice(i + 1) };
};

const TABLES = { application: applications, compose, postgres, mysql, mariadb, mongo, redis, libsql } as const;

/* Dokploy keeps each git provider's branch in its own column. */
const BRANCH_COLUMN: Record<string, string> = {
	github: "branch",
	gitlab: "gitlabBranch",
	bitbucket: "bitbucketBranch",
	gitea: "giteaBranch",
	git: "customGitBranch",
};

type Row = Record<string, any> & { appName: string; name: string; serverId?: string | null };
export type EnvService = { type: PrServiceType; id: string; key: string; row: Row };

export const loadEnvironmentServices = async (environmentId: string): Promise<EnvService[]> => {
	const [apps, composes, pgs, mys, mds, mgs, rds, lbs] = await Promise.all([
		db.query.applications.findMany({
			where: eq(applications.environmentId, environmentId),
			with: { domains: true, mounts: true, redirects: true, security: true, ports: true },
		}),
		db.query.compose.findMany({ where: eq(compose.environmentId, environmentId), with: { domains: true, mounts: true } }),
		db.query.postgres.findMany({ where: eq(postgres.environmentId, environmentId), with: { mounts: true } }),
		db.query.mysql.findMany({ where: eq(mysql.environmentId, environmentId), with: { mounts: true } }),
		db.query.mariadb.findMany({ where: eq(mariadb.environmentId, environmentId), with: { mounts: true } }),
		db.query.mongo.findMany({ where: eq(mongo.environmentId, environmentId), with: { mounts: true } }),
		db.query.redis.findMany({ where: eq(redis.environmentId, environmentId), with: { mounts: true } }),
		db.query.libsql.findMany({ where: eq(libsql.environmentId, environmentId), with: { mounts: true } }),
	]);
	const out: EnvService[] = [];
	const push = (type: PrServiceType, rows: Row[]) => {
		for (const row of rows) {
			const id = String(row[idKeyOf(type)]);
			out.push({ type, id, key: serviceKeyOf(type, id), row });
		}
	};
	push("application", apps as Row[]);
	push("compose", composes as Row[]);
	push("postgres", pgs as Row[]);
	push("mysql", mys as Row[]);
	push("mariadb", mds as Row[]);
	push("mongo", mgs as Row[]);
	push("redis", rds as Row[]);
	push("libsql", lbs as Row[]);
	return out;
};

export const findProductionEnvironment = async (projectId: string) => {
	const rows = await db.query.environments.findMany({ where: eq(environments.projectId, projectId) });
	return rows.find((e) => e.isDefault) ?? rows.find((e) => e.name === "production") ?? null;
};

/** The settings with the development environment checked: a deleted environment clears the link. */
export const resolvePrSettings = async (projectId: string) => {
	const s = await getPrSettings(projectId);
	if (!s.environmentId) return s;
	const env = await db.query.environments.findFirst({ where: eq(environments.environmentId, s.environmentId) });
	if (env && env.projectId === projectId) return s;
	return savePrSettings(projectId, { enabled: false, environmentId: null, twins: {} });
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Replaces whole-word references (service hostnames, generated domains) in one pass, so a
 * replacement is never replaced again.
 */
export const rewriteReferences = (text: string | null | undefined, map: Map<string, string>) => {
	if (!text || !map.size) return text ?? null;
	const keys = [...map.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
	if (!keys.length) return text;
	const re = new RegExp(`(^|[^\\w-])(${keys.map(escapeRe).join("|")})(?=[^\\w-]|$)`, "gm");
	return text.replace(re, (_, pre: string, hit: string) => `${pre}${map.get(hit) ?? hit}`);
};

/** A copied volume never keeps its production name: development would mount production data. */
export const developmentVolumeName = (volumeName: string, prodAppName: string, devAppName: string, suffix: string) =>
	volumeName.startsWith(prodAppName) ? `${devAppName}${volumeName.slice(prodAppName.length)}` : `${volumeName}-${suffix}`;

const baseAppName = (appName: string) => (appName.includes("-") ? appName.slice(0, appName.lastIndexOf("-")) : appName);

export const isGeneratedHost = (host: string, wildcard = appsWildcardDomain()) => {
	const base = wildcard?.replace(/^\*\./, "").trim().toLowerCase();
	const h = host.toLowerCase();
	return (!!base && h.endsWith(`.${base}`)) || /\.(traefik\.me|sslip\.io|nip\.io)$/.test(h);
};

const STRIP = new Set([
	"createdAt",
	"refreshToken",
	"applicationStatus",
	"composeStatus",
	"domains",
	"mounts",
	"redirects",
	"security",
	"ports",
	"previewDeployments",
	"backups",
	"deployments",
	"environment",
	"server",
	"buildServer",
	"github",
	"gitlab",
	"bitbucket",
	"gitea",
	"registry",
	"rollbackRegistry",
	"buildRegistry",
	"customGitSSHKey",
]);
const MOUNT_FKS = ["mountId", "applicationId", "composeId", "libsqlId", "mariadbId", "mongoId", "mysqlId", "postgresId", "redisId"];

const CREATE: Record<PrServiceType, (input: never) => Promise<Record<string, any>>> = {
	application: createApplication as never,
	compose: createCompose as never,
	postgres: createPostgres as never,
	mysql: createMysql as never,
	mariadb: createMariadb as never,
	mongo: createMongo as never,
	redis: createRedis as never,
	libsql: createLibsql as never,
};

const DEPLOY: Record<PrDatabaseType, (id: string) => Promise<unknown>> = {
	postgres: (id) => deployPostgres(id),
	mysql: (id) => deployMySql(id),
	mariadb: (id) => deployMariadb(id),
	mongo: (id) => deployMongo(id),
	redis: (id) => deployRedis(id),
	libsql: (id) => deployLibsql(id),
};

export interface CopyReport {
	copied: { key: string; name: string; type: PrServiceType }[];
	/** Things that were deliberately not copied, in plain words for the UI. */
	skipped: string[];
}

export interface CopyContext {
	projectId: string;
	organizationId: string;
	userId: string;
	devEnvironmentId: string;
	settings: PrEnvironmentSettings;
	serviceEnabled: Record<string, boolean>;
	/** Duplicate inside the source environment: keep the name apart and the preview settings as they are. */
	duplicate?: boolean;
}

const wildcardBase = () => appsWildcardDomain()?.replace(/^\*\./, "").trim() || null;

/** Preview settings of a development copy: previews get a generated URL of their own. */
const previewFields = (row: Row, enabled: boolean) => {
	const base = wildcardBase();
	const firstDomain = (row.domains as Row[] | undefined)?.[0];
	return {
		isPreviewDeploymentsActive: row.sourceType === "github" && enabled,
		previewWildcard: base ? `*.${base}` : row.previewWildcard,
		previewHttps: base ? true : row.previewHttps,
		previewCertificateType: base ? "letsencrypt" : row.previewCertificateType,
		previewPort: firstDomain?.port ?? row.previewPort,
	};
};

export const copyService = async (src: EnvService, ctx: CopyContext, usedHosts: Set<string>, report: CopyReport) => {
	const { type, row } = src;
	const fields: Record<string, unknown> = Object.fromEntries(
		Object.entries(row).filter(([k]) => !STRIP.has(k) && k !== idKeyOf(type)),
	);
	fields.appName = baseAppName(row.appName);
	fields.environmentId = ctx.devEnvironmentId;
	if (isDatabaseType(type)) fields.externalPort = null;
	const branchCol = BRANCH_COLUMN[row.sourceType as string];
	if (ctx.settings.branch && branchCol && (type === "application" || type === "compose")) fields[branchCol] = ctx.settings.branch;
	if (ctx.duplicate) fields.name = `${row.name} (copy)`;
	else if (type === "application") Object.assign(fields, previewFields(row, ctx.serviceEnabled[src.key] !== false));

	const created = await CREATE[type](fields as never);
	const newId = String(created[idKeyOf(type)]);
	const devAppName = String(created.appName);
	const suffix = ctx.settings.volumeSuffix ?? "dev";
	const icon = Object.values(await getServiceIcons([{ type, id: String(row[idKeyOf(type)]) }]))[0];
	if (icon) await setServiceIcon(type, newId, icon);

	for (const m of (row.mounts as Row[] | undefined) ?? []) {
		if (m.type === "bind") {
			report.skipped.push(`${row.name}: bind mount ${m.hostPath} → ${m.mountPath} (it would share host files with ${ctx.duplicate ? "the original" : "production"})`);
			continue;
		}
		const rest = Object.fromEntries(Object.entries(m).filter(([k]) => !MOUNT_FKS.includes(k)));
		await createMount({
			...rest,
			volumeName: m.type === "volume" && m.volumeName ? developmentVolumeName(m.volumeName, row.appName, devAppName, suffix) : m.volumeName,
			serviceId: newId,
			serviceType: type,
		} as never);
	}

	const hosts = new Map<string, string>();
	if (type === "application" || type === "compose") {
		const domains = (row.domains as Row[] | undefined) ?? [];
		for (const [i, d] of domains.entries()) {
			if (!isGeneratedHost(d.host)) {
				report.skipped.push(`${row.name}: custom domain ${d.host}`);
				continue;
			}
			const label = [devAppName, type === "compose" ? d.serviceName : null, i > 0 ? String(i + 1) : null].filter(Boolean).join("-");
			let host = await generateTraefikMeDomain(label, ctx.userId, row.serverId ?? undefined);
			for (let n = 2; usedHosts.has(host); n++) host = await generateTraefikMeDomain(`${label}-${n}`, ctx.userId, row.serverId ?? undefined);
			usedHosts.add(host);
			hosts.set(d.host, host);
			await createDomain({
				host,
				path: d.path,
				port: d.port,
				https: d.https,
				certificateType: d.certificateType,
				customCertResolver: d.customCertResolver,
				customEntrypoint: d.customEntrypoint,
				serviceName: d.serviceName,
				internalPath: d.internalPath,
				stripPath: d.stripPath,
				middlewares: d.middlewares,
				forwardAuthEnabled: d.forwardAuthEnabled,
				domainType: type,
				...(type === "application" ? { applicationId: newId } : { composeId: newId }),
			} as never);
		}
	}

	if (type === "application") {
		const commands = await getServiceCommands(String(row.applicationId));
		if (Object.keys(commands).length) await setServiceCommands(newId, commands);
		for (const r of (row.redirects as Row[] | undefined) ?? []) {
			const { redirectId, uniqueConfigKey, createdAt, applicationId, ...rest } = r;
			await createRedirect({ ...rest, applicationId: newId } as never);
		}
		for (const sec of (row.security as Row[] | undefined) ?? []) {
			const { securityId, createdAt, applicationId, ...rest } = sec;
			await createSecurity({ ...rest, applicationId: newId } as never);
		}
		for (const p of (row.ports as Row[] | undefined) ?? []) {
			report.skipped.push(`${row.name}: published port ${p.publishedPort} (in use by ${ctx.duplicate ? "the original" : "production"})`);
		}
	}
	if (isDatabaseType(type) && row.externalPort) report.skipped.push(`${row.name}: external port ${row.externalPort} (in use by ${ctx.duplicate ? "the original" : "production"})`);
	if (type === "compose" && /(^|\n)\s*ports\s*:/.test(String(row.composeFile ?? ""))) {
		report.skipped.push(`${row.name}: the compose file publishes ports; change them before deploying ${ctx.duplicate ? "the copy" : "development"}`);
	}

	report.copied.push({ key: serviceKeyOf(type, newId), name: row.name, type });
	return { key: serviceKeyOf(type, newId), id: newId, type, appName: devAppName, serverId: row.serverId ?? null, hosts, row };
};

type Copied = Awaited<ReturnType<typeof copyService>>;

const stageFirstDeploy = async (ctx: CopyContext, c: Copied) => {
	const idKey = idKeyOf(c.type);
	const redeploy = isDatabaseType(c.type)
		? [{ path: "rw.prDeployDatabase", input: { type: c.type, id: c.id } }]
		: [{ path: `${c.type}.deploy`, input: { [idKey]: c.id } }];
	const undo =
		c.type === "application"
			? [{ path: "application.delete", input: { applicationId: c.id } }]
			: c.type === "compose"
				? [{ path: "compose.delete", input: { composeId: c.id, deleteVolumes: true } }]
				: [{ path: `${c.type}.remove`, input: { [idKey]: c.id } }];
	await saveStagedChange({
		id: `${ctx.projectId}:new:${c.type}:${c.id}`,
		organizationId: ctx.organizationId,
		userId: ctx.userId,
		projectId: ctx.projectId,
		environmentId: ctx.devEnvironmentId,
		serviceKey: c.key,
		label: "New service",
		detail: { serviceName: c.row.name, to: "first deploy" },
		op: { apply: [], redeploy, undo },
	});
};

/**
 * Copies production services into development. Variables that reference a production service
 * (its hostname or generated domain) are rewritten to the development copy.
 */
const copyServices = async (
	ctx: CopyContext,
	sources: EnvService[],
	existing: { prodAppName: string; devAppName: string }[],
	report: CopyReport,
) => {
	const usedHosts = new Set<string>();
	const done: Copied[] = [];
	try {
		for (const src of sources) done.push(await copyService(src, ctx, usedHosts, report));
	} catch (error) {
		await discardCopies(done);
		throw error;
	}
	const map = new Map<string, string>();
	for (const e of existing) map.set(e.prodAppName, e.devAppName);
	for (const c of done) {
		map.set(c.row.appName, c.appName);
		for (const [from, to] of c.hosts) map.set(from, to);
	}
	for (const c of done) {
		const patch: Record<string, unknown> = { env: rewriteReferences(c.row.env, map) };
		if (c.type === "application") {
			patch.buildArgs = rewriteReferences(c.row.buildArgs, map);
			patch.buildSecrets = rewriteReferences(c.row.buildSecrets, map);
			patch.previewEnv = rewriteReferences(c.row.previewEnv, map);
		}
		const table = TABLES[c.type] as typeof applications;
		await db
			.update(table)
			.set(patch as never)
			.where(eq((table as unknown as Record<string, typeof applications.applicationId>)[idKeyOf(c.type)]!, c.id));
		await stageFirstDeploy(ctx, c);
	}
	return { done, map };
};

const discardCopies = async (done: Copied[]) => {
	for (const c of done) {
		const table = TABLES[c.type] as typeof applications;
		await db
			.delete(table)
			.where(eq((table as unknown as Record<string, typeof applications.applicationId>)[idKeyOf(c.type)]!, c.id))
			.catch(() => {});
		if (c.type === "application") {
			await (c.serverId ? removeTraefikConfigRemote(c.appName, c.serverId) : removeTraefikConfig(c.appName)).catch(() => {});
		}
	}
};

export const createDevelopmentEnvironment = async (input: {
	projectId: string;
	organizationId: string;
	userId: string;
	name: string;
	branch: string | null;
	databases: PrEnvironmentSettings["databases"];
	snapshotId: string | null;
	resetOnPullRequest: boolean;
}) => {
	const current = await resolvePrSettings(input.projectId);
	if (current.environmentId) throw new Error("This project already has a development environment for pull requests");
	const production = await findProductionEnvironment(input.projectId);
	if (!production) throw new Error("The project has no production environment");
	const taken = await db.query.environments.findFirst({
		where: and(eq(environments.projectId, input.projectId), eq(environments.name, input.name)),
	});
	if (taken) throw new Error(`An environment named "${input.name}" already exists`);

	const sources = await loadEnvironmentServices(production.environmentId);
	const [dev] = await db
		.insert(environments)
		.values({
			name: input.name,
			description: "Pull requests are deployed here",
			projectId: input.projectId,
			env: production.env,
		})
		.returning();
	if (!dev) throw new Error("Could not create the development environment");

	const settings: PrEnvironmentSettings = {
		...current,
		enabled: true,
		environmentId: dev.environmentId,
		branch: input.branch,
		databases: input.databases,
		snapshotId: input.databases === "snapshot" ? input.snapshotId : null,
		resetOnPullRequest: input.resetOnPullRequest,
		volumeSuffix: `dev${randomUUID().slice(0, 6)}`,
		twins: {},
	};
	const ctx: CopyContext = {
		projectId: input.projectId,
		organizationId: input.organizationId,
		userId: input.userId,
		devEnvironmentId: dev.environmentId,
		settings,
		serviceEnabled: await getServicePrEnabled(sources.map((s) => s.key)),
	};
	const report: CopyReport = { copied: [], skipped: [] };
	let result: Awaited<ReturnType<typeof copyServices>>;
	try {
		result = await copyServices(ctx, sources, [], report);
	} catch (error) {
		await db.delete(environments).where(eq(environments.environmentId, dev.environmentId));
		throw error;
	}
	await db
		.update(environments)
		.set({ env: rewriteReferences(production.env, result.map) ?? "" })
		.where(eq(environments.environmentId, dev.environmentId));
	const twins = Object.fromEntries(result.done.map((c, i) => [sources[i]!.key, c.key]));
	await savePrSettings(input.projectId, { ...settings, twins });
	return { environmentId: dev.environmentId, ...report };
};

/** Copies production services that development does not have yet, e.g. a service added later. */
export const syncDevelopmentEnvironment = async (input: { projectId: string; organizationId: string; userId: string }) => {
	const s = await resolvePrSettings(input.projectId);
	if (!s.environmentId) throw new Error("Create the development environment first");
	const production = await findProductionEnvironment(input.projectId);
	if (!production) throw new Error("The project has no production environment");
	const [prod, dev] = await Promise.all([
		loadEnvironmentServices(production.environmentId),
		loadEnvironmentServices(s.environmentId),
	]);
	const devByKey = new Map(dev.map((d) => [d.key, d]));
	const twins = Object.fromEntries(Object.entries(s.twins).filter(([p, d]) => devByKey.has(d) && prod.some((x) => x.key === p)));
	const missing = prod.filter((p) => !twins[p.key]);
	const existing = Object.entries(twins).map(([p, d]) => ({
		prodAppName: prod.find((x) => x.key === p)!.row.appName,
		devAppName: devByKey.get(d)!.row.appName,
	}));
	const report: CopyReport = { copied: [], skipped: [] };
	if (missing.length) {
		const ctx: CopyContext = {
			...input,
			devEnvironmentId: s.environmentId,
			settings: s,
			serviceEnabled: await getServicePrEnabled(missing.map((m) => m.key)),
		};
		const { done } = await copyServices(ctx, missing, existing, report);
		done.forEach((c, i) => {
			twins[missing[i]!.key] = c.key;
		});
	}
	await savePrSettings(input.projectId, { twins });
	return report;
};

const setPreviewFlag = async (developmentKey: string, on: boolean) => {
	const { type, id } = parseServiceKey(developmentKey);
	if (type !== "application") return;
	const [row] = await db
		.select({ sourceType: applications.sourceType })
		.from(applications)
		.where(eq(applications.applicationId, id));
	if (!row) return;
	await db
		.update(applications)
		.set({ isPreviewDeploymentsActive: on && row.sourceType === "github" })
		.where(eq(applications.applicationId, id));
};

/** Applies the project and per-service switches to the preview flag of every development copy. */
export const applyPreviewFlags = async (projectId: string) => {
	const s = await resolvePrSettings(projectId);
	const enabled = await getServicePrEnabled(Object.keys(s.twins));
	for (const [prodKey, devKey] of Object.entries(s.twins)) await setPreviewFlag(devKey, s.enabled && enabled[prodKey] !== false);
};

/** Points the development services at a branch (null: their production branch) and stages a deploy of each. */
export const setDevelopmentBranch = async (
	input: { projectId: string; organizationId: string; userId: string },
	branch: string | null,
) => {
	const s = await savePrSettings(input.projectId, { branch });
	if (!s.environmentId) return 0;
	const production = await findProductionEnvironment(input.projectId);
	const prod = production ? await loadEnvironmentServices(production.environmentId) : [];
	const dev = await loadEnvironmentServices(s.environmentId);
	let changed = 0;
	for (const d of dev) {
		if (d.type !== "application" && d.type !== "compose") continue;
		const col = BRANCH_COLUMN[d.row.sourceType as string];
		if (!col) continue;
		const prodKey = productionKeyOf(s, d.key);
		const want = branch ?? prod.find((p) => p.key === prodKey)?.row[col] ?? null;
		if (!want || want === d.row[col]) continue;
		const table = TABLES[d.type] as typeof applications;
		await db
			.update(table)
			.set({ [col]: want } as never)
			.where(eq((table as unknown as Record<string, typeof applications.applicationId>)[idKeyOf(d.type)]!, d.id));
		await saveStagedChange({
			id: `${input.projectId}:${d.key}:set:PR branch`,
			organizationId: input.organizationId,
			userId: input.userId,
			projectId: input.projectId,
			environmentId: s.environmentId,
			serviceKey: d.key,
			label: "Branch",
			detail: { serviceName: d.row.name, from: d.row[col] ?? undefined, to: want },
			op: { apply: [], redeploy: [{ path: `${d.type}.deploy`, input: { [idKeyOf(d.type)]: d.id } }] },
		});
		changed++;
	}
	return changed;
};

export interface SnapshotItem {
	key: string;
	type: SnapshotType;
	name: string;
	serverId: string | null;
	file: string | null;
	bytes: number | null;
	error: string | null;
}
export type DbSnapshot = typeof dbSnapshots.$inferSelect & { items: SnapshotItem[] };

const run = (serverId: string | null, command: string) =>
	serverId ? execAsyncRemote(serverId, command) : execAsync(command, { shell: "/bin/bash" });

const errText = (e: unknown) => {
	const any = e as { stderr?: string; message?: string };
	return String(any?.stderr || any?.message || e).trim().split("\n").slice(-4).join("\n").slice(0, 800);
};

const snapshotDir = (serverId: string | null, snapshotId: string) => `${paths(!!serverId).BASE_PATH}/skyline/snapshots/${snapshotId}`;

const findContainer = (appName: string) =>
	`CONTAINER_ID=$(${getServiceContainerCommand(appName)}); if [ -z "$CONTAINER_ID" ]; then echo "The database is not running" >&2; exit 1; fi`;

const dumpCommand = (type: SnapshotType, r: Row) => {
	switch (type) {
		case "postgres":
			return getPostgresBackupCommand(r.databaseName, r.databaseUser);
		case "mysql":
			return getMysqlBackupCommand(r.databaseName, r.databaseRootPassword);
		case "mariadb":
			return getMariadbBackupCommand(r.databaseName, r.databaseUser, r.databasePassword);
		case "mongo":
			// Dokploy's Mongo services have no database name: dump them all, restore all but the system ones
			return `docker exec ${credentials(r)} -i $CONTAINER_ID sh -c 'mongodump -u "$DB_USER" -p "$DB_PASS" --authenticationDatabase admin --archive --gzip'`;
	}
};

const credentials = (r: Row) =>
	`-e DB_NAME=${quote([String(r.databaseName ?? "")])} -e DB_USER=${quote([String(r.databaseUser ?? "")])} -e DB_PASS=${quote([String(r.databasePassword ?? r.databaseRootPassword ?? "")])} -e DB_ROOT=${quote([String(r.databaseRootPassword ?? "")])}`;

/* The images' init scripts run a temporary server that only listens on the socket or on
   127.0.0.1; probing over TCP (mongo: the container's own hostname) waits for the real one. */
const READY_PROBE: Record<SnapshotType, string> = {
	postgres: `pg_isready -q -h 127.0.0.1 -U "$DB_USER" -d "$DB_NAME"`,
	mysql: `mysqladmin ping -h 127.0.0.1 -uroot -p"$DB_ROOT" --silent`,
	mariadb: `if command -v mariadb-admin >/dev/null; then mariadb-admin ping -h 127.0.0.1 -u"$DB_USER" -p"$DB_PASS" --silent; else mysqladmin ping -h 127.0.0.1 -u"$DB_USER" -p"$DB_PASS" --silent; fi`,
	mongo: `mongosh --quiet --host "$(hostname)" -u "$DB_USER" -p "$DB_PASS" --authenticationDatabase admin --eval "db.runCommand({ ping: 1 }).ok"`,
};

const waitReadyCommand = (type: SnapshotType, r: Row) =>
	`for i in $(seq 1 60); do CONTAINER_ID=$(${getServiceContainerCommand(r.appName)}); if [ -n "$CONTAINER_ID" ] && docker exec ${credentials(r)} $CONTAINER_ID sh -c ${quote([READY_PROBE[type]])} >/dev/null 2>&1; then exit 0; fi; sleep 3; done; echo "The database did not become ready in 3 minutes" >&2; exit 1`;

const restoreCommand = (type: SnapshotType, r: Row, file: string) => {
	const f = quote([file]);
	switch (type) {
		case "postgres":
			return `gunzip -t ${f} && gunzip -c ${f} | ${getPostgresRestoreCommand(r.databaseName, r.databaseUser)}`;
		case "mysql":
			return `gunzip -t ${f} && gunzip -c ${f} | ${getMysqlRestoreCommand(r.databaseName, r.databaseRootPassword)}`;
		case "mariadb":
			return `gunzip -t ${f} && gunzip -c ${f} | ${stripDatabaseSwitchCommand} | ${getMariadbRestoreCommand(r.databaseName, r.databaseUser, r.databasePassword)}`;
		case "mongo":
			// mongodump --archive --gzip compresses inside the archive, so the file is not a gzip stream
			return `docker exec ${credentials(r)} -i $CONTAINER_ID sh -c 'mongorestore --username "$DB_USER" --password "$DB_PASS" --authenticationDatabase admin --nsExclude "admin.*" --nsExclude "config.*" --nsExclude "local.*" --archive --gzip --drop' < ${f}`;
	}
};

const findDatabaseRow = async (type: PrDatabaseType, id: string) => {
	const table = TABLES[type] as typeof postgres;
	const [row] = await db
		.select()
		.from(table)
		.where(eq((table as unknown as Record<string, typeof postgres.postgresId>)[idKeyOf(type)]!, id));
	return (row as Row | undefined) ?? null;
};

export const findDatabaseProject = async (type: PrDatabaseType, id: string) => {
	const row = await findDatabaseRow(type, id);
	if (!row) return null;
	const [env] = await db
		.select({ projectId: environments.projectId })
		.from(environments)
		.where(eq(environments.environmentId, String(row.environmentId)));
	return env?.projectId ?? null;
};

export const listSnapshots = async (projectId: string) => {
	await ensureSkylineSchema();
	return (await db
		.select()
		.from(dbSnapshots)
		.where(eq(dbSnapshots.projectId, projectId))
		.orderBy(desc(dbSnapshots.createdAt))) as DbSnapshot[];
};

export const findSnapshot = async (snapshotId: string) => {
	await ensureSkylineSchema();
	const [row] = await db.select().from(dbSnapshots).where(eq(dbSnapshots.id, snapshotId));
	return (row as DbSnapshot | undefined) ?? null;
};

/** Dumps every Postgres, MySQL, MariaDB and MongoDB service of an environment, in the background. */
export const createSnapshot = async (input: { projectId: string; environmentId: string; userId: string; label: string | null }) => {
	await ensureSkylineSchema();
	const services = (await loadEnvironmentServices(input.environmentId)).filter((s) => isSnapshotType(s.type));
	if (!services.length) throw new Error("This environment has no Postgres, MySQL, MariaDB or MongoDB database to snapshot");
	const id = randomUUID();
	const items: SnapshotItem[] = services.map((s) => ({
		key: s.key,
		type: s.type as SnapshotType,
		name: s.row.name,
		serverId: s.row.serverId ?? null,
		file: null,
		bytes: null,
		error: null,
	}));
	const [row] = await db
		.insert(dbSnapshots)
		.values({
			id,
			projectId: input.projectId,
			environmentId: input.environmentId,
			label: input.label,
			status: "creating",
			items,
			createdBy: input.userId,
		})
		.returning();
	void (async () => {
		for (const [i, s] of services.entries()) {
			const item = items[i]!;
			const dir = snapshotDir(item.serverId, id);
			const file = `${dir}/${s.type}-${s.id}.dump`;
			try {
				const { stdout } = await run(
					item.serverId,
					`set -e; mkdir -p ${quote([dir])}; ${findContainer(s.row.appName)}; ${dumpCommand(item.type, s.row)} > ${quote([`${file}.part`])}; mv ${quote([`${file}.part`])} ${quote([file])}; wc -c < ${quote([file])}`,
				);
				item.file = file;
				item.bytes = Number.parseInt(stdout.trim(), 10) || 0;
			} catch (e) {
				item.error = errText(e);
			}
		}
		const ok = items.filter((x) => x.file).length;
		await db
			.update(dbSnapshots)
			.set({
				items,
				status: ok ? "ready" : "error",
				error: ok ? null : "No database could be dumped",
			})
			.where(eq(dbSnapshots.id, id));
	})().catch((e) => console.error("Skyline snapshot failed:", e));
	return row as DbSnapshot;
};

export const deleteSnapshot = async (snapshotId: string) => {
	const snap = await findSnapshot(snapshotId);
	if (!snap) return;
	for (const serverId of new Set(snap.items.map((i) => i.serverId))) {
		await run(serverId, `rm -rf ${quote([snapshotDir(serverId, snapshotId)])}`).catch(() => {});
	}
	await db.delete(dbSnapshots).where(eq(dbSnapshots.id, snapshotId));
};

/** The dump to restore into a development database: taken from its production twin or from itself. */
const snapshotItemFor = (snap: DbSnapshot | null, s: PrEnvironmentSettings, developmentKey: string) => {
	if (!snap || snap.status === "creating") return null;
	const prodKey = productionKeyOf(s, developmentKey);
	return snap.items.find((i) => i.file && (i.key === developmentKey || i.key === prodKey)) ?? null;
};

const restoreInto = async (type: SnapshotType, row: Row, item: SnapshotItem) => {
	if (item.serverId !== (row.serverId ?? null)) throw new Error("The snapshot is stored on another server");
	await run(row.serverId ?? null, waitReadyCommand(type, row));
	await run(row.serverId ?? null, `set -e; ${findContainer(row.appName)}; ${restoreCommand(type, row, item.file!)}`);
};

export interface ResetResult {
	key: string;
	name: string;
	ok: boolean;
	restored: boolean;
	message: string | null;
}
export interface ResetStatus {
	status: "running" | "done";
	reason: string;
	startedAt: string;
	finishedAt: string | null;
	snapshotId: string | null;
	results: ResetResult[];
}

const RESET_KEY = "prEnvironmentsReset";
export const getResetStatus = async (projectId: string) =>
	(await getEntitySettings<ResetStatus>("project", [projectId], RESET_KEY))[projectId] ?? null;

const seedFor = async (projectId: string) => {
	const s = await resolvePrSettings(projectId);
	const snap = s.databases === "snapshot" && s.snapshotId ? await findSnapshot(s.snapshotId) : null;
	return { s, snap };
};

/** First deploy of a development database: deploy, then restore the chosen snapshot if any. */
export const deployDevelopmentDatabase = async (projectId: string, type: PrDatabaseType, id: string) => {
	const { s, snap } = await seedFor(projectId);
	await DEPLOY[type](id);
	const row = await findDatabaseRow(type, id);
	const item = row && isSnapshotType(type) ? snapshotItemFor(snap, s, serviceKeyOf(type, id)) : null;
	if (row && item) await restoreInto(type as SnapshotType, row, item);
	return { restored: !!item };
};

const locks = new Map<string, Promise<unknown>>();
const withProjectLock = <T>(projectId: string, fn: () => Promise<T>) => {
	const prev = locks.get(projectId) ?? Promise.resolve();
	const next = prev.then(fn, fn);
	locks.set(projectId, next.catch(() => {}));
	return next;
};

/** Empties every development database (new volume) and restores the chosen snapshot into it. */
export const resetDevelopmentDatabases = (projectId: string, reason: string) =>
	withProjectLock(projectId, async () => {
		const { s, snap } = await seedFor(projectId);
		if (!s.environmentId) throw new Error("Create the development environment first");
		const dbs = (await loadEnvironmentServices(s.environmentId)).filter((x) => isDatabaseType(x.type));
		const status: ResetStatus = {
			status: "running",
			reason,
			startedAt: new Date().toISOString(),
			finishedAt: null,
			snapshotId: snap?.id ?? null,
			results: [],
		};
		await setEntitySetting("project", projectId, RESET_KEY, status);
		for (const d of dbs) {
			const type = d.type as PrDatabaseType;
			const item = isSnapshotType(type) ? snapshotItemFor(snap, s, d.key) : null;
			try {
				await rebuildDatabase(d.id, type);
				if (item) await restoreInto(type as SnapshotType, d.row, item);
				status.results.push({ key: d.key, name: d.row.name, ok: true, restored: !!item, message: null });
			} catch (e) {
				status.results.push({ key: d.key, name: d.row.name, ok: false, restored: false, message: errText(e) });
			}
		}
		status.status = "done";
		status.finishedAt = new Date().toISOString();
		await setEntitySetting("project", projectId, RESET_KEY, status);
		return status;
	});

/**
 * Picks the applications that deploy a pull request. In a project with PR Environments on, only
 * the development copies deploy pull requests (never production), whether the PR targets the
 * development branch or the production branch; other projects keep Dokploy's behaviour.
 */
export const selectPullRequestApplications = async <
	T extends { applicationId: string; environmentId: string; branch: string | null },
>(
	apps: T[],
	baseBranch: string,
) => {
	if (!apps.length) return apps;
	const envs = await db
		.select({ environmentId: environments.environmentId, projectId: environments.projectId })
		.from(environments)
		.where(inArray(environments.environmentId, [...new Set(apps.map((a) => a.environmentId))]));
	const projectOf = new Map(envs.map((e) => [e.environmentId, e.projectId]));
	const settings = await getPrSettingsMany([...new Set(envs.map((e) => e.projectId))]);
	const prodKeys = new Map<string, string>();
	for (const a of apps) {
		const s = settings[projectOf.get(a.environmentId) ?? ""];
		const k = s ? productionKeyOf(s, serviceKeyOf("application", a.applicationId)) : null;
		if (k) prodKeys.set(a.applicationId, k);
	}
	const enabled = await getServicePrEnabled([...new Set(prodKeys.values())]);
	const prodIds = [...prodKeys.values()].map((k) => parseServiceKey(k)).filter((k) => k.type === "application").map((k) => k.id);
	const prodBranch = new Map(
		prodIds.length
			? (
					await db
						.select({ applicationId: applications.applicationId, branch: applications.branch })
						.from(applications)
						.where(inArray(applications.applicationId, prodIds))
				).map((r) => [r.applicationId, r.branch])
			: [],
	);
	return apps.filter((a) => {
		const prodKey = prodKeys.get(a.applicationId) ?? null;
		return deploysPullRequest(a, baseBranch, settings[projectOf.get(a.environmentId) ?? ""], {
			enabled: prodKey ? enabled[prodKey] !== false : true,
			branch: prodKey ? (prodBranch.get(parseServiceKey(prodKey).id) ?? null) : null,
		});
	});
};

export const deploysPullRequest = (
	app: { environmentId: string; branch: string | null },
	baseBranch: string,
	s: PrEnvironmentSettings | undefined,
	production: { enabled: boolean; branch: string | null },
) => {
	if (!s?.enabled || !s.environmentId) return app.branch === baseBranch;
	if (app.environmentId !== s.environmentId) return false;
	if (!production.enabled) return false;
	return app.branch === baseBranch || production.branch === baseBranch;
};

/**
 * Starts the database reset of the development environments these applications belong to (once
 * per project) and returns, per environment, a promise that settles when it is done.
 */
export const startPullRequestResets = async (apps: { environmentId: string }[]) => {
	const gates = new Map<string, Promise<void>>();
	const envIds = [...new Set(apps.map((a) => a.environmentId))];
	if (!envIds.length) return gates;
	const envs = await db
		.select({ environmentId: environments.environmentId, projectId: environments.projectId })
		.from(environments)
		.where(inArray(environments.environmentId, envIds));
	const settings = await getPrSettingsMany([...new Set(envs.map((e) => e.projectId))]);
	for (const e of envs) {
		const s = settings[e.projectId];
		if (!s?.enabled || !s.resetOnPullRequest || s.environmentId !== e.environmentId) continue;
		gates.set(
			e.environmentId,
			resetDevelopmentDatabases(e.projectId, "pull request opened").then(
				() => undefined,
				(error) => console.error("Skyline: resetting development databases failed:", error),
			),
		);
	}
	return gates;
};

/**
 * Copies one service next to itself as "<name> (copy)": same config and variables, a new app name,
 * its own volumes (never the original's data), a generated domain instead of the original's.
 */
export const duplicateService = async (input: { environmentId: string; serviceKey: string; userId: string }) => {
	const src = (await loadEnvironmentServices(input.environmentId)).find((s) => s.key === input.serviceKey);
	if (!src) throw new Error("Service not found in this environment");
	const report: CopyReport = { copied: [], skipped: [] };
	const ctx: CopyContext = {
		projectId: "",
		organizationId: "",
		userId: input.userId,
		devEnvironmentId: input.environmentId,
		settings: { ...PR_DEFAULTS, branch: null, volumeSuffix: "copy" },
		serviceEnabled: {},
		duplicate: true,
	};
	const c = await copyService(src, ctx, new Set(), report);
	return { type: c.type, id: c.id, key: c.key, name: `${src.row.name} (copy)`, skipped: report.skipped };
};
