import { type DatabaseType, fail, idKey, isDatabase, parseEnv, type SkylineApi } from "./api";
import { type Environment, listCertificates, type Project, type Service } from "./scope";

type Row = Record<string, unknown>;
type Ref = Pick<Service, "type" | "id">;

const ref = (s: Ref) => ({ [idKey(s.type)]: s.id });

export const DATABASE_IMAGES: Record<Exclude<DatabaseType, "libsql">, string> = {
	postgres: "postgres:18",
	redis: "redis:8",
	mongo: "mongo:8",
	mysql: "mysql:8",
	mariadb: "mariadb:11",
};

/** Builders by the names the CLI and MCP take. */
export const BUILDERS = {
	railpack: "railpack",
	dockerfile: "dockerfile",
	nixpacks: "nixpacks",
	static: "static",
	heroku: "heroku_buildpacks",
	paketo: "paketo_buildpacks",
} as const;
export type Builder = keyof typeof BUILDERS;
export const BUILDER_NAMES = Object.keys(BUILDERS) as [Builder, ...Builder[]];

export const parseBuilder = (name: string): Builder =>
	Object.hasOwn(BUILDERS, name) ? (name as Builder) : fail(`Unknown builder ${name}; use ${BUILDER_NAMES.join(", ")}`);

export const builderName = (buildType: unknown) => BUILDER_NAMES.find((b) => BUILDERS[b] === buildType) ?? String(buildType);

const rand = (n = 6) => Math.random().toString(36).slice(2, 2 + n);
const password = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "service";

export const whoami = async (api: SkylineApi) => {
	const [user, org] = await Promise.all([api.query<Row>("user.get"), api.query<Row | null>("organization.active").catch(() => null)]);
	const u = (user.user as Row | undefined) ?? user;
	return {
		email: String(u.email ?? ""),
		name: [u.firstName, u.lastName].filter(Boolean).join(" ") || String(u.name ?? ""),
		role: String(user.role ?? ""),
		workspace: org ? { id: String(org.id), name: String(org.name) } : null,
	};
};

export const createProject = async (api: SkylineApi, name: string, description = "") => {
	const created = await api.mutate<Row>("project.create", { name, description, env: "" });
	const project = (created.project as Row | undefined) ?? created;
	const env = (created.environment as Row | undefined) ?? undefined;
	return { id: String(project.projectId), name: String(project.name), environmentId: env ? String(env.environmentId) : null };
};

/** A new empty environment, or a copy of `from` with its services, like Railway's duplicate. */
export const createEnvironment = async (api: SkylineApi, project: Project, name: string, from?: Environment) => {
	const row = from
		? await api.mutate<Row>("environment.duplicate", { environmentId: from.id, name })
		: await api.mutate<Row>("environment.create", { name, projectId: project.id });
	return { id: String(row.environmentId), name: String(row.name) };
};

/** Deploys the service. `fresh` fetches the source again; otherwise the current source is rebuilt. */
export const deployService = async (api: SkylineApi, s: Ref, opts: { fresh?: boolean } = {}) => {
	if (isDatabase(s.type)) return api.mutate(`${s.type}.deploy`, ref(s));
	return api.mutate(`${s.type}.${opts.fresh ? "deploy" : "redeploy"}`, ref(s));
};

/**
 * The redeploy that follows a settings change. A service the user stopped stays stopped and takes the
 * change when it starts; the answer then is false.
 */
const applyChange = async (api: SkylineApi, s: Ref & { status?: string }) => {
	if (s.status === "stopped") {
		const { deferred } = await api.mutate<{ deferred: boolean }>("rw.deferRedeploy", { type: s.type, id: s.id });
		if (deferred) return false;
	}
	await deployService(api, s);
	return true;
};

export const stopService = (api: SkylineApi, s: Ref) => api.mutate(`${s.type}.stop`, ref(s));
export const startService = (api: SkylineApi, s: Ref) => api.mutate(`${s.type}.start`, ref(s));

export const restartService = async (api: SkylineApi, s: Ref) => {
	await stopService(api, s);
	return startService(api, s);
};

