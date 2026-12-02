import { parse } from "dotenv";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { applications, compose, libsql, mariadb, mongo, mysql, postgres, redis } from "../db/schema";
import { parseEnvironmentKeyValuePair, prepareEnvironmentVariables } from "../utils/docker/utils";
import { resolveVaultReferences, type VaultResolutionScope, withResolvedVaultRefs } from "../utils/vault";
import { skylineSystemVariables } from "./system-variables";

export type ReferenceServiceType = "application" | "compose" | "postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql";

export type ReferenceService = {
	type: ReferenceServiceType;
	id: string;
	name: string;
	appName: string;
	env: string | null;
	row: Record<string, unknown>;
};

type EnvironmentInfo = {
	environmentId: string;
	name?: string | null;
	env: string | null;
	project: { projectId: string; name?: string | null; env: string | null; organizationId: string };
};

type ReferencingEntity = {
	env: string | null;
	buildArgs?: string | null;
	buildSecrets?: string | null;
	applicationId?: string;
	composeId?: string;
	name?: string;
	appName?: string;
	domains?: { host: string }[] | null;
	mounts?: { type: string; volumeName?: string | null; mountPath: string }[] | null;
	environment: EnvironmentInfo;
};

export type ServiceLoader = (environmentId: string) => Promise<ReferenceService[]>;

