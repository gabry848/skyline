import { hostname } from "node:os";
import { OpsError, type SkylineApi } from "@skyline/server/skyline/ops";
import superjson from "superjson";

export type Discovery = {
	name?: string;
	version?: string;
	url: string;
	mcpUrl: string;
	auth0: { domain: string; issuer: string; audience: string; clients: Record<string, string> } | null;
};

declare const __SKYLINE_CLI_VERSION__: string;
export const CLI_VERSION = typeof __SKYLINE_CLI_VERSION__ === "string" ? __SKYLINE_CLI_VERSION__ : "dev";
// Platform, host and CI tell the sessions apart in Account → Connected apps.
const uaDetails = () =>
	[process.platform, hostname(), ...(process.env.GITHUB_ACTIONS === "true" ? ["github-actions"] : [])]
		.map((p) => p.replace(/[^\x20-\x7e]|[;()]/g, "").trim())
		.filter(Boolean)
		.join("; ");
export const USER_AGENT = `skyline-cli/${CLI_VERSION} (${uaDetails()})`;

type Fetch = typeof fetch;

export const discover = async (host: string, f: Fetch = fetch): Promise<Discovery> => {
	let res: Response;
	try {
		res = await f(`${host}/.well-known/skyline.json`, { headers: { accept: "application/json", "user-agent": USER_AGENT } });
	} catch (e) {
		throw new OpsError(`Cannot reach ${host}: ${e instanceof Error ? e.message : String(e)}`);
	}
	if (!res.ok) throw new OpsError(`${host} does not look like a Skyline panel (HTTP ${res.status} on /.well-known/skyline.json)`);
	return (await res.json()) as Discovery;
};

type TrpcError = { message?: string; code?: number; data?: { code?: string; httpStatus?: number; zodError?: unknown } };

/** A readable message for a tRPC error body; zod issues are listed by field. */
export const trpcErrorMessage = (body: unknown, status: number) => {
	const raw = (body as { error?: { json?: TrpcError } | TrpcError } | undefined)?.error;
	const err = ((raw as { json?: TrpcError } | undefined)?.json ?? raw) as TrpcError | undefined;
	const code = err?.data?.code;
	if (status === 401 || code === "UNAUTHORIZED")
		return err?.message?.includes("disconnected from Skyline") ? err.message : "Not logged in or the token expired. Run `skyline login`";
	if (status === 429) return "Rate limit reached for this token; try again in a minute";
	let message = err?.message ?? `HTTP ${status}`;
	try {
		const issues = JSON.parse(message) as { path?: (string | number)[]; message?: string }[];
		if (Array.isArray(issues)) message = issues.map((i) => `${(i.path ?? []).join(".") || "input"}: ${i.message}`).join("; ");
	} catch {}
	return code === "FORBIDDEN" ? `Not allowed: ${message}` : message;
};

/**
 * SkylineApi over the panel's tRPC endpoint, with the same superjson wire format as the UI.
 * `token` is called on every request so refreshed OAuth tokens are picked up.
 */
export const httpApi = (
	host: string,
	token: () => Promise<string | undefined>,
	f: Fetch = fetch,
	renew?: (stale: string) => Promise<string | undefined>,
): SkylineApi & { upload: (path: string, form: FormData) => Promise<unknown> } => {
	const parse = async (res: Response) => {
		const text = await res.text();
		let body: unknown;
		try {
			body = text ? JSON.parse(text) : undefined;
		} catch {
			throw new OpsError(res.ok ? `Unexpected answer from Skyline: ${text.slice(0, 200)}` : `HTTP ${res.status}: ${text.slice(0, 200)}`);
		}
		if (!res.ok || (body as { error?: unknown })?.error) throw new OpsError(trpcErrorMessage(body, res.status));
		const data = (body as { result?: { data?: unknown } }).result?.data;
		return data && typeof data === "object" && "json" in (data as object) ? superjson.deserialize(data as never) : data;
	};
	const attempt = async (url: string, init: RequestInit, bearer: string | undefined) => {
		try {
			return await f(url, { ...init, headers: { "user-agent": USER_AGENT, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(init.headers as Record<string, string>) } });
		} catch (e) {
			throw new OpsError(`Cannot reach ${host}: ${e instanceof Error ? e.message : String(e)}`);
		}
	};
	const request = async (url: string, init: RequestInit = {}) => {
		const t = await token();
		const res = await attempt(url, init, t);
		// The panel checks the token before running the call, so trying again after a 401 is safe.
		if (res.status !== 401 || !t || !renew) return res;
		const fresh = await renew(t);
		if (!fresh || fresh === t) return res;
		await res.body?.cancel();
		return attempt(url, init, fresh);
	};
	return {
		query: async <T>(path: string, input?: unknown) => {
			const qs = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(superjson.serialize(input)))}`;
			return (await parse(await request(`${host}/api/trpc/${path}${qs}`))) as T;
		},
		mutate: async <T>(path: string, input?: unknown) =>
			(await parse(
				await request(`${host}/api/trpc/${path}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(superjson.serialize(input ?? null)),
				}),
			)) as T,
		// tRPC takes FormData as is, without the transformer (the panel's drop upload does the same).
		upload: async (path: string, form: FormData) => parse(await request(`${host}/api/trpc/${path}`, { method: "POST", body: form })),
	};
};
