import {
	filterEnvironmentServices,
	findEnvironmentById,
	getContainersByAppNameMatch,
	IS_CLOUD,
	readMainConfig,
	readMonitoringConfig,
} from "@skyline/server";
import { db } from "@skyline/server/db";
import {
	applications,
	compose,
	domains,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	redis,
} from "@skyline/server/db/schema";
import {
	checkServiceAccess,
	findMemberByUserId,
} from "@skyline/server/services/permission";
import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import { parse } from "yaml";
import { z } from "zod";
import { protectedProcedure } from "@/server/api/trpc";

const LOG_TYPES = [
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
] as const;
type LogServiceType = (typeof LOG_TYPES)[number];

const TABLES = {
	application: { table: applications, id: applications.applicationId, envKey: "applications", idKey: "applicationId" },
	compose: { table: compose, id: compose.composeId, envKey: "compose", idKey: "composeId" },
	postgres: { table: postgres, id: postgres.postgresId, envKey: "postgres", idKey: "postgresId" },
	mysql: { table: mysql, id: mysql.mysqlId, envKey: "mysql", idKey: "mysqlId" },
	mariadb: { table: mariadb, id: mariadb.mariadbId, envKey: "mariadb", idKey: "mariadbId" },
	mongo: { table: mongo, id: mongo.mongoId, envKey: "mongo", idKey: "mongoId" },
	redis: { table: redis, id: redis.redisId, envKey: "redis", idKey: "redisId" },
	libsql: { table: libsql, id: libsql.libsqlId, envKey: "libsql", idKey: "libsqlId" },
} as const;

const accessLogEnabled = () => {
	if (IS_CLOUD) return false;
	const raw = readMainConfig();
	if (!raw) return false;
	const cfg = parse(raw) as { accessLog?: { filePath?: string } } | null;
	return !!cfg?.accessLog?.filePath;
};

/* The log surfaces (deployment Deploy/Network logs, project Log Explorer) need, per service, the docker
   targets to stream from and the Traefik access log filtered by the service's own domains. The stock routers only
   expose these per container or for the whole Traefik file (admin only). */
export const rwLogProcedures = {
	logSources: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1), serviceId: z.string().min(1).optional() }))
		.query(async ({ input, ctx }) => {
			let environment = await findEnvironmentById(input.environmentId);
			if (environment.project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this environment" });
			}
			if (ctx.user.role !== "owner" && ctx.user.role !== "admin") {
				const { accessedEnvironments, accessedServices } = await findMemberByUserId(
					ctx.user.id,
					ctx.session.activeOrganizationId,
				);
				if (!accessedEnvironments.includes(environment.environmentId)) {
					throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this environment" });
				}
				environment = filterEnvironmentServices(environment, accessedServices) as typeof environment;
			}
			const env = environment as unknown as Record<string, Record<string, unknown>[] | undefined>;

			const rows = (
				await Promise.all(
					LOG_TYPES.map(async (type) => {
						const t = TABLES[type];
						const ids = (env[t.envKey] ?? [])
							.map((r) => String(r[t.idKey]))
							.filter((id) => !input.serviceId || id === input.serviceId);
						if (!ids.length) return [];
						const found = (await db
							.select()
							.from(t.table as typeof applications)
							.where(inArray(t.id as typeof applications.applicationId, ids))) as unknown as Record<string, unknown>[];
						return found.map((r) => ({
							type,
							id: String(r[t.idKey]),
							name: String(r.name),
							appName: String(r.appName),
							serverId: (r.serverId as string | null) ?? null,
							composeType: (r.composeType as "docker-compose" | "stack" | undefined) ?? null,
						}));
					}),
				)
			).flat();

			return Promise.all(
				rows.map(async (s) => {
					const appType = s.type === "compose" ? (s.composeType === "stack" ? "stack" : "docker-compose") : undefined;
					const all = await getContainersByAppNameMatch(s.appName, appType, s.serverId ?? undefined);
					const containers = (Array.isArray(all) ? all : [])
						// the non-compose lookup greps by name prefix, so "app" would also match "app-2"
						.filter((c) => s.type === "compose" || c.name.startsWith(`${s.appName}.`))
						.map((c) => ({ containerId: c.containerId, name: c.name, state: c.state }));
					return { ...s, containers };
				}),
			);
		}),

	networkLogs: protectedProcedure
		.input(
			z.object({
				serviceId: z.string().min(1),
				type: z.enum(["application", "compose"]),
				start: z.string().optional(),
				end: z.string().optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.serviceId, "read");
			const t = TABLES[input.type as LogServiceType];
			const [svc] = (await db
				.select()
				.from(t.table as typeof applications)
				.where(eq(t.id as typeof applications.applicationId, input.serviceId))
				.limit(1)) as unknown as Record<string, unknown>[];
			const doms = await db.query.domains.findMany({
				where: input.type === "application" ? eq(domains.applicationId, input.serviceId) : eq(domains.composeId, input.serviceId),
				columns: { host: true },
			});
			const hosts = doms.map((d) => d.host.toLowerCase());
			const enabled = accessLogEnabled();
			// Dokploy only reads the access log of the Traefik running next to the dashboard.
			const remote = !!svc?.serverId;
			if (!enabled || remote || !hosts.length) return { enabled, remote, hosts, rows: [] };

			// Without a start the reader stops at the last 500 entries of every host; a day back keeps it bounded.
			const dayAgo = new Date(Date.now() - 24 * 3600e3).toISOString();
			const start = input.start && input.start > dayAgo ? input.start : dayAgo;
			const raw = (await readMonitoringConfig({ start, end: input.end })) ?? "";
			const rows: {
				t: string;
				method: string;
				path: string;
				status: number;
				durationMs: number;
				host: string;
				src: string;
				size: number;
				proto: string;
				ua: string;
				router: string;
				upstream: string;
			}[] = [];
			for (const line of raw.split("\n")) {
				if (!line) continue;
				try {
					const l = JSON.parse(line);
					const host = String(l.RequestHost ?? "").toLowerCase().replace(/:\d+$/, "");
					if (!hosts.includes(host)) continue;
					rows.push({
						t: l.StartUTC ?? l.time,
						method: l.RequestMethod ?? "",
						path: l.RequestPath ?? "",
						status: Number(l.DownstreamStatus ?? 0),
						durationMs: Math.round(Number(l.Duration ?? 0) / 1e6),
						host,
						src: l.ClientAddr ?? l.ClientHost ?? "",
						size: Number(l.DownstreamContentSize ?? 0),
						proto: l.RequestProtocol ?? "",
						ua: l.request_User_Agent ?? "",
						router: l.RouterName ?? "",
						upstream: l.ServiceAddr ?? "",
					});
				} catch {}
			}
			return { enabled, remote, hosts, rows: rows.slice(-1000) };
		}),
};
