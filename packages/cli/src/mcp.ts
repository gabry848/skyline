import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { OpsError } from "@skyline/server/skyline/ops";
import { USER_AGENT } from "./http";

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> & { _meta?: Record<string, unknown> }; result?: unknown };

const MODERN_VERSION_KEY = "io.modelcontextprotocol/protocolVersion";

/** Headers the HTTP transport needs for one message: SEP-2243 headers for 2026-era requests, the negotiated version otherwise. */
export const headersFor = (msg: Message, negotiated: string | undefined): Record<string, string> => {
	const modern = msg.params?._meta?.[MODERN_VERSION_KEY];
	if (typeof modern === "string") {
		const name = msg.params?.name ?? msg.params?.uri;
		return {
			"mcp-protocol-version": modern,
			...(msg.method ? { "mcp-method": msg.method } : {}),
			...(typeof name === "string" ? { "mcp-name": name } : {}),
		};
	}
	return negotiated ? { "mcp-protocol-version": negotiated } : {};
};

/** JSON-RPC messages in an HTTP answer: a JSON body (object or batch) or an SSE stream of `data:` events. */
export const parseHttpMessages = (contentType: string | null, body: string): Message[] => {
	if (!body.trim()) return [];
	if (contentType?.includes("text/event-stream")) {
		const out: Message[] = [];
		for (const event of body.split(/\r?\n\r?\n/)) {
			const data = event
				.split(/\r?\n/)
				.filter((l) => l.startsWith("data:"))
				.map((l) => l.slice(5).replace(/^ /, ""))
				.join("\n");
			if (data.trim()) out.push(JSON.parse(data) as Message);
		}
		return out;
	}
	const json = JSON.parse(body) as Message | Message[];
	return Array.isArray(json) ? json : [json];
};

/** "claude-code/2.1.3" from an initialize clientInfo, reduced to what a header can carry. */
export const agentName = (info: unknown) => {
	const ci = info as { name?: unknown; version?: unknown } | undefined;
	if (typeof ci?.name !== "string") return undefined;
	const raw = typeof ci.version === "string" ? `${ci.name}/${ci.version}` : ci.name;
	return raw.replace(/[^\w.\-/ @+]/g, "").slice(0, 80) || undefined;
};

const rpcError = (id: Message["id"], message: string, code = -32001) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * stdio ↔ Streamable HTTP proxy, like `railway mcp`: the editor starts `skyline mcp`, and every
 * message goes to the panel's /mcp with the CLI's current token, so the editor config holds no secret.
 */
export const runMcpProxy = async (
	mcpUrl: string,
	token: () => Promise<string | undefined>,
	io = { stdin: process.stdin, stdout: process.stdout },
	renew?: (stale: string) => Promise<string | undefined>,
) => {
	let negotiated: string | undefined;
	let sessionId: string | undefined;
	// The editor's name from initialize, so the panel can tell which agent drives the CLI's token.
	let agent: string | undefined;
	const write = (m: unknown) => io.stdout.write(`${JSON.stringify(m)}\n`);

	const forward = async (msg: Message) => {
		const isRequest = msg.method !== undefined && msg.id !== undefined && msg.id !== null;
		let t: string | undefined;
		try {
			t = await token();
		} catch (e) {
			if (isRequest) write(rpcError(msg.id, e instanceof Error ? e.message : String(e)));
			return;
		}
		if (!t) {
			if (isRequest) write(rpcError(msg.id, "Not logged in to Skyline. Run `skyline login`, then retry"));
			return;
		}
		const post = (bearer: string) =>
			fetch(mcpUrl, {
				method: "POST",
				headers: {
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
					authorization: `Bearer ${bearer}`,
					"user-agent": USER_AGENT,
					...(agent ? { "x-skyline-agent": agent } : {}),
					...(sessionId ? { "mcp-session-id": sessionId } : {}),
					...headersFor(msg, negotiated),
				},
				body: JSON.stringify(msg),
			});
		let res: Response;
		try {
			res = await post(t);
			// A revoked session or a reconnected app refuses the current token before running the call:
			// a renewed token gets through, and sending the message again is safe.
			if (res.status === 401 && renew) {
				const fresh = await renew(t);
				if (fresh && fresh !== t) {
					await res.body?.cancel();
					res = await post(fresh);
				}
			}
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			if (isRequest) write(rpcError(msg.id, e instanceof OpsError ? reason : `Cannot reach ${mcpUrl}: ${reason}`));
			return;
		}
		sessionId = res.headers.get("mcp-session-id") ?? sessionId;
		const body = await res.text();
		if (res.status === 401 || res.status === 403) {
			const blocked = /[^"]*disconnected from Skyline[^"]*/.exec(`${res.headers.get("www-authenticate") ?? ""} ${body}`)?.[0];
			const refused = blocked ?? "Skyline refused the token. Run `skyline login`, then retry";
			if (isRequest) write(rpcError(msg.id, res.status === 401 ? refused : `Skyline refused the request (HTTP 403): ${body.slice(0, 200)}`));
			return;
		}
		let replies: Message[] = [];
		try {
			replies = parseHttpMessages(res.headers.get("content-type"), body);
		} catch {
			if (isRequest) write(rpcError(msg.id, `Unexpected answer from Skyline (HTTP ${res.status}): ${body.slice(0, 200)}`, -32603));
			return;
		}
		for (const r of replies) {
			const version = (r.result as { protocolVersion?: unknown } | undefined)?.protocolVersion;
			if (msg.method === "initialize" && typeof version === "string") negotiated = version;
			write(r);
		}
		if (isRequest && !replies.length && !res.ok) write(rpcError(msg.id, `Skyline answered HTTP ${res.status}`, -32603));
	};

	const pending = new Set<Promise<void>>();
	const rl = createInterface({ input: io.stdin, crlfDelay: Number.POSITIVE_INFINITY });
	for await (const line of rl) {
		if (!line.trim()) continue;
		let msg: Message;
		try {
			msg = JSON.parse(line) as Message;
		} catch {
			write(rpcError(null, "Parse error", -32700));
			continue;
		}
		// initialize must finish first: the negotiated version goes on every later request.
		if (msg.method === "initialize") {
			agent = agentName(msg.params?.clientInfo) ?? agent;
			await forward(msg);
		}
		else {
			const p = forward(msg).finally(() => pending.delete(p));
			pending.add(p);
		}
	}
	await Promise.all(pending);
};

