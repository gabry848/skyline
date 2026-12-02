import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import superjson from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accessToken, pkcePair, renewedAccessToken } from "../../../../packages/cli/src/auth";
import { findLink, readConfig, scopeFor, writeConfig } from "../../../../packages/cli/src/config";
import { httpApi, trpcErrorMessage } from "../../../../packages/cli/src/http";
import { agentName, cliCommand, headersFor, installMcp, parseHttpMessages, runMcpProxy } from "../../../../packages/cli/src/mcp";
import { selectFiles, zipDirectory } from "../../../../packages/cli/src/zip";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "skyline-cli-"));
});
afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
	vi.unstubAllGlobals();
});

const link = { projectId: "p1", projectName: "shop", environmentId: "e1", environmentName: "production", serviceId: "s1", serviceName: "api" };

describe("config", () => {
	it("keeps credentials owner-only and reads them back", () => {
		const env = { SKYLINE_CONFIG_DIR: join(dir, ".skyline") };
		writeConfig({ host: "https://sky.example", auth: { type: "token", token: "k" } }, env);
		expect(statSync(join(dir, ".skyline")).mode & 0o777).toBe(0o700);
		expect(statSync(join(dir, ".skyline", "config.json")).mode & 0o777).toBe(0o600);
		expect(readConfig(env).auth).toEqual({ type: "token", token: "k" });
	});

	it("finds the closest linked parent directory", () => {
		const config = { links: { "/work/shop": link } };
		expect(findLink(config, "/work/shop/apps/web")?.path).toBe("/work/shop");
		expect(findLink(config, "/work/other")).toBeUndefined();
	});

	it("lets flags beat environment variables, which beat the link", () => {
		const config = { links: { "/w": link } };
		expect(scopeFor(config, "/w", {}, {})).toEqual({ project: "p1", environment: "e1", service: "s1" });
		expect(scopeFor(config, "/w", { service: "worker" }, { SKYLINE_SERVICE: "db" }).service).toBe("worker");
		expect(scopeFor(config, "/w", {}, { SKYLINE_SERVICE: "db" }).service).toBe("db");
		// Another project or environment must not inherit the link's IDs.
		expect(scopeFor(config, "/w", { project: "blog" }, {})).toEqual({ project: "blog", environment: undefined, service: undefined });
		expect(scopeFor(config, "/w", { environment: "staging" }, {})).toEqual({ project: "p1", environment: "staging", service: undefined });
	});
});

describe("auth", () => {
	it("makes an S256 PKCE pair", () => {
		const { verifier, challenge } = pkcePair();
		expect(verifier).toMatch(/^[\w-]{43}$/);
		expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
	});

	it("prefers SKYLINE_TOKEN, then the stored API key, then a fresh OAuth token", async () => {
		const env = { SKYLINE_CONFIG_DIR: join(dir, "c") };
		expect(await accessToken(env)).toBeUndefined();
		writeConfig({ auth: { type: "token", token: "stored" } }, env);
		expect(await accessToken(env)).toBe("stored");
		expect(await accessToken({ ...env, SKYLINE_TOKEN: "ci" })).toBe("ci");
		writeConfig({ auth: { type: "oauth", accessToken: "fresh", expiresAt: Date.now() + 3_600_000, clientId: "c", domain: "t.auth0.com", audience: "a" } }, env);
		expect(await accessToken(env)).toBe("fresh");
	});

	it("refreshes an expiring OAuth token and forgets it only on invalid_grant", async () => {
		const env = { SKYLINE_CONFIG_DIR: join(dir, "c") };
		const old = { type: "oauth" as const, accessToken: "old", refreshToken: "r1", expiresAt: Date.now() - 1, clientId: "c", domain: "t.auth0.com", audience: "a" };
		writeConfig({ auth: old }, env);
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: "new", expires_in: 3600 }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		expect(await accessToken(env)).toBe("new");
		expect(readConfig(env).auth).toMatchObject({ accessToken: "new", refreshToken: "r1" });
		expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://t.auth0.com/oauth/token");

		writeConfig({ auth: old }, env);
		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "temporarily_unavailable" }), { status: 503 }));
		await expect(accessToken(env)).rejects.toThrow("Could not refresh");
		expect(readConfig(env).auth).toBeDefined();

		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 403 }));
		await expect(accessToken(env)).rejects.toThrow("skyline login");
		expect(readConfig(env).auth).toBeUndefined();
	});
	it("renews a refused token before it expires, once across processes", async () => {
		const env = { SKYLINE_CONFIG_DIR: join(dir, "c") };
		const live = { type: "oauth" as const, accessToken: "revoked", refreshToken: "r1", expiresAt: Date.now() + 3_600_000, clientId: "c", domain: "t.auth0.com", audience: "a" };
		writeConfig({ auth: live }, env);
		const fetchMock = vi.fn(async () => new Response(JSON.stringify({ access_token: "renewed", expires_in: 3600 }), { status: 200 }));
		vi.stubGlobal("fetch", fetchMock);
		expect(await renewedAccessToken("revoked", env)).toBe("renewed");
		expect(await renewedAccessToken("revoked", env)).toBe("renewed");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(await renewedAccessToken("x", { ...env, SKYLINE_TOKEN: "ci" })).toBeUndefined();
		writeConfig({ auth: { type: "token", token: "k" } }, env);
		expect(await renewedAccessToken("k", env)).toBeUndefined();
	});
});

