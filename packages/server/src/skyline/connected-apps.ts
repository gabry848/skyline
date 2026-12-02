import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "../db";
import { connectedAppBlock, connectedAppCall, connectedAppSession } from "../db/schema";
import { auth0Config } from "./external-auth";

/**
 * Connected apps: the OAuth clients (through Auth0) and API keys that act for a user, with the
 * sessions Skyline has seen and every call they made. Reads are logged here, not in the audit log.
 */

export type AppLogo = "claude" | "openai" | "github" | "skyline";

/** Who made a request authenticated with a bearer token. Cookie sessions (the UI) have none. */
export type RequestClient = {
	/** `oauth:<Auth0 client id>` or `key:<API key id>`. */
	app: string;
	name: string;
	sessionId: string | null;
	userAgent: string | null;
	agent: string | null;
};

// ASCII only: /mcp sends it in the WWW-Authenticate header, which cannot carry other characters.
export const BLOCKED_MESSAGE = "This app was disconnected from Skyline. Reconnect it in Account > Connected apps.";

const KNOWN_CLIENTS: Record<string, { name: string; logo: AppLogo | null }> = {
	cli: { name: "Skyline CLI", logo: "skyline" },
	"claude-code": { name: "Claude Code", logo: "claude" },
	claude: { name: "Claude", logo: "claude" },
	"claude-ai": { name: "Claude", logo: "claude" },
	chatgpt: { name: "ChatGPT", logo: "openai" },
	openai: { name: "ChatGPT", logo: "openai" },
	codex: { name: "Codex", logo: "openai" },
	cursor: { name: "Cursor", logo: null },
};

/** Name, logo and URL slug of an Auth0 client, from the names in SKYLINE_AUTH0_CLIENTS. */
export const oauthAppInfo = (clientId: string) => {
	const key = Object.entries(auth0Config()?.clients ?? {}).find(([, id]) => id === clientId)?.[0];
	const known = key ? KNOWN_CLIENTS[key] : undefined;
	const name = known?.name ?? (key ? key.replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()) : `OAuth app ${clientId.slice(0, 6)}…`);
	return { slug: key ?? clientId, name, logo: known?.logo ?? null };
};

/** The Auth0 client id a URL slug stands for: a name from SKYLINE_AUTH0_CLIENTS or the raw id. */
export const oauthClientIdForSlug = (slug: string) => auth0Config()?.clients[slug] ?? slug;

const header = (req: IncomingMessage, name: string) => {
	const v = req.headers[name];
	return (Array.isArray(v) ? v[0] : v)?.slice(0, 300) || null;
};

export const requestIp = (req: IncomingMessage) => {
	const fwd = header(req, "x-forwarded-for")?.split(",")[0]?.trim();
	return fwd || req.socket?.remoteAddress || null;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// lastSeenAt is written at most once a minute per token; the cache also spares the upsert.
const SEEN_WRITE_MS = 60_000;
const seenSessions = new Map<string, { id: string; revoked: boolean; at: number }>();

export const forgetSessions = (ids: string[]) => {
	for (const [hash, s] of seenSessions) if (ids.includes(s.id)) seenSessions.delete(hash);
};

/**
 * Records an Auth0 access token as a session of its app and returns the client, or null when the
 * user revoked that session or disconnected the app. Auth0 tokens live 24 hours and refresh tokens
 * rotate for 15 days, so this is what lets the user cut an app off before they expire.
 */
export const trackOAuthRequest = async (
	req: IncomingMessage,
	p: { userId: string; organizationId: string; clientId: string; token: string; iat?: number; exp?: number },
): Promise<RequestClient | null> => {
	const blocked = await db
		.select({ clientId: connectedAppBlock.clientId })
		.from(connectedAppBlock)
		.where(and(eq(connectedAppBlock.userId, p.userId), eq(connectedAppBlock.clientId, p.clientId)))
		.limit(1);
	if (blocked.length) return null;

	const tokenHash = hashToken(p.token);
	const userAgent = header(req, "user-agent");
	const agent = header(req, "x-skyline-agent");
	const now = Date.now();
	let seen = seenSessions.get(tokenHash);
	if (!seen || now - seen.at > SEEN_WRITE_MS) {
		const ip = requestIp(req);
		const [row] = await db
			.insert(connectedAppSession)
			.values({
				userId: p.userId,
				organizationId: p.organizationId || null,
				clientId: p.clientId,
				tokenHash,
				issuedAt: new Date((p.iat ?? now / 1000) * 1000),
				expiresAt: new Date((p.exp ?? now / 1000 + 86400) * 1000),
				ip,
				userAgent,
				agent,
			})
			.onConflictDoUpdate({
				target: connectedAppSession.tokenHash,
				set: {
					lastSeenAt: new Date(),
					ip,
					userAgent: sql`coalesce(excluded.user_agent, ${connectedAppSession.userAgent})`,
					agent: sql`coalesce(excluded.agent, ${connectedAppSession.agent})`,
				},
			})
			.returning({ id: connectedAppSession.id, revokedAt: connectedAppSession.revokedAt });
		if (!row) return null;
		seen = { id: row.id, revoked: !!row.revokedAt, at: now };
		// Tokens rotate daily, so the cache only needs the recent ones.
		if (seenSessions.size > 1000) seenSessions.clear();
		seenSessions.set(tokenHash, seen);
	}
	if (seen.revoked) return null;
	return { app: `oauth:${p.clientId}`, name: oauthAppInfo(p.clientId).name, sessionId: seen.id, userAgent, agent };
};

export const apiKeyClient = (req: IncomingMessage, key: { id: string; name: string | null }): RequestClient => ({
	app: `key:${key.id}`,
	name: key.name || "API token",
	sessionId: null,
	userAgent: header(req, "user-agent"),
	agent: header(req, "x-skyline-agent"),
});

const SECRET_KEY = /pass(word)?|secret|token|api[-_]?key|private|credential|cert|authorization|cookie|dsn/i;
const ENV_TEXT_KEY = new Set(["variables", "env", "buildArgs", "buildSecrets"]);
const VARIABLE_KEY = new Set([...ENV_TEXT_KEY, "value", "values"]);
const BULKY_KEY = /compose|file|content|script|command|dockerfile/i;
const MASK = "••••••";

/** Keeps the names of a KEY=value text; any other line can be part of a multi-line value. */
const maskEnvText = (s: string) =>
	s.replace(/^(?:([A-Za-z_][\w.-]*)=)?(.*)$/gm, (line, name: string | undefined, rest: string) =>
		name !== undefined ? `${name}=${MASK}` : rest ? MASK : line,
	);

/** Arguments as they are kept in the call log: secrets, variable values and file bodies masked. */
export const redact = (v: unknown, key = "", depth = 0): unknown => {
	if (v === null || v === undefined) return v;
	if (SECRET_KEY.test(key)) return MASK;
	if (VARIABLE_KEY.has(key)) {
		if (typeof v === "string") return ENV_TEXT_KEY.has(key) ? maskEnvText(v) : MASK;
		if (typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.keys(v).map((k) => [k, MASK]));
		return MASK;
	}
	if (typeof v === "string") {
		if (BULKY_KEY.test(key)) return `[${v.length} characters]`;
		return v.length > 300 ? `${v.slice(0, 300)}…` : v;
	}
	if (depth > 5) return "…";
	if (Array.isArray(v)) return v.slice(0, 30).map((x) => redact(x, key, depth + 1));
	if (typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, k, depth + 1)]));
	return v;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const toJson = (v: unknown, max: number) => {
	try {
		const s = JSON.stringify(redact(v));
		return s === undefined || s === "{}" ? null : clip(s, max);
	} catch {
		return null;
	}
};