export type Agent = "claude-code" | "cursor" | "codex";
type Env = Record<string, string | undefined>;

const home = (env: Env) => env.HOME || homedir();

const hasCommand = (cmd: string) => spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" }).status === 0;

/** The wrapper install.sh wrote, by absolute path: agents often start without the shell's PATH. */
export const cliCommand = (script = process.argv[1]) => {
	const wrapper = script ? resolve(dirname(script), "skyline") : "";
	return wrapper && existsSync(wrapper) ? wrapper : "skyline";
};

/** Adds Skyline to an agent's MCP config. Never touches an existing `skyline` entry. Returns what it did. */
export const installMcp = (agent: Agent, opts: { oauth?: boolean; mcpUrl: string; clients: Record<string, string>; command?: string; env?: Env }): string => {
	const env = opts.env ?? process.env;
	const command = opts.command ?? cliCommand();
	if (agent === "claude-code") {
		const args = opts.oauth
			? (() => {
					const clientId = opts.clients["claude-code"];
					if (!clientId) throw new OpsError("This Skyline has no Claude Code client in Auth0 (SKYLINE_AUTH0_CLIENTS needs claude-code=…); install without --oauth");
					return ["mcp", "add", "--scope", "user", "--transport", "http", "--client-id", clientId, "--callback-port", "47131", "skyline", opts.mcpUrl];
				})()
			: ["mcp", "add", "--scope", "user", "skyline", "--", command, "mcp"];
		if (!hasCommand("claude")) return `Claude Code is not installed here. Run:\n  claude ${args.join(" ")}`;
		const list = spawnSync("claude", ["mcp", "get", "skyline"], { encoding: "utf8", env: env as NodeJS.ProcessEnv });
		if (list.status === 0) return "Claude Code already has an MCP server named skyline; left it as it is (claude mcp remove skyline to replace it)";
		execFileSync("claude", args, { stdio: "inherit", env: env as NodeJS.ProcessEnv });
		return `Added skyline to Claude Code (${opts.oauth ? `OAuth, ${opts.mcpUrl}` : "through `skyline mcp`"})`;
	}
	if (agent === "cursor") {
		const p = join(home(env), ".cursor", "mcp.json");
		const current = existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as { mcpServers?: Record<string, unknown> }) : {};
		if (current.mcpServers?.skyline) return `${p} already has a skyline server; left it as it is`;
		const next = { ...current, mcpServers: { ...(current.mcpServers ?? {}), skyline: opts.oauth ? { url: opts.mcpUrl } : { command, args: ["mcp"] } } };
		mkdirSync(dirname(p), { recursive: true });
		writeFileSync(p, `${JSON.stringify(next, null, 2)}\n`);
		return `Added skyline to ${p}`;
	}
	const p = join(home(env), ".codex", "config.toml");
	const current = existsSync(p) ? readFileSync(p, "utf8") : "";
	if (/^\s*\[mcp_servers\.skyline\]/m.test(current)) return `${p} already has [mcp_servers.skyline]; left it as it is`;
	const block = opts.oauth ? `[mcp_servers.skyline]\nurl = "${opts.mcpUrl}"\n` : `[mcp_servers.skyline]\ncommand = ${JSON.stringify(command)}\nargs = ["mcp"]\n`;
	mkdirSync(dirname(p), { recursive: true });
	writeFileSync(p, `${current}${current && !current.endsWith("\n") ? "\n" : ""}${current ? "\n" : ""}${block}`);
	return `Added [mcp_servers.skyline] to ${p}`;
};
