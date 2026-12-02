import { toNodeHandler } from "@modelcontextprotocol/node";
import {
	type AuthInfo,
	bearerAuthChallengeResponse,
	createMcpHandler,
	McpServer,
	OAuthError,
	OAuthErrorCode,
	verifyBearerToken,
} from "@modelcontextprotocol/server";
import { requestBlocked, requestClient, validateRequest } from "@skyline/server";
import { BLOCKED_MESSAGE, recordCall } from "@skyline/server/skyline/connected-apps";
import { auth0Claims, mcpResourceUrl, publicUrl } from "@skyline/server/skyline/external-auth";
import type { SkylineApi } from "@skyline/server/skyline/ops";
import type { NextApiRequest, NextApiResponse } from "next";
import packageInfo from "@/package.json";
import { type CallLogger, registerSkylineTools, SERVER_INSTRUCTIONS } from "@/server/mcp/tools";
import { appRouter } from "@/server/api/root";
import { createTRPCContext } from "@/server/api/trpc";

const metadataUrl = () => `${publicUrl()}/.well-known/oauth-protected-resource/mcp`;

type Call = (input?: unknown) => Promise<unknown>;

class RateLimited extends Error {
	constructor(readonly retryAfter: number | null) {
		super("Rate limit exceeded");
	}
}

const handler = createMcpHandler(
	({ authInfo }) => {
		const server = new McpServer({ name: "skyline", version: packageInfo.version }, { instructions: SERVER_INSTRUCTIONS });
		registerSkylineTools(server, authInfo?.extra?.api as SkylineApi, authInfo?.extra?.log as CallLogger | undefined);
		return server;
	},
	{ responseMode: "json" },
);
const nodeHandler = toNodeHandler(handler);

const writeResponse = async (res: NextApiResponse, r: Response) => {
	res.status(r.status);
	r.headers.forEach((v, k) => res.setHeader(k, v));
	res.end(await r.text());
};

/**
 * Streamable HTTP MCP endpoint, served at /mcp. It takes the same credentials as the API: a
 * Skyline API key (as a Bearer token or x-api-key) or an Auth0 access token for this resource.
 * Tools run in process through the panel's own procedures, so permissions match the UI's.
 */
export default async function mcp(req: NextApiRequest, res: NextApiResponse) {
	const origin = req.headers.origin;
	if (origin && new URL(origin).host !== new URL(publicUrl()).host) {
		res.status(403).json({ error: "Origin not allowed" });
		return;
	}
	const apiKey = req.headers["x-api-key"];
	const header = req.headers.authorization ?? (typeof apiKey === "string" && apiKey ? `Bearer ${apiKey}` : undefined);
	let authInfo: AuthInfo;
	try {
		authInfo = await verifyBearerToken(header, {
			resourceMetadataUrl: metadataUrl(),
			expectedResource: new URL(mcpResourceUrl()),
			verifier: {
				verifyAccessToken: async (token) => {
					const result = await validateRequest(req);
					if ("rateLimited" in result && result.rateLimited) throw new RateLimited(result.rateLimited.retryAfterSeconds);
					if (!result.session || !result.user)
						throw new OAuthError(OAuthErrorCode.InvalidToken, requestBlocked(result) ? BLOCKED_MESSAGE : "Invalid or expired token");
					const jwt = auth0Claims(token);
					return {
						token,
						clientId: String(jwt?.azp ?? jwt?.client_id ?? "skyline-api-key"),
						scopes: typeof jwt?.scope === "string" ? jwt.scope.split(" ") : [],
						// API keys carry no expiry here; the key is checked again on the next request.
						expiresAt: jwt?.exp ?? Math.floor(Date.now() / 1000) + 300,
						resource: new URL(mcpResourceUrl()),
					};
				},
			},
		});
	} catch (e) {
		if (e instanceof RateLimited) {
			if (e.retryAfter) res.setHeader("Retry-After", e.retryAfter);
			res.status(429).json({ error: "rate_limited", error_description: "Too many requests for this API key" });
			return;
		}
		await writeResponse(res, bearerAuthChallengeResponse(e, { resourceMetadataUrl: metadataUrl() }));
		return;
	}

	const ctx = await createTRPCContext({ req, res, info: undefined as never });
	const caller = appRouter.createCaller({ ...ctx, callSource: "mcp" });
	const call = (path: string): Call => {
		const [router, procedure] = path.split(".");
		const fn = (caller as unknown as Record<string, Record<string, Call>>)[router ?? ""]?.[procedure ?? ""];
		if (!fn) throw new Error(`Unknown operation ${path}`);
		return fn;
	};
	const api: SkylineApi = {
		query: (path, input) => call(path)(input) as never,
		mutate: (path, input) => call(path)(input) as never,
	};
	const client = requestClient(await validateRequest(req));
	const { user, session } = ctx;
	const log: CallLogger | undefined =
		client && user && session ? (e) => recordCall({ ...e, userId: user.id, organizationId: session.activeOrganizationId, client, source: "mcp" }) : undefined;
	(req as unknown as { auth: AuthInfo }).auth = { ...authInfo, extra: { api, log } };
	await nodeHandler(req, res);
}

export const config = { api: { bodyParser: false } };