// `${{api.PORT}}`: the service name is everything before the last dot, so names may contain dots.
const SERVICE_REF = /\$\{\{\s*([^{}]+?)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const SYSTEM_REF = /\$\{\{\s*(SKYLINE_[A-Z0-9_]+)\s*\}\}/g;
const HAS_SYSTEM_REF = /\$\{\{\s*SKYLINE_[A-Z0-9_]+\s*\}\}/;
const MAX_DEPTH = 8;

const isShared = (name: string) => /^(project|environment|vault)(\.|$)/.test(name);

const hasReferences = (text: string | null | undefined) => {
	if (!text?.includes("${{")) return false;
	for (const m of text.matchAll(SERVICE_REF)) if (!isShared(m[1]!.trim())) return true;
	return HAS_SYSTEM_REF.test(text);
};

const DB_PORTS: Partial<Record<ReferenceServiceType, number>> = {
	postgres: 5432,
	mysql: 3306,
	mariadb: 3306,
	mongo: 27017,
	redis: 6379,
	libsql: 8080,
};

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** Connection variables a database offers to the other services of its environment. */
export const databaseVariables = (type: ReferenceServiceType, r: Record<string, unknown>): Record<string, string> => {
	const host = str(r.appName);
	const port = String(DB_PORTS[type] ?? "");
	const db = str(r.databaseName);
	const enc = encodeURIComponent;
	switch (type) {
		case "postgres": {
			const user = str(r.databaseUser);
			const pw = str(r.databasePassword);
			return {
				POSTGRES_DB: db,
				POSTGRES_USER: user,
				POSTGRES_PASSWORD: pw,
				PGHOST: host,
				PGPORT: port,
				PGUSER: user,
				PGPASSWORD: pw,
				PGDATABASE: db,
				DATABASE_URL: `postgresql://${enc(user)}:${enc(pw)}@${host}:${port}/${db}`,
			};
		}
		case "mysql": {
			const user = str(r.databaseUser);
			const pw = user === "root" ? str(r.databaseRootPassword) : str(r.databasePassword);
			const url = `mysql://${enc(user)}:${enc(pw)}@${host}:${port}/${db}`;
			return {
				MYSQL_DATABASE: db,
				MYSQL_ROOT_PASSWORD: str(r.databaseRootPassword),
				...(user !== "root" && { MYSQL_USER: user, MYSQL_PASSWORD: pw }),
				MYSQLHOST: host,
				MYSQLPORT: port,
				MYSQLUSER: user,
				MYSQLPASSWORD: pw,
				MYSQLDATABASE: db,
				MYSQL_URL: url,
				DATABASE_URL: url,
			};
		}
		case "mariadb": {
			const user = str(r.databaseUser);
			const pw = str(r.databasePassword);
			return {
				MARIADB_DATABASE: db,
				MARIADB_USER: user,
				MARIADB_PASSWORD: pw,
				MARIADB_ROOT_PASSWORD: str(r.databaseRootPassword),
				MARIADB_HOST: host,
				MARIADB_PORT: port,
				// MariaDB drivers and ORMs (Prisma, SQLAlchemy…) take the mysql:// scheme.
				DATABASE_URL: `mysql://${enc(user)}:${enc(pw)}@${host}:${port}/${db}`,
			};
		}
		case "mongo": {
			const user = str(r.databaseUser);
			const pw = str(r.databasePassword);
			const url = `mongodb://${enc(user)}:${enc(pw)}@${host}:${port}/?authSource=admin${r.replicaSets ? "" : "&directConnection=true"}`;
			return {
				MONGO_INITDB_ROOT_USERNAME: user,
				MONGO_INITDB_ROOT_PASSWORD: pw,
				MONGOHOST: host,
				MONGOPORT: port,
				MONGOUSER: user,
				MONGOPASSWORD: pw,
				MONGO_URL: url,
				DATABASE_URL: url,
			};
		}
		case "redis": {
			const pw = str(r.databasePassword);
			const url = `redis://default:${enc(pw)}@${host}:${port}`;
			return { REDIS_PASSWORD: pw, REDISHOST: host, REDISPORT: port, REDISUSER: "default", REDISPASSWORD: pw, REDIS_URL: url, DATABASE_URL: url };
		}
		case "libsql":
			return { DATABASE_URL: `http://${host}:${port}` };
		default:
			return {};
	}
};

const isDatabase = (t: ReferenceServiceType) => t !== "application" && t !== "compose";

const baseVariables = (s: ReferenceService, environment: EnvironmentInfo): Record<string, string> => {
	if (isDatabase(s.type)) return { SKYLINE_PRIVATE_DOMAIN: s.appName, ...databaseVariables(s.type, s.row) };
	return skylineSystemVariables({
		appName: s.appName,
		name: s.name,
		...(s.type === "application" ? { applicationId: s.id } : { composeId: s.id }),
		environment: {
			environmentId: environment.environmentId,
			name: environment.name ?? "",
			project: { projectId: environment.project.projectId, name: environment.project.name ?? "" },
		},
		domains: s.row.domains as { host: string }[] | null | undefined,
		mounts: s.row.mounts as { type: string; volumeName?: string | null; mountPath: string }[] | null | undefined,
	});
};

/** The service a `${{name.VAR}}` reference points to: exact name, then case-insensitive, then the app name. */
export const findReferencedService = <S extends { name: string; appName: string }>(services: S[], ref: string): S | undefined => {
	const exact = services.filter((s) => s.name === ref);
	if (exact.length === 1) return exact[0];
	const folded = services.filter((s) => s.name.toLowerCase() === ref.toLowerCase());
	if (folded.length === 1) return folded[0];
	return services.find((s) => s.appName === ref);
};

const keyOf = (s: Pick<ReferenceService, "type" | "id">) => `${s.type}:${s.id}`;

// dotenv takes single and backtick quotes literally, so a resolved value survives the re-parse unchanged.
const envLine = (key: string, value: string) => {
	if (!value.includes("'")) return `${key}='${value}'`;
	if (!value.includes("`")) return `${key}=\`${value}\``;
	return `${key}="${value.replace(/\n/g, "\\n")}"`;
};

type Ctx = {
	services: ReferenceService[];
	environment: EnvironmentInfo;
	scope: VaultResolutionScope;
	exposed: Map<string, Promise<Record<string, string>>>;
};

/**
 * Replaces the `${{service.VAR}}` and `${{SKYLINE_*}}` references of an env text. Resolved
 * variables are appended as overriding lines (dotenv keeps the last one), so the project,
 * environment and self references left in them are resolved later by the engine, as before.
 */
const resolveText = async (
	text: string | null,
	self: { key?: string; system: Record<string, string> },
	ctx: Ctx,
	stack: string[],
): Promise<string | null> => {
	if (!hasReferences(text)) return text;
	const vars = parse(text ?? "");
	const overrides: string[] = [];
	for (const [key, value] of Object.entries(vars)) {
		let next = value;
		for (const m of value.matchAll(SERVICE_REF)) {
			const [whole, rawName, variable] = m as unknown as [string, string, string];
			const name = rawName.trim();
			if (isShared(name)) continue;
			const target = findReferencedService(ctx.services, name);
			// A dotted key of the service itself (`${{MY.VAR}}`) stays a self reference.
			if (!target && vars[`${name}.${variable}`] !== undefined) continue;
			if (!target) throw new Error(`Variable ${key} references \${{${name}.${variable}}}, but this environment has no service named "${name}"`);
			const targetKey = keyOf(target);
			if (targetKey === self.key || stack.includes(targetKey)) {
				const chain = [...stack, targetKey].map((k) => ctx.services.find((s) => keyOf(s) === k)?.name ?? k);
				throw new Error(`Circular variable reference: ${chain.join(" → ")}`);
			}
			if (stack.length >= MAX_DEPTH) throw new Error(`Variable references nest more than ${MAX_DEPTH} services deep`);
			const exposed = await exposedVariables(target, ctx, self.key ? [...stack, self.key] : stack);
			const resolved = exposed[variable];
			if (resolved === undefined) throw new Error(`Variable ${key} references \${{${name}.${variable}}}, but ${target.name} has no variable ${variable}`);
			next = next.replace(whole, () => resolved);
		}
		next = next.replace(SYSTEM_REF, (whole, name: string) => (vars[name] === undefined && self.system[name] !== undefined ? self.system[name]! : whole));
		if (next !== value) overrides.push(envLine(key, next));
	}
	return overrides.length ? `${text}\n${overrides.join("\n")}` : text;
};

const exposedVariables = (s: ReferenceService, ctx: Ctx, stack: string[]): Promise<Record<string, string>> => {
	const key = keyOf(s);
	const cached = ctx.exposed.get(key);
	if (cached) return cached;
	const run = (async () => {
		const base = baseVariables(s, ctx.environment);
		let env = await resolveVaultReferences(s.env, ctx.scope);
		env = await resolveText(env, { key, system: base }, ctx, stack);
		// Databases get their credentials ahead of the user's variables, as when they are deployed.
		const creds = isDatabase(s.type) ? Object.entries(base).map(([k, v]) => envLine(k, v)).join("\n") : "";
		const pairs = prepareEnvironmentVariables(creds ? `${creds}\n${env ?? ""}` : env, ctx.environment.project.env, ctx.environment.env);
		const own: Record<string, string> = {};
		for (const p of pairs) {
			const [k, v] = parseEnvironmentKeyValuePair(p);
			own[k] = v;
		}
		return { ...base, ...own };
	})();
	ctx.exposed.set(key, run);
	return run;
};

const selfKey = (e: ReferencingEntity) =>
	e.applicationId ? `application:${e.applicationId}` : e.composeId ? `compose:${e.composeId}` : undefined;

const selfSystem = (e: ReferencingEntity): Record<string, string> =>
	e.appName && e.environment.name !== undefined && e.environment.project.name !== undefined
		? skylineSystemVariables({
				appName: e.appName,
				name: e.name ?? "",
				applicationId: e.applicationId,
				composeId: e.composeId,
				environment: {
					environmentId: e.environment.environmentId,
					name: e.environment.name ?? "",
					project: { projectId: e.environment.project.projectId, name: e.environment.project.name ?? "" },
				},
				domains: e.domains,
				mounts: e.mounts,
			})
		: {};

/** Resolves the references of an entity whose vault references are already resolved. */
export const withResolvedServiceRefs = async <T extends ReferencingEntity>(entity: T, load: ServiceLoader = loadReferenceServices): Promise<T> => {
	const fields = ["env", "buildArgs", "buildSecrets"] as const;
	if (!fields.some((f) => hasReferences(entity[f]))) return entity;
	const ctx: Ctx = {
		services: await load(entity.environment.environmentId),
		environment: entity.environment,
		scope: {
			organizationId: entity.environment.project.organizationId,
			projectId: entity.environment.project.projectId,
			environmentId: entity.environment.environmentId,
		},
		exposed: new Map(),
	};
	const self = { key: selfKey(entity), system: selfSystem(entity) };
	const out: T = { ...entity };
	for (const f of fields) {
		const value = entity[f] as string | null | undefined;
		if (value !== undefined) (out as Record<string, unknown>)[f] = await resolveText(value ?? null, self, ctx, []);
	}
	return out;
};

/** Vault references first, then references to other services and to the Skyline variables. */
export const withResolvedReferences = async <T extends ReferencingEntity & Parameters<typeof withResolvedVaultRefs>[0]>(entity: T): Promise<T> =>
	withResolvedServiceRefs(await withResolvedVaultRefs(entity));

export const loadReferenceServices: ServiceLoader = async (environmentId) => {
	const out: ReferenceService[] = [];
	const push = (type: ReferenceServiceType, idKey: string, rows: Record<string, unknown>[]) => {
		for (const r of rows) out.push({ type, id: str(r[idKey]), name: str(r.name), appName: str(r.appName), env: (r.env as string | null) ?? null, row: r });
	};
	const [apps, stacks, pg, my, maria, mg, rd, ls] = await Promise.all([
		db.query.applications.findMany({ where: eq(applications.environmentId, environmentId), with: { domains: true, mounts: true } }),
		db.query.compose.findMany({ where: eq(compose.environmentId, environmentId), with: { domains: true, mounts: true } }),
		db.query.postgres.findMany({ where: eq(postgres.environmentId, environmentId) }),
		db.query.mysql.findMany({ where: eq(mysql.environmentId, environmentId) }),
		db.query.mariadb.findMany({ where: eq(mariadb.environmentId, environmentId) }),
		db.query.mongo.findMany({ where: eq(mongo.environmentId, environmentId) }),
		db.query.redis.findMany({ where: eq(redis.environmentId, environmentId) }),
		db.query.libsql.findMany({ where: eq(libsql.environmentId, environmentId) }),
	]);
	push("application", "applicationId", apps);
	push("compose", "composeId", stacks);
	push("postgres", "postgresId", pg);
	push("mysql", "mysqlId", my);
	push("mariadb", "mariadbId", maria);
	push("mongo", "mongoId", mg);
	push("redis", "redisId", rd);
	push("libsql", "libsqlId", ls);
	return out;
};

/** Variable names each service of an environment offers to `${{service.VAR}}`, for the editor. */
export const listReferenceableVariables = async (environment: EnvironmentInfo, load: ServiceLoader = loadReferenceServices) => {
	const services = await load(environment.environmentId);
	return services.map((s) => {
		const own = Object.keys(parse(s.env ?? ""));
		return { type: s.type, id: s.id, name: s.name, keys: [...new Set([...Object.keys(baseVariables(s, environment)), ...own])].sort() };
	});
};