/**
 * What the call log keeps of a result: the error, the (masked) answer of a change, only the size
 * of an answer to a read, since reads such as list_variables return secret values.
 */
export const summarizeResult = (text: string, opts: { ok: boolean; write: boolean }) => {
	if (!opts.ok) return clip(text, 500);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return opts.write ? clip(text, 300) : `${text.length} characters`;
	}
	if (opts.write) return toJson(parsed, 1000);
	if (Array.isArray(parsed)) return parsed.length === 1 ? "1 item" : `${parsed.length} items`;
	if (parsed && typeof parsed === "object") {
		const n = Object.keys(parsed).length;
		return n === 1 ? "1 field" : `${n} fields`;
	}
	return "OK";
};

export type CallEntry = {
	userId: string;
	organizationId: string | null;
	client: RequestClient;
	source: "mcp" | "api";
	name: string;
	write: boolean;
	ok: boolean;
	project?: string | null;
	service?: string | null;
	args?: unknown;
	result?: string | null;
	durationMs: number;
};

export const RETENTION_DAYS = 30;
let lastCleanup = 0;

const cleanup = () => {
	if (Date.now() - lastCleanup < 3_600_000) return;
	lastCleanup = Date.now();
	const cutoff = new Date(Date.now() - RETENTION_DAYS * 864e5);
	Promise.all([
		db.delete(connectedAppCall).where(lt(connectedAppCall.createdAt, cutoff)),
		db.delete(connectedAppSession).where(lt(connectedAppSession.expiresAt, cutoff)),
	]).catch((e) => console.error("Connected apps cleanup failed", e));
};

// Like the audit log, a failed write must never fail the call itself, nor slow it down.
export const recordCall = (e: CallEntry) => {
	db.insert(connectedAppCall)
		.values({
			userId: e.userId,
			organizationId: e.organizationId || null,
			app: e.client.app,
			sessionId: e.client.sessionId,
			source: e.source,
			name: e.name,
			write: e.write,
			ok: e.ok,
			project: e.project ?? null,
			service: e.service ?? null,
			args: e.args === undefined ? null : toJson(e.args, 4000),
			result: e.result ?? null,
			durationMs: Math.max(0, Math.round(e.durationMs)),
			userAgent: e.client.userAgent,
			agent: e.client.agent,
		})
		.catch((err) => console.error("Call log write failed", err));
	cleanup();
};

/** "MacBook-Pro · skyline 0.3.1 · via claude-code 2.1" from a user agent and an MCP client name. */
export const clientLabel = (userAgent?: string | null, agent?: string | null) => {
	const parts: string[] = [];
	const cli = userAgent?.match(/^skyline-cli\/(\S+)(?:\s+\(([^;)]*)(?:;\s*([^;)]*))?(?:;\s*([^)]*))?\))?/);
	if (cli) {
		if (cli[3]) parts.push(cli[3]);
		if (cli[4]) parts.push(cli[4]);
		parts.push(`skyline ${cli[1]}`);
	} else if (userAgent) {
		parts.push(clip(userAgent.split(" ")[0]!.replace("/", " "), 60));
	}
	if (agent) parts.push(`via ${clip(agent.replace("/", " "), 60)}`);
	return parts.join(" · ") || "Unknown client";
};