export const removeService = (api: SkylineApi, s: Ref) => {
	if (s.type === "application") return api.mutate("application.delete", ref(s));
	if (s.type === "compose") return api.mutate("compose.delete", { ...ref(s), deleteVolumes: false });
	return api.mutate(`${s.type}.remove`, ref(s));
};

export type Deployment = { id: string; title: string; status: string; createdAt: string; finishedAt: string | null; errorMessage: string | null };

export const listDeployments = async (api: SkylineApi, s: Ref, limit = 20): Promise<Deployment[]> => {
	if (s.type !== "application" && s.type !== "compose") return [];
	const rows = await api.query<Row[]>("deployment.allByType", { id: s.id, type: s.type });
	return rows
		.map((d) => ({
			id: String(d.deploymentId),
			title: String(d.title ?? ""),
			status: String(d.status ?? ""),
			createdAt: String(d.createdAt ?? ""),
			finishedAt: (d.finishedAt as string | null) ?? null,
			errorMessage: (d.errorMessage as string | null) ?? null,
		}))
		.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
		.slice(0, limit);
};

type DeployQueue = { running: boolean; waiting: { ahead: number }[] };

// A queued deploy has no deployment row until the queue starts it. Older panels lack this query.
const deployQueue = (api: SkylineApi, s: Ref) =>
	api.query<DeployQueue>("rw.deployQueue", { type: s.type, id: s.id }).catch(() => null);

const noDeploymentYet = async (api: SkylineApi, s: Ref & { name?: string }): Promise<never> => {
	const who = s.name ?? "This service";
	if (isDatabase(s.type)) fail(`${who} is a database: it has a runtime log but no build log`);
	const q = await deployQueue(api, s);
	if (q?.running) fail(`${who} has no build log yet: its first deploy is starting`);
	const ahead = q?.waiting[0]?.ahead;
	if (ahead !== undefined) fail(`${who} has no build log yet: its first deploy is waiting in the queue${ahead ? ` behind ${ahead} other build${ahead > 1 ? "s" : ""}` : ""}`);
	return fail(`${who} has no deployments yet. A deploy that was just started, like \`skyline up\` while it uploads, shows up once its build begins`);
};

/**
 * Whether a newer deploy of the service waits in the queue. A running job is not counted: it stays
 * active for a moment after its deployment is marked done, and a new one creates its deployment at once.
 */
export const pendingDeploy = async (api: SkylineApi, s: Ref) => !!(await deployQueue(api, s))?.waiting.length;

/**
 * Build log of a deployment (the latest one by default), without Skyline's phase markers. For the latest,
 * `newerQueued` tells that another deploy is waiting to replace it, as right after `skyline up`.
 */
export const buildLogs = async (api: SkylineApi, s: Ref & { name?: string }, opts: { deploymentId?: string; lines?: number } = {}) => {
	const latest = opts.deploymentId ? undefined : ((await listDeployments(api, s, 1))[0] ?? (await noDeploymentYet(api, s)));
	const deploymentId = opts.deploymentId ?? latest!.id;
	const [text, newerQueued] = await Promise.all([
		api.query<string>("deployment.readLogs", { deploymentId, tail: opts.lines ?? 200 }),
		latest ? pendingDeploy(api, s) : false,
	]);
	return { deploymentId, deployment: latest, newerQueued, text: text.split("\n").filter((l) => !l.startsWith("##skyline-step ")).join("\n") };
};

/** Runtime log of the running container(s). `since` is like 10m, 2h or 1d. */
export const runtimeLogs = async (api: SkylineApi, s: Ref, opts: { lines?: number; since?: string; search?: string } = {}) => {
	if (s.type === "compose") fail("Runtime logs of compose stacks are per container; open them in the panel");
	return api.query<string>(`${s.type}.readLogs`, { ...ref(s), tail: opts.lines ?? 200, since: opts.since ?? "all", ...(opts.search && { search: opts.search }) });
};

export const listVariables = async (api: SkylineApi, s: Ref) => {
	const row = await api.query<Row>(`${s.type}.one`, ref(s));
	return parseEnv(row.env as string | null);
};

const patchEnv = (api: SkylineApi, s: Ref, op: { key: string; value?: string; del?: boolean }) =>
	api.mutate("rw.envPatch", { type: s.type, id: s.id, op });