describe("httpApi", () => {
	it("speaks the panel's tRPC + superjson wire format", async () => {
		const when = new Date("2026-11-22T10:00:00Z");
		const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
			const u = String(url);
			if (init?.method === "POST") {
				expect(u).toBe("https://sky.example/api/trpc/application.deploy");
				expect(JSON.parse(String(init.body))).toEqual(superjson.serialize({ applicationId: "a1" }));
				return new Response(JSON.stringify({ result: { data: superjson.serialize(true) } }));
			}
			const input = JSON.parse(new URL(u).searchParams.get("input")!);
			expect(superjson.deserialize(input)).toEqual({ environmentId: "e1" });
			return new Response(JSON.stringify({ result: { data: superjson.serialize({ at: when }) } }));
		});
		const api = httpApi("https://sky.example", async () => "tok", fetchMock as never);
		expect(await api.query<{ at: Date }>("rw.canvas", { environmentId: "e1" })).toEqual({ at: when });
		expect(await api.mutate("application.deploy", { applicationId: "a1" })).toBe(true);
		const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
		expect(headers.authorization).toBe("Bearer tok");
	});

	it("tries a call again once with a renewed token after a 401", async () => {
		const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => {
			const auth = (init?.headers as Record<string, string>).authorization;
			return auth === "Bearer new"
				? new Response(JSON.stringify({ result: { data: superjson.serialize("ok") } }))
				: new Response(JSON.stringify({ error: { json: { message: "UNAUTHORIZED", data: { code: "UNAUTHORIZED" } } } }), { status: 401 });
		});
		const renew = vi.fn(async () => "new");
		const api = httpApi("https://sky.example", async () => "old", fetchMock as never, renew);
		expect(await api.mutate("application.deploy", { applicationId: "a1" })).toBe("ok");
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(renew).toHaveBeenCalledWith("old");
		const same = httpApi("https://sky.example", async () => "old", fetchMock as never, async () => "old");
		await expect(same.query("user.get")).rejects.toThrow();
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("turns tRPC errors into readable messages", async () => {
		const zod = JSON.stringify([{ path: ["applicationId"], message: "Required" }]);
		expect(trpcErrorMessage({ error: { json: { message: zod, data: { code: "BAD_REQUEST" } } } }, 400)).toBe("applicationId: Required");
		expect(trpcErrorMessage({ error: { json: { message: "x", data: { code: "UNAUTHORIZED" } } } }, 401)).toContain("skyline login");
		const api = httpApi("https://sky.example", async () => undefined, (async () => new Response(JSON.stringify({ error: { json: { message: "Service not found", data: { code: "NOT_FOUND" } } } }), { status: 404 })) as never);
		await expect(api.query("application.one", { applicationId: "x" })).rejects.toThrow("Service not found");
	});
});

