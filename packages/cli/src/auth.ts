import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { OpsError } from "@skyline/server/skyline/ops";
import { configDir, type OAuthAuth, readConfig, updateConfig } from "./config";
import type { Discovery } from "./http";

type Env = Record<string, string | undefined>;

export const CALLBACK_PORT = 47130;
const SCOPE = "openid email offline_access";
const REFRESH_MARGIN_MS = 60_000;

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const pkcePair = () => {
	const verifier = b64url(randomBytes(32));
	return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
};

type TokenResponse = { access_token: string; refresh_token?: string; expires_in: number; error?: string; error_description?: string };

const tokenRequest = async (domain: string, body: Record<string, string>): Promise<TokenResponse> => {
	const res = await fetch(`https://${domain}/oauth/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(body),
	});
	const json = (await res.json().catch(() => ({}))) as TokenResponse;
	if (!res.ok && !json.error) json.error = `http_${res.status}`;
	return json;
};

const toAuth = (t: TokenResponse, clientId: string, domain: string, audience: string, previousRefresh?: string): OAuthAuth => ({
	type: "oauth",
	accessToken: t.access_token,
	// Auth0 rotates refresh tokens only when rotation is on; otherwise the old one stays valid.
	refreshToken: t.refresh_token ?? previousRefresh,
	expiresAt: Date.now() + t.expires_in * 1000,
	clientId,
	domain,
	audience,
});

/** No browser to open here: SSH sessions, CI, or a Linux box without a display. */
export const isHeadless = (env: Env = process.env) =>
	!!(env.SSH_CONNECTION || env.SSH_TTY || env.CI) || (process.platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY);

export const openBrowser = (url: string) => {
	const [cmd, args] = process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
	try {
		const child = spawn(cmd as string, args as string[], { stdio: "ignore", detached: true });
		child.on("error", () => {});
		child.unref();
		return true;
	} catch {
		return false;
	}
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const page = (title: string, text: string) =>
	`<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;background:#13111c;color:#f2f2f2;display:grid;place-items:center;height:100vh;margin:0"><div><h1 style="font-weight:600">${title}</h1><p>${text}</p></div>`;

/** Authorization Code + PKCE with a loopback redirect. Resolves null when the port is taken. */
const browserLogin = async (d: NonNullable<Discovery["auth0"]>, clientId: string, log: (s: string) => void): Promise<TokenResponse | null> => {
	const { verifier, challenge } = pkcePair();
	const state = b64url(randomBytes(16));
	const redirectUri = `http://127.0.0.1:${CALLBACK_PORT}/callback`;
	const authorize = new URL(`https://${d.domain}/authorize`);
	for (const [k, v] of Object.entries({
		response_type: "code",
		client_id: clientId,
		redirect_uri: redirectUri,
		scope: SCOPE,
		audience: d.audience,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state,
	}))
		authorize.searchParams.set(k, v);

	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			server.close();
			reject(new OpsError("Login timed out after 5 minutes"));
		}, 5 * 60_000);
		const server = createServer(async (req, res) => {
			const url = new URL(req.url ?? "/", redirectUri);
			if (url.pathname !== "/callback") {
				res.writeHead(404).end();
				return;
			}
			const finish = (status: number, title: string, text: string) => res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(page(title, text));
			if (url.searchParams.get("state") !== state) return finish(400, "Login failed", "The state did not match. Run skyline login again.");
			const error = url.searchParams.get("error");
			if (error) {
				finish(400, "Login failed", url.searchParams.get("error_description") ?? error);
				clearTimeout(timer);
				server.close();
				return reject(new OpsError(`Login refused: ${url.searchParams.get("error_description") ?? error}`));
			}
			const code = url.searchParams.get("code") ?? "";
			const t = await tokenRequest(d.domain, { grant_type: "authorization_code", client_id: clientId, code_verifier: verifier, code, redirect_uri: redirectUri });
			clearTimeout(timer);
			server.close();
			if (t.error || !t.access_token) {
				finish(400, "Login failed", t.error_description ?? t.error ?? "No token");
				return reject(new OpsError(`Login failed: ${t.error_description ?? t.error}`));
			}
			finish(200, "Logged in to Skyline", "You can close this tab and go back to the terminal.");
			resolve(t);
		});
		server.on("error", (e: NodeJS.ErrnoException) => {
			clearTimeout(timer);
			if (e.code === "EADDRINUSE") resolve(null);
			else reject(e);
		});
		server.listen(CALLBACK_PORT, "127.0.0.1", () => {
			const opened = openBrowser(authorize.toString());
			log(opened ? "Opening the browser to log in…" : "Open this URL to log in:");
			log(authorize.toString());
		});
	});
};