/** Sets variables, then redeploys so they take effect unless `skipDeploy` (Railway's --skip-deploys). */
export const setVariables = async (api: SkylineApi, s: Ref & { status?: string }, vars: Record<string, string>, opts: { skipDeploy?: boolean } = {}) => {
	const keys = Object.keys(vars);
	if (!keys.length) fail("No variables given");
	for (const k of keys) {
		if (!/^[\w.-]+$/.test(k)) fail(`Invalid variable name: ${k}`);
		await patchEnv(api, s, { key: k, value: vars[k] });
	}
	return { set: keys, deployed: !opts.skipDeploy && (await applyChange(api, s)) };
};

export const deleteVariables = async (api: SkylineApi, s: Ref & { status?: string }, keys: string[], opts: { skipDeploy?: boolean } = {}) => {
	for (const k of keys) await patchEnv(api, s, { key: k, del: true });
	return { deleted: keys, deployed: !opts.skipDeploy && (await applyChange(api, s)) };
};

const isLocalHost = (h: string) => /(^|\.)localhost$/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || /traefik\.me$|sslip\.io$/.test(h);

/** A generated domain (or a custom one) routed to `port` of the service. */
export const addDomain = async (api: SkylineApi, s: Service, opts: { host?: string; port?: number; serviceName?: string } = {}) => {
	if (s.type !== "application" && s.type !== "compose") fail("Domains can be added to apps and compose stacks only");
	if (s.type === "compose" && !opts.serviceName) fail("Pass the compose service that should receive the traffic");
	const host = opts.host ?? (await api.mutate<string>("domain.generateDomain", { appName: s.appName }));
	const https = !isLocalHost(host);
	await api.mutate("domain.create", {
		host,
		path: "/",
		port: opts.port ?? s.domains[0]?.port ?? (s.type === "application" ? 3000 : 80),
		https,
		certificateType: https ? "letsencrypt" : "none",
		domainType: s.type,
		...(s.type === "compose" ? { composeId: s.id, serviceName: opts.serviceName } : { applicationId: s.id }),
	});
	// Compose stacks read their routing labels at deploy time; apps are routed at once.
	if (s.type === "compose") await applyChange(api, s);
	if (!https) return { url: `http://${host}` };
	return { url: `https://${host}`, certificate: (await listCertificates(api, s))?.find((c) => c.host === host) };
};

export const removeDomain = (api: SkylineApi, domainId: string) => api.mutate("domain.delete", { domainId });

export const addVolume = async (api: SkylineApi, s: Service, mountPath: string, name?: string) => {
	if (!mountPath.startsWith("/")) fail("The mount path must be absolute, like /data");
	const volumeName = name ?? `${s.appName}-${slug(mountPath.split("/").filter(Boolean).pop() ?? "data")}`;
	await api.mutate("mounts.create", { type: "volume", volumeName, mountPath, serviceId: s.id, serviceType: s.type });
	await applyChange(api, s);
	return { volumeName, mountPath };
};

export const removeVolume = (api: SkylineApi, mountId: string) => api.mutate("mounts.remove", { mountId });

// saveBuildType replaces every build setting, so the ones not being changed are sent back as they are.
const saveBuilder = (api: SkylineApi, applicationId: string, app: Row, builder: Builder) =>
	api.mutate("application.saveBuildType", {
		applicationId,
		buildType: BUILDERS[builder],
		dockerfile: (app.dockerfile as string | null) || "Dockerfile",
		dockerContextPath: app.dockerContextPath ?? null,
		dockerBuildStage: app.dockerBuildStage ?? null,
		herokuVersion: app.herokuVersion ?? null,
		railpackVersion: app.railpackVersion ?? null,
		publishDirectory: app.publishDirectory ?? null,
		isStaticSpa: (app.isStaticSpa as boolean | null) ?? undefined,
	});

/** Changes how an app is built and redeploys it, unless `skipDeploy` or it never deployed. */
export const setBuilder = async (api: SkylineApi, s: Service, builder: Builder, opts: { skipDeploy?: boolean } = {}) => {
	if (s.type !== "application") fail(`${s.name} is a ${s.type}; only apps have a builder`);
	await saveBuilder(api, s.id, await api.query<Row>("application.one", { applicationId: s.id }), builder);
	const deployed = !opts.skipDeploy && !!s.lastDeployment && (await applyChange(api, s));
	return { builder, deployed };
};

