/**
 * Skyline operations shared by the CLI (over HTTP) and the MCP server (in process). They only
 * call tRPC procedures through this interface, so both clients behave the same and every call
 * goes through the panel's own permission checks.
 */
export interface SkylineApi {
	query<T = unknown>(path: string, input?: unknown): Promise<T>;
	mutate<T = unknown>(path: string, input?: unknown): Promise<T>;
}

export const SERVICE_TYPES = ["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];
export const DATABASE_TYPES = ["postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
export type DatabaseType = (typeof DATABASE_TYPES)[number];

export const isDatabase = (t: ServiceType): t is DatabaseType => (DATABASE_TYPES as readonly string[]).includes(t);
export const idKey = (t: ServiceType) => (t === "application" ? "applicationId" : `${t}Id`);

/** An error meant for the user: the CLI prints it without a stack, MCP returns it as the tool error. */
export class OpsError extends Error {}

export const fail = (message: string): never => {
	throw new OpsError(message);
};

/** Parses a .env text the way the panel shows it: KEY=value, optional quotes, comments skipped. */
export const parseEnv = (text: string | null | undefined): Record<string, string> => {
	const out: Record<string, string> = {};
	const lines = (text ?? "").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i]!.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/);
		if (!m) continue;
		let v = m[2]!;
		const q = v[0];
		if (q === '"' || q === "'" || q === "`") {
			let body = v.slice(1);
			while (!body.trimEnd().endsWith(q) && i + 1 < lines.length) body += `\n${lines[++i]}`;
			v = body.trimEnd().slice(0, -1);
			if (q === '"') v = v.replace(/\\n/g, "\n");
		} else v = v.replace(/\s+#.*$/, "").trim();
		out[m[1]!] = v;
	}
	return out;
};
