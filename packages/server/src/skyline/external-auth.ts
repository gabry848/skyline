import { asc, desc, eq, sql } from "drizzle-orm";
import { createRemoteJWKSet, decodeJwt, type JWTPayload, jwtVerify } from "jose";
import { db } from "../db";
import { member, user } from "../db/schema";

/**
 * Auth0 as the OAuth authorization server for the MCP endpoint and the CLI. Skyline keeps its own
 * users: an Auth0 access token is accepted when its email (added by a post-login Action, since
 * Auth0 access tokens carry no email by default) belongs to a Skyline user.
 */
export type Auth0Config = {
	domain: string;
	issuer: string;
	audience: string;
	/** Pre-registered public clients, by name: cli, claude-code, cursor… */
	clients: Record<string, string>;
};

export const EMAIL_CLAIM = "https://skyline/email";
const EMAIL_VERIFIED_CLAIM = "https://skyline/email_verified";

export const publicUrl = () => (process.env.SKYLINE_PUBLIC_URL || process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(/\/+$/, "");

export const mcpResourceUrl = () => `${publicUrl()}/mcp`;

const parseClients = (raw: string | undefined) =>
	Object.fromEntries(
		(raw ?? "")
			.split(",")
			.map((p) => p.split("=").map((x) => x.trim()))
			.filter((p): p is [string, string] => p.length === 2 && !!p[0] && !!p[1]),
	);

export const auth0Config = (): Auth0Config | null => {
	const domain = process.env.SKYLINE_AUTH0_DOMAIN?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
	if (!domain) return null;
	return {
		domain,
		issuer: `https://${domain}/`,
		audience: process.env.SKYLINE_AUTH0_AUDIENCE || mcpResourceUrl(),
		clients: parseClients(process.env.SKYLINE_AUTH0_CLIENTS),
	};
};

/** Cheap check before verifying: a JWT whose issuer is the configured tenant. */
export const isAuth0Token = (token: string) => {
	const cfg = auth0Config();
	if (!cfg || token.split(".").length !== 3) return false;
	try {
		return decodeJwt(token).iss === cfg.issuer;
	} catch {
		return false;
	}
};

/** Claims of an Auth0 token, unverified: only for tokens already accepted by validateRequest. */
export const auth0Claims = (token: string) => (isAuth0Token(token) ? decodeJwt(token) : null);

const jwksByDomain = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export const verifyAuth0Token = async (token: string): Promise<JWTPayload> => {
	const cfg = auth0Config();
	if (!cfg) throw new Error("Auth0 is not configured");
	let jwks = jwksByDomain.get(cfg.domain);
	if (!jwks) {
		// The free plan allows 20 JWKS requests per second, so keys are cached for an hour.
		jwks = createRemoteJWKSet(new URL(`${cfg.issuer}.well-known/jwks.json`), { cacheMaxAge: 60 * 60_000, cooldownDuration: 30_000, timeoutDuration: 15_000 });
		jwksByDomain.set(cfg.domain, jwks);
	}
	const options = { issuer: cfg.issuer, audience: cfg.audience, algorithms: ["RS256"] };
	try {
		return (await jwtVerify(token, jwks, options)).payload;
	} catch (error) {
		// Without a fresh key set the download failed, not the token: its timeout also covers reading
		// the body, so an event loop blocked for a few seconds (a cold route bundle) aborts it.
		if (jwks.fresh) throw error;
		return (await jwtVerify(token, jwks, options)).payload;
	}
};

/** The Skyline user and workspace an Auth0 token stands for, or null when nobody matches. */
export const auth0Identity = async (token: string) => {
	const payload = await verifyAuth0Token(token);
	const email = String(payload[EMAIL_CLAIM] ?? payload.email ?? "").trim().toLowerCase();
	if (!email || payload[EMAIL_VERIFIED_CLAIM] === false) return null;
	const row = await db.query.user.findFirst({ where: eq(sql`lower(${user.email})`, email), columns: { id: true } });
	if (!row) return null;
	const m = await db.query.member.findFirst({
		where: eq(member.userId, row.id),
		orderBy: [desc(member.isDefault), asc(member.createdAt)],
		columns: { organizationId: true },
	});
	if (!m) return null;
	return { userId: row.id, organizationId: m.organizationId, payload };
};
