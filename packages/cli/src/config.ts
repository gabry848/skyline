import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type TokenAuth = { type: "token"; token: string };
export type OAuthAuth = { type: "oauth"; accessToken: string; refreshToken?: string; expiresAt: number; clientId: string; domain: string; audience: string };
export type Auth = TokenAuth | OAuthAuth;

export type Link = {
	projectId: string;
	projectName: string;
	environmentId: string;
	environmentName: string;
	serviceId?: string;
	serviceName?: string;
};

export type Config = { host?: string; auth?: Auth; links?: Record<string, Link> };

type Env = Record<string, string | undefined>;

export const configDir = (env: Env = process.env) => env.SKYLINE_CONFIG_DIR || join(env.HOME || homedir(), ".skyline");
export const configPath = (env: Env = process.env) => join(configDir(env), "config.json");

export const readConfig = (env: Env = process.env): Config => {
	const p = configPath(env);
	if (!existsSync(p)) return {};
	try {
		return JSON.parse(readFileSync(p, "utf8")) as Config;
	} catch {
		throw new Error(`${p} is not valid JSON; fix or delete it`);
	}
};

/** Writes atomically with owner-only permissions: the file holds credentials. */
export const writeConfig = (config: Config, env: Env = process.env) => {
	const dir = configDir(env);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	chmodSync(dir, 0o700);
	const p = configPath(env);
	const tmp = `${p}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, p);
};

/** Changes the stored config in place (`fn` mutates it) and writes it back. */
export const updateConfig = (fn: (c: Config) => void, env: Env = process.env) => {
	const config = readConfig(env);
	fn(config);
	writeConfig(config, env);
	return config;
};

export const normalizeHost = (host: string) => {
	const h = host.trim().replace(/\/+$/, "");
	return /^https?:\/\//.test(h) ? h : `https://${h}`;
};

export const hostOf = (config: Config, env: Env = process.env) => {
	const h = env.SKYLINE_HOST || config.host;
	return h ? normalizeHost(h) : undefined;
};

/** The link of `dir` or of its closest linked parent, like Railway. */
export const findLink = (config: Config, dir: string): { path: string; link: Link } | undefined => {
	let d = resolve(dir);
	for (;;) {
		const link = config.links?.[d];
		if (link) return { path: d, link };
		const parent = dirname(d);
		if (parent === d) return undefined;
		d = parent;
	}
};

export type ScopeFlags = { project?: string; environment?: string; service?: string };

/** Flags beat environment variables, which beat the directory link. */
export const scopeFor = (config: Config, dir: string, flags: ScopeFlags, env: Env = process.env) => {
	const link = findLink(config, dir)?.link;
	const project = flags.project ?? env.SKYLINE_PROJECT ?? link?.projectId;
	// A different project from the link's must not inherit the link's environment or service.
	const sameProject = !flags.project && !env.SKYLINE_PROJECT;
	return {
		project,
		environment: flags.environment ?? env.SKYLINE_ENVIRONMENT ?? (sameProject ? link?.environmentId : undefined),
		service: flags.service ?? env.SKYLINE_SERVICE ?? (sameProject && !flags.environment && !env.SKYLINE_ENVIRONMENT ? link?.serviceId : undefined),
	};
};