/** A new app from a Docker image or a Git URL, deployed at once unless `deploy` is false. */
export const createService = async (
	api: SkylineApi,
	environment: Environment,
	opts: { name?: string; image?: string; repo?: string; branch?: string; builder?: Builder; deploy?: boolean },
) => {
	if (opts.image && opts.repo) fail("Pass either an image or a repository, not both");
	if (opts.image && opts.builder) fail("A Docker image is not built, so it takes no builder");
	const name = opts.name ?? (opts.image ? opts.image.split("/").pop()!.split(":")[0]! : opts.repo ? opts.repo.replace(/\.git$/, "").split("/").pop()! : `service-${rand(4)}`);
	const app = await api.mutate<Row>("application.create", { name, appName: `${slug(name)}-${rand()}`, environmentId: environment.id });
	const id = String(app.applicationId ?? fail("The service was not created"));
	if (opts.builder) await saveBuilder(api, id, app, opts.builder);
	if (opts.image) await api.mutate("application.saveDockerProvider", { applicationId: id, dockerImage: opts.image, username: null, password: null, registryUrl: null });
	if (opts.repo) {
		const url = /^[\w.-]+\/[\w.-]+$/.test(opts.repo) ? `https://github.com/${opts.repo}.git` : opts.repo;
		await api.mutate("application.saveGitProvider", {
			applicationId: id,
			customGitUrl: url,
			customGitBranch: opts.branch ?? "main",
			customGitBuildPath: "/",
			watchPaths: [],
			enableSubmodules: false,
			customGitSSHKeyId: null,
		});
	}
	const deploy = (opts.image || opts.repo) && opts.deploy !== false;
	if (deploy) await api.mutate("application.deploy", { applicationId: id });
	return { id, name, type: "application" as const, deployed: !!deploy };
};

export const addDatabase = async (api: SkylineApi, environment: Environment, type: Exclude<DatabaseType, "libsql">, opts: { name?: string; deploy?: boolean } = {}) => {
	const label = opts.name ?? { postgres: "Postgres", redis: "Redis", mongo: "MongoDB", mysql: "MySQL", mariadb: "MariaDB" }[type];
	const common = { name: label, appName: `${type}-${rand()}`, dockerImage: DATABASE_IMAGES[type], environmentId: environment.id, description: "" };
	const user = type === "postgres" ? "postgres" : type;
	const created = await api.mutate<Row>(
		`${type}.create`,
		type === "redis"
			? { ...common, databasePassword: password() }
			: type === "mongo"
				? { ...common, databasePassword: password(), databaseUser: user, replicaSets: false }
				: type === "postgres"
					? { ...common, databasePassword: password(), databaseName: "skyline", databaseUser: user }
					: { ...common, databasePassword: password(), databaseRootPassword: password(), databaseName: "skyline", databaseUser: user },
	);
	const id = String(created?.[idKey(type)] ?? fail("The database was not created"));
	if (opts.deploy !== false) await api.mutate(`${type}.deploy`, { [idKey(type)]: id });
	return { id, name: label, type, deployed: opts.deploy !== false };
};

export const searchTemplates = async (api: SkylineApi, query?: string) => {
	const rows = await api.query<Row[]>("compose.templates", {});
	const q = query?.trim().toLowerCase();
	return rows
		.map((t) => ({ id: String(t.id), name: String(t.name), description: String(t.description ?? ""), tags: (t.tags as string[] | undefined) ?? [] }))
		.filter((t) => !q || `${t.id} ${t.name} ${t.description} ${t.tags.join(" ")}`.toLowerCase().includes(q));
};

export const deployTemplate = async (api: SkylineApi, environment: Environment, templateId: string) => {
	const compose = await api.mutate<Row>("compose.deployTemplate", { environmentId: environment.id, id: templateId });
	const composeId = String(compose?.composeId ?? fail("The template was not deployed"));
	await api.mutate("compose.deploy", { composeId });
	return { id: composeId, type: "compose" as const };
};
