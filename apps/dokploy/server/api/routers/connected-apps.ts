import { db } from "@skyline/server/db";
import { apikey, connectedAppBlock, connectedAppCall, connectedAppSession } from "@skyline/server/db/schema";
import {
	type AppLogo,
	clientLabel,
	forgetSessions,
	oauthAppInfo,
	oauthClientIdForSlug,
	RETENTION_DAYS,
} from "@skyline/server/skyline/connected-apps";
import { TRPCError } from "@trpc/server";
import { and, count, desc, eq, gt, gte, isNull, max, not, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const LIVE_MS = 15 * 60_000;
const TOKEN_PREFIX = "token-";

type AppRef =
	| { kind: "oauth"; app: string; clientId: string; slug: string; name: string; note: string | null; logo: AppLogo | null }
	| { kind: "key"; app: string; keyId: string; slug: string; name: string; note: string | null; logo: AppLogo | null };

const s = connectedAppSession;
const c = connectedAppCall;

const keyInfo = (key: { id: string; name: string | null }, gha: boolean) => ({
	kind: "key" as const,
	app: `key:${key.id}`,
	keyId: key.id,
	slug: `${TOKEN_PREFIX}${key.id}`,
	// The CLI says in its user agent when it runs in GitHub Actions; the token itself cannot tell.
	name: gha ? "GitHub Actions" : key.name || "API token",
	note: gha ? `Token ${key.name || "without a name"}` : "API token",
	logo: gha ? ("github" as const) : null,
});

const oauthInfo = (clientId: string) => {
	const info = oauthAppInfo(clientId);
	return { kind: "oauth" as const, app: `oauth:${clientId}`, clientId, slug: info.slug, name: info.name, note: null, logo: info.logo };
};

const usedFromGithub = async (userId: string, app: string) => {
	const [row] = await db
		.select({ gha: sql<boolean>`coalesce(bool_or(${c.userAgent} ilike '%github-actions%'), false)` })
		.from(c)
		.where(and(eq(c.userId, userId), eq(c.app, app)));
	return !!row?.gha;
};

const resolveApp = async (userId: string, slug: string): Promise<AppRef> => {
	if (slug.startsWith(TOKEN_PREFIX)) {
		const key = await db.query.apikey.findFirst({
			where: and(eq(apikey.id, slug.slice(TOKEN_PREFIX.length)), eq(apikey.referenceId, userId)),
			columns: { id: true, name: true },
		});
		if (!key) throw new TRPCError({ code: "NOT_FOUND", message: "App not found" });
		return keyInfo(key, await usedFromGithub(userId, `key:${key.id}`));
	}
	const clientId = oauthClientIdForSlug(slug);
	const [seen, blocked] = await Promise.all([
		db.select({ id: s.id }).from(s).where(and(eq(s.userId, userId), eq(s.clientId, clientId))).limit(1),
		db.select({ id: connectedAppBlock.clientId }).from(connectedAppBlock).where(and(eq(connectedAppBlock.userId, userId), eq(connectedAppBlock.clientId, clientId))).limit(1),
	]);
	if (!seen.length && !blocked.length) throw new TRPCError({ code: "NOT_FOUND", message: "App not found" });
	return oauthInfo(clientId);
};

const isBlocked = async (userId: string, clientId: string) =>
	(await db.select({ id: connectedAppBlock.clientId }).from(connectedAppBlock).where(and(eq(connectedAppBlock.userId, userId), eq(connectedAppBlock.clientId, clientId))).limit(1)).length > 0;

const activeSession = () => and(gt(s.expiresAt, new Date()), isNull(s.revokedAt));

const validTimeZone = (tz?: string) => {
	if (!tz) return "UTC";
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return tz;
	} catch {
		return "UTC";
	}
};

const latest = (...dates: (Date | null | undefined)[]) =>
	dates.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

const appSlug = z.string().min(1).max(200);