describe("zip", () => {
	it("uploads what git keeps, uncommitted files included", () => {
		execFileSync("git", ["init", "-q"], { cwd: dir });
		writeFileSync(join(dir, ".gitignore"), "dist/\n.env\n");
		writeFileSync(join(dir, "index.js"), "1");
		writeFileSync(join(dir, ".env"), "SECRET=1");
		mkdirSync(join(dir, "dist"));
		writeFileSync(join(dir, "dist", "out.js"), "x");
		mkdirSync(join(dir, "node_modules", "x"), { recursive: true });
		writeFileSync(join(dir, "node_modules", "x", "i.js"), "x");
		expect(selectFiles(dir)).toEqual([".gitignore", "index.js"]);
	});

	it("walks plain directories without .git and node_modules, and zips them", () => {
		mkdirSync(join(dir, "src"));
		writeFileSync(join(dir, "src", "a.txt"), "hello");
		mkdirSync(join(dir, "node_modules"));
		writeFileSync(join(dir, "node_modules", "b.txt"), "no");
		const { files, zip } = zipDirectory(dir);
		expect(files).toEqual(["src/a.txt"]);
		const zipPath = join(dir, "out.zip");
		writeFileSync(zipPath, zip);
		expect(execFileSync("unzip", ["-p", zipPath, "src/a.txt"]).toString()).toBe("hello");
	});
});

describe("mcp proxy", () => {
	it("sends the SEP-2243 headers for 2026-era requests and the negotiated version otherwise", () => {
		const modern = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "deploy", _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } };
		expect(headersFor(modern, undefined)).toEqual({ "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "deploy" });
		expect(headersFor({ id: 2, method: "tools/list" }, "2025-06-18")).toEqual({ "mcp-protocol-version": "2025-06-18" });
		expect(headersFor({ id: 2, method: "initialize" }, undefined)).toEqual({});
	});

	it("reads JSON bodies, batches and SSE streams", () => {
		expect(parseHttpMessages("application/json", '{"id":1}')).toEqual([{ id: 1 }]);
		expect(parseHttpMessages("application/json", '[{"id":1},{"id":2}]')).toHaveLength(2);
		expect(parseHttpMessages("text/event-stream", 'event: message\ndata: {"id":1}\n\nevent: message\ndata: {"id":2}\n\n')).toEqual([{ id: 1 }, { id: 2 }]);
		expect(parseHttpMessages(null, "")).toEqual([]);
	});

	const runProxy = async (
		lines: string[],
		token: string | undefined,
		respond: (body: Record<string, unknown>, headers: Record<string, string>) => Response,
		renew?: (stale: string) => Promise<string | undefined>,
	) => {
		const seen: { body: Record<string, unknown>; headers: Record<string, string> }[] = [];
		vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
			const body = JSON.parse(String(init.body)) as Record<string, unknown>;
			const headers = init.headers as Record<string, string>;
			seen.push({ body, headers });
			return respond(body, headers);
		});
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		let out = "";
		stdout.on("data", (d) => (out += d));
		const done = runMcpProxy("https://sky.example/mcp", async () => token, { stdin: stdin as never, stdout: stdout as never }, renew);
		for (const l of lines) stdin.write(`${l}\n`);
		stdin.end();
		await done;
		return { seen, replies: out.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) };
	};

	it("forwards with the token, learns the protocol version and stays silent on notifications", async () => {
		const { seen, replies } = await runProxy(
			['{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}', '{"jsonrpc":"2.0","method":"notifications/initialized"}', '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'],
			"tok",
			(body) =>
				body.method === "initialize"
					? new Response('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18"}}\n\n', { headers: { "content-type": "text/event-stream" } })
					: body.id === undefined
						? new Response(null, { status: 202 })
						: new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } }), { headers: { "content-type": "application/json" } }),
		);
		expect(seen.every((s) => s.headers.authorization === "Bearer tok")).toBe(true);
		expect(seen.every((s) => s.headers["user-agent"]?.startsWith("skyline-cli/"))).toBe(true);
		expect(seen.find((s) => s.body.method === "tools/list")?.headers["mcp-protocol-version"]).toBe("2025-06-18");
		expect(replies.map((r) => r.id)).toEqual([1, 2]);
	});

	it("tells the panel which agent drives it, from initialize's clientInfo", async () => {
		const { seen } = await runProxy(
			['{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"claude-code","version":"2.1.3"}}}', '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'],
			"tok",
			(body) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { protocolVersion: "2025-06-18" } }), { headers: { "content-type": "application/json" } }),
		);
		expect(seen.map((s) => s.headers["x-skyline-agent"])).toEqual(["claude-code/2.1.3", "claude-code/2.1.3"]);
		expect(agentName({ name: "evil\r\nx: y", version: "1" })).toBe("evilx y/1");
		expect(agentName(undefined)).toBeUndefined();
	});

	it("shows the panel's reason when the app was disconnected", async () => {
		const { replies } = await runProxy(
			['{"jsonrpc":"2.0","id":3,"method":"tools/list"}'],
			"tok",
			() =>
				new Response('{"error":"invalid_token"}', {
					status: 401,
					headers: { "www-authenticate": 'Bearer error="invalid_token", error_description="This app was disconnected from Skyline. Reconnect it in Account > Connected apps."' },
				}),
		);
		expect(replies[0].error.message).toBe("This app was disconnected from Skyline. Reconnect it in Account > Connected apps.");
	});

	it("sends a request again with a renewed token when the panel refuses the current one", async () => {
		const { seen, replies } = await runProxy(
			['{"jsonrpc":"2.0","id":4,"method":"tools/list"}'],
			"old",
			(body, headers) =>
				headers.authorization === "Bearer new"
					? new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: [] } }), { headers: { "content-type": "application/json" } })
					: new Response("{}", { status: 401 }),
			async () => "new",
		);
		expect(seen.map((s) => s.headers.authorization)).toEqual(["Bearer old", "Bearer new"]);
		expect(replies).toEqual([{ jsonrpc: "2.0", id: 4, result: { tools: [] } }]);
	});

	it("answers requests with an auth error when logged out, without calling the panel", async () => {
		const { seen, replies } = await runProxy(['{"jsonrpc":"2.0","id":7,"method":"tools/list"}', '{"jsonrpc":"2.0","method":"notifications/initialized"}'], undefined, () => new Response("{}"));
		expect(seen).toHaveLength(0);
		expect(replies).toEqual([{ jsonrpc: "2.0", id: 7, error: { code: -32001, message: expect.stringContaining("skyline login") } }]);
	});
});