/** RFC 8628 device flow: works over SSH and in containers. */
const deviceLogin = async (d: NonNullable<Discovery["auth0"]>, clientId: string, log: (s: string) => void): Promise<TokenResponse> => {
	const res = await fetch(`https://${d.domain}/oauth/device/code`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ client_id: clientId, scope: SCOPE, audience: d.audience }),
	});
	const code = (await res.json().catch(() => ({}))) as {
		device_code?: string;
		user_code?: string;
		verification_uri?: string;
		verification_uri_complete?: string;
		interval?: number;
		expires_in?: number;
		error_description?: string;
	};
	if (!res.ok || !code.device_code) throw new OpsError(`Device login is not available: ${code.error_description ?? `HTTP ${res.status}`}`);
	log(`Open ${code.verification_uri_complete ?? code.verification_uri} and confirm the code ${code.user_code}`);
	let interval = (code.interval ?? 5) * 1000;
	const deadline = Date.now() + (code.expires_in ?? 900) * 1000;
	while (Date.now() < deadline) {
		await sleep(interval);
		const t = await tokenRequest(d.domain, { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: code.device_code, client_id: clientId });
		if (t.access_token) return t;
		if (t.error === "authorization_pending") continue;
		if (t.error === "slow_down") {
			interval += 5000;
			continue;
		}
		throw new OpsError(`Login failed: ${t.error_description ?? t.error}`);
	}
	throw new OpsError("The login code expired; run skyline login again");
};

export const oauthLogin = async (d: Discovery, opts: { browserless?: boolean }, log: (s: string) => void, env: Env = process.env) => {
	const a = d.auth0;
	if (!a) throw new OpsError(`${d.url} has no OAuth login configured. Create an API token in Account › Tokens and run: skyline login --token <token>`);
	const clientId = a.clients.cli;
	if (!clientId) throw new OpsError(`${d.url} has no CLI client configured in Auth0 (SKYLINE_AUTH0_CLIENTS needs cli=…); use --token`);
	const t = (!opts.browserless && !isHeadless(env) ? await browserLogin(a, clientId, log) : null) ?? (await deviceLogin(a, clientId, log));
	return toAuth(t, clientId, a.domain, a.audience);
};

const lockPath = (env: Env) => join(configDir(env), "refresh.lock");

/** One refresh at a time across processes; a lock older than 30 s is left over from a crash. */
const withRefreshLock = async <T>(env: Env, fn: () => Promise<T>): Promise<T> => {
	const p = lockPath(env);
	for (let i = 0; ; i++) {
		try {
			closeSync(openSync(p, "wx", 0o600));
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
			try {
				if (Date.now() - statSync(p).mtimeMs > 30_000) unlinkSync(p);
			} catch {}
			if (i > 100) throw new OpsError(`Another skyline process holds ${p}; delete it if none is running`);
			await sleep(150);
		}
	}
	try {
		return await fn();
	} finally {
		try {
			unlinkSync(p);
		} catch {}
	}
};

/** The token to send: SKYLINE_TOKEN, a stored API key, or a fresh OAuth access token. */
export const accessToken = async (env: Env = process.env): Promise<string | undefined> => {
	if (env.SKYLINE_TOKEN) return env.SKYLINE_TOKEN;
	const a = readConfig(env).auth;
	if (!a) return undefined;
	if (a.type === "token") return a.token;
	if (a.expiresAt - REFRESH_MARGIN_MS > Date.now()) return a.accessToken;
	return withRefreshLock(env, async () => {
		const current = readConfig(env).auth;
		if (current?.type === "oauth" && current.expiresAt - REFRESH_MARGIN_MS > Date.now()) return current.accessToken;
		if (current?.type !== "oauth" || !current.refreshToken) throw new OpsError("Your session expired. Run `skyline login`");
		return refreshStored(current, current.refreshToken, env);
	});
};

/**
 * A new access token after the panel refused `stale` before it expired: its session was revoked, or
 * the app was disconnected and reconnected. Undefined when there is no OAuth session to renew.
 */
export const renewedAccessToken = async (stale: string, env: Env = process.env): Promise<string | undefined> => {
	if (env.SKYLINE_TOKEN) return undefined;
	const a = readConfig(env).auth;
	if (a?.type !== "oauth" || !a.refreshToken) return undefined;
	return withRefreshLock(env, async () => {
		const current = readConfig(env).auth;
		if (current?.type !== "oauth" || !current.refreshToken) return undefined;
		// Auth0 rotates refresh tokens and revokes the family when one is reused, so a token another
		// skyline process already renewed must not be renewed again.
		if (current.accessToken !== stale) return current.accessToken;
		return refreshStored(current, current.refreshToken, env);
	});
};

const refreshStored = async (current: OAuthAuth, refreshToken: string, env: Env) => {
	const t = await tokenRequest(current.domain, { grant_type: "refresh_token", client_id: current.clientId, refresh_token: refreshToken });
	// Only a refused refresh token ends the session; an outage must not log everyone out.
	if (t.error === "invalid_grant") {
		updateConfig((c) => {
			delete c.auth;
		}, env);
		throw new OpsError("Your session expired. Run `skyline login`");
	}
	if (t.error || !t.access_token) throw new OpsError(`Could not refresh the session: ${t.error_description ?? t.error}`);
	const next = toAuth(t, current.clientId, current.domain, current.audience, refreshToken);
	updateConfig((c) => {
		c.auth = next;
	}, env);
	return next.accessToken;
};