export const connectedAppsRouter = createTRPCRouter({
	list: protectedProcedure.query(async ({ ctx }) => {
		const userId = ctx.user.id;
		const since7 = new Date(Date.now() - 7 * 864e5);
		const [sessions, blocks, keys, calls] = await Promise.all([
			db
				.select({
					clientId: s.clientId,
					lastSeen: max(s.lastSeenAt),
					active: sql<number>`count(*) filter (where ${activeSession()})`.mapWith(Number),
				})
				.from(s)
				.where(eq(s.userId, userId))
				.groupBy(s.clientId),
			db.select({ clientId: connectedAppBlock.clientId }).from(connectedAppBlock).where(eq(connectedAppBlock.userId, userId)),
			db.query.apikey.findMany({ where: eq(apikey.referenceId, userId), columns: { id: true, name: true, lastRequest: true } }),
			db
				.select({
					app: c.app,
					week: sql<number>`count(*) filter (where ${gte(c.createdAt, since7)})`.mapWith(Number),
					last: max(c.createdAt),
					gha: sql<boolean>`coalesce(bool_or(${c.userAgent} ilike '%github-actions%'), false)`,
				})
				.from(c)
				.where(eq(c.userId, userId))
				.groupBy(c.app),
		]);
		const callsByApp = new Map(calls.map((r) => [r.app, r]));
		const blocked = new Set(blocks.map((b) => b.clientId));
		const clientIds = [...new Set([...sessions.map((r) => r.clientId), ...blocked])];
		const now = Date.now();

		const oauth = clientIds.map((clientId) => {
			const info = oauthInfo(clientId);
			const sess = sessions.find((r) => r.clientId === clientId);
			const used = callsByApp.get(info.app);
			const lastUsed = latest(sess?.lastSeen, used?.last);
			return {
				...info,
				sessions: sess?.active ?? 0,
				lastUsed,
				calls7d: used?.week ?? 0,
				blocked: blocked.has(clientId),
				live: !!lastUsed && now - lastUsed.getTime() < LIVE_MS,
			};
		});
		const tokens = keys
			.filter((k) => k.lastRequest || callsByApp.has(`key:${k.id}`))
			.map((k) => {
				const used = callsByApp.get(`key:${k.id}`);
				const lastUsed = latest(k.lastRequest, used?.last);
				return {
					...keyInfo(k, !!used?.gha),
					sessions: 0,
					lastUsed,
					calls7d: used?.week ?? 0,
					blocked: false,
					live: !!lastUsed && now - lastUsed.getTime() < LIVE_MS,
				};
			});
		return [...oauth, ...tokens].sort(
			(a, b) => Number(a.blocked) - Number(b.blocked) || (b.lastUsed?.getTime() ?? 0) - (a.lastUsed?.getTime() ?? 0),
		);
	}),

	get: protectedProcedure
		.input(z.object({ slug: appSlug, days: z.number().int().min(1).max(RETENTION_DAYS), tz: z.string().max(64).optional() }))
		.query(async ({ ctx, input }) => {
			const userId = ctx.user.id;
			const ref = await resolveApp(userId, input.slug);
			const tz = validTimeZone(input.tz);
			// Calendar days counted back from today in the viewer's zone; subtracting 24 h would repeat
			// or skip a day across a DST change.
			const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
				.format(new Date())
				.split("-")
				.map(Number) as [number, number, number];
			const keys = Array.from({ length: input.days }, (_, i) => new Date(Date.UTC(y, m - 1, d - (input.days - 1 - i))).toISOString().slice(0, 10));
			const localDay = sql<string>`to_char(date_trunc('day', (${c.createdAt} at time zone 'UTC') at time zone ${tz}), 'YYYY-MM-DD')`;
			const inWindow = and(
				eq(c.userId, userId),
				eq(c.app, ref.app),
				gte(c.createdAt, new Date(Date.now() - (input.days + 1) * 864e5)),
				sql`${localDay} >= ${keys[0]}`,
			);

			const [perDay, tools, [last], sessions, token, blocked] = await Promise.all([
				db
					.select({
						day: localDay,
						r: sql<number>`count(*) filter (where ${c.ok} and not ${c.write})`.mapWith(Number),
						w: sql<number>`count(*) filter (where ${c.ok} and ${c.write})`.mapWith(Number),
						e: sql<number>`count(*) filter (where not ${c.ok})`.mapWith(Number),
					})
					.from(c)
					.where(inWindow)
					// By position: the day expression carries the time zone as a parameter, and Postgres
					// does not match a parameterized expression in GROUP BY with the one in SELECT.
					.groupBy(sql`1`),
				db
					.select({ name: c.name, count: count(), write: sql<boolean>`bool_or(${c.write})` })
					.from(c)
					.where(inWindow)
					.groupBy(c.name)
					.orderBy(desc(count()))
					.limit(6),
				db.select({ at: max(c.createdAt) }).from(c).where(and(eq(c.userId, userId), eq(c.app, ref.app))),
				ref.kind === "oauth"
					? db
							.select()
							.from(s)
							.where(and(eq(s.userId, userId), eq(s.clientId, ref.clientId), activeSession()))
							.orderBy(desc(s.lastSeenAt))
							.limit(20)
					: Promise.resolve([]),
				ref.kind === "key"
					? db.query.apikey.findFirst({ where: eq(apikey.id, ref.keyId), columns: { start: true, createdAt: true, expiresAt: true, lastRequest: true } })
					: Promise.resolve(undefined),
				ref.kind === "oauth" ? isBlocked(userId, ref.clientId) : Promise.resolve(false),
			]);

			const byDay = new Map(perDay.map((d) => [d.day, d]));
			const days = keys.map((date) => {
				const d = byDay.get(date);
				return { date, r: d?.r ?? 0, w: d?.w ?? 0, e: d?.e ?? 0 };
			});
			const lastCall = latest(last?.at, sessions[0]?.lastSeenAt, token?.lastRequest);
			return {
				...ref,
				blocked,
				live: !!lastCall && Date.now() - lastCall.getTime() < LIVE_MS,
				lastCall,
				days,
				totals: {
					calls: days.reduce((a, d) => a + d.r + d.w + d.e, 0),
					writes: days.reduce((a, d) => a + d.w, 0),
					errors: days.reduce((a, d) => a + d.e, 0),
				},
				tools: tools.map((t) => ({ name: t.name, count: t.count, write: !!t.write })),
				sessions: sessions.map((r) => ({
					id: r.id,
					label: clientLabel(r.userAgent, r.agent),
					web: !r.userAgent?.startsWith("skyline-cli/"),
					ip: r.ip,
					firstSeenAt: r.firstSeenAt,
					lastSeenAt: r.lastSeenAt,
					expiresAt: r.expiresAt,
					live: Date.now() - r.lastSeenAt.getTime() < LIVE_MS,
				})),
				token: token ?? null,
			};
		}),

	calls: protectedProcedure
		.input(
			z.object({
				slug: appSlug,
				filter: z.enum(["all", "read", "write", "error"]).default("all"),
				offset: z.number().int().min(0).default(0),
				limit: z.number().int().min(1).max(100).default(20),
			}),
		)
		.query(async ({ ctx, input }) => {
			const ref = await resolveApp(ctx.user.id, input.slug);
			const filters: SQL[] = [eq(c.userId, ctx.user.id), eq(c.app, ref.app)];
			if (input.filter === "read") filters.push(eq(c.ok, true), eq(c.write, false));
			if (input.filter === "write") filters.push(eq(c.ok, true), eq(c.write, true));
			if (input.filter === "error") filters.push(not(c.ok));
			const where = and(...filters);
			const [rows, [total]] = await Promise.all([
				db.select().from(c).where(where).orderBy(desc(c.createdAt)).limit(input.limit).offset(input.offset),
				db.select({ n: count() }).from(c).where(where),
			]);
			return {
				total: total?.n ?? 0,
				items: rows.map((r) => ({
					id: r.id,
					createdAt: r.createdAt,
					name: r.name,
					source: r.source,
					write: r.write,
					ok: r.ok,
					project: r.project,
					service: r.service,
					args: r.args,
					result: r.result,
					durationMs: r.durationMs,
					from: clientLabel(r.userAgent, r.agent),
				})),
			};
		}),

	revokeSession: protectedProcedure.input(z.object({ sessionId: z.string().min(1) })).mutation(async ({ ctx, input }) => {
		const rows = await db
			.update(s)
			.set({ revokedAt: new Date() })
			.where(and(eq(s.id, input.sessionId), eq(s.userId, ctx.user.id), isNull(s.revokedAt)))
			.returning({ id: s.id, clientId: s.clientId });
		if (!rows.length) throw new TRPCError({ code: "NOT_FOUND", message: "Session not found" });
		forgetSessions(rows.map((r) => r.id));
		await audit(ctx, { action: "delete", resourceType: "session", resourceId: input.sessionId, resourceName: oauthAppInfo(rows[0]!.clientId).name });
		return true;
	}),

	/** OAuth apps stay blocked until reconnected: their refresh tokens would otherwise mint new access tokens. */
	disconnect: protectedProcedure.input(z.object({ slug: appSlug })).mutation(async ({ ctx, input }) => {
		const ref = await resolveApp(ctx.user.id, input.slug);
		if (ref.kind === "key") {
			await db.delete(apikey).where(and(eq(apikey.id, ref.keyId), eq(apikey.referenceId, ctx.user.id)));
		} else {
			await db.insert(connectedAppBlock).values({ userId: ctx.user.id, clientId: ref.clientId }).onConflictDoNothing();
			const revoked = await db
				.update(s)
				.set({ revokedAt: new Date() })
				.where(and(eq(s.userId, ctx.user.id), eq(s.clientId, ref.clientId), isNull(s.revokedAt)))
				.returning({ id: s.id });
			forgetSessions(revoked.map((r) => r.id));
		}
		await audit(ctx, { action: "delete", resourceType: ref.kind === "key" ? "user" : "session", resourceId: ref.app, resourceName: ref.name });
		return true;
	}),

	reconnect: protectedProcedure.input(z.object({ slug: appSlug })).mutation(async ({ ctx, input }) => {
		const ref = await resolveApp(ctx.user.id, input.slug);
		if (ref.kind !== "oauth") throw new TRPCError({ code: "BAD_REQUEST", message: "Only OAuth apps can be reconnected" });
		await db.delete(connectedAppBlock).where(and(eq(connectedAppBlock.userId, ctx.user.id), eq(connectedAppBlock.clientId, ref.clientId)));
		await audit(ctx, { action: "update", resourceType: "session", resourceId: ref.app, resourceName: ref.name });
		return true;
	}),
});