describe("mcp install", () => {
	it("merges into Cursor and Codex configs once, keeping other servers", () => {
		const env = { HOME: dir };
		mkdirSync(join(dir, ".cursor"));
		writeFileSync(join(dir, ".cursor", "mcp.json"), JSON.stringify({ mcpServers: { other: { command: "x" } } }));
		expect(installMcp("cursor", { mcpUrl: "https://sky.example/mcp", clients: {}, env })).toContain("Added");
		expect(installMcp("cursor", { mcpUrl: "https://sky.example/mcp", clients: {}, env })).toContain("already");
		const cursor = JSON.parse(execFileSync("cat", [join(dir, ".cursor", "mcp.json")]).toString());
		expect(Object.keys(cursor.mcpServers)).toEqual(["other", "skyline"]);
		expect(installMcp("codex", { oauth: true, mcpUrl: "https://sky.example/mcp", clients: {}, env })).toContain("Added");
		expect(installMcp("codex", { mcpUrl: "https://sky.example/mcp", clients: {}, env })).toContain("already");
		expect(execFileSync("cat", [join(dir, ".codex", "config.toml")]).toString()).toBe('[mcp_servers.skyline]\nurl = "https://sky.example/mcp"\n');
	});

	it("points agents at the installed wrapper by absolute path", () => {
		mkdirSync(join(dir, "bin"));
		writeFileSync(join(dir, "bin", "skyline"), "#!/bin/sh\n");
		expect(cliCommand(join(dir, "bin", "skyline.mjs"))).toBe(join(dir, "bin", "skyline"));
		expect(cliCommand(join(dir, "dist", "skyline.mjs"))).toBe("skyline");
		const env = { HOME: dir };
		installMcp("cursor", { mcpUrl: "https://sky.example/mcp", clients: {}, command: "/opt/sky/skyline", env });
		expect(JSON.parse(execFileSync("cat", [join(dir, ".cursor", "mcp.json")]).toString()).mcpServers.skyline).toEqual({ command: "/opt/sky/skyline", args: ["mcp"] });
		installMcp("codex", { mcpUrl: "https://sky.example/mcp", clients: {}, command: "/opt/sky/skyline", env });
		expect(execFileSync("cat", [join(dir, ".codex", "config.toml")]).toString()).toBe('[mcp_servers.skyline]\ncommand = "/opt/sky/skyline"\nargs = ["mcp"]\n');
	});
});
