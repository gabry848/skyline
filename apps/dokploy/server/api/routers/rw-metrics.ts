import { execAsync, execAsyncRemote, findDeploymentById, findEnvironmentById } from "@skyline/server";
import { db } from "@skyline/server/db";
import { checkServiceAccess, checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import {
	findReferencedService,
	getFlows,
	getMetricSeries,
	getRetentionSettings,
	HOST_SCOPE,
	logStoreSize,
	MAX_RETENTION_DAYS,
	readStoredLogs,
	setRetentionSettings,
} from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { eq, inArray } from "drizzle-orm";
import { quote } from "shell-quote";
import { z } from "zod";
import { adminProcedure, protectedProcedure, withPermission } from "@/server/api/trpc";
import { loadMount } from "./rw-data";
import { TABLES, TYPES } from "./rw-observability";

const range = {
	from: z.date(),
	to: z.date(),
	maxPoints: z.number().int().min(10).max(2000).optional(),
};

const appNameOf = async (type: (typeof TYPES)[number], id: string) => {
	const t = TABLES[type];
	const [row] = (await db
		.select()
		.from(t.table as typeof TABLES.application.table)
		.where(eq(t.id as typeof TABLES.application.id, id))) as unknown as { appName: string }[];
	if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Service not found" });
	return row.appName;
};

export const rwMetricsProcedures = {
	/** Stored history for the VM: CPU and iowait in cores, memory, disk and network. */
	hostMetrics: adminProcedure.input(z.object(range)).query(async ({ input }) => {
		const res = await getMetricSeries({ scopes: [HOST_SCOPE], ...input });
		return { step: res.step, points: res.series[HOST_SCOPE] ?? [] };
	}),

	/** Stored history for services, keyed by service id. CPU is in cores. */
	serviceMetrics: withPermission("monitoring", "read")
		.input(
			z.object({
				services: z.array(z.object({ type: z.enum(TYPES), id: z.string().min(1) })).min(1).max(60),
				...range,
			}),
		)
		.query(async ({ ctx, input }) => {
			const scopes = new Map<string, string>();
			for (const s of input.services) {
				await checkServiceAccess(ctx, s.id, "read");
				scopes.set(s.id, `app:${await appNameOf(s.type, s.id)}`);
			}
			const res = await getMetricSeries({
				scopes: [...new Set(scopes.values())],
				from: input.from,
				to: input.to,
				maxPoints: input.maxPoints,
			});
			return {
				step: res.step,
				series: Object.fromEntries([...scopes].map(([id, scope]) => [id, res.series[scope] ?? []])),
			};
		}),

	/** Stored log lines (beyond Docker's own buffer), newest last, keyed by service id. */
	logHistory: withPermission("monitoring", "read")
		.input(
			z.object({
				services: z.array(z.object({ type: z.enum(TYPES), id: z.string().min(1) })).min(1).max(30),
				from: z.date(),
				to: z.date(),
				contains: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(5000).default(1000),
			}),
		)
		.query(async ({ ctx, input }) => {
			const byApp = new Map<string, string>();
			for (const s of input.services) {
				await checkServiceAccess(ctx, s.id, "read");
				byApp.set(await appNameOf(s.type, s.id), s.id);
			}
			const lines = await readStoredLogs({
				appNames: [...byApp.keys()],
				from: input.from,
				to: input.to,
				contains: input.contains,
				limit: input.limit,
			});
			return lines;
		}),

	/** Outgoing and incoming TCP connections of a service, with peers resolved to services. */
	serviceFlows: withPermission("monitoring", "read")
		.input(z.object({ type: z.enum(TYPES), id: z.string().min(1), from: z.date(), to: z.date() }))
		.query(async ({ ctx, input }) => {
			await checkServiceAccess(ctx, input.id, "read");
			const appName = await appNameOf(input.type, input.id);
			const flows = await getFlows({ scopes: [appName], from: input.from, to: input.to });
			const names = [...new Set(flows.flatMap((f) => [f.src, f.dst]).filter((n): n is string => !!n && n !== appName))];
			const peers = new Map<string, { type: (typeof TYPES)[number]; id: string; name: string }>();
			if (names.length) {
				for (const type of TYPES) {
					const t = TABLES[type];
					const rows = (await db
						.select()
						.from(t.table as typeof TABLES.application.table)
						.where(inArray((t.table as typeof TABLES.application.table).appName, names))) as unknown as Record<string, unknown>[];
					for (const r of rows) {
						const env = r.environmentId as string | undefined;
						if (!env) continue;
						peers.set(String(r.appName), { type, id: String(r[t.idKey]), name: String(r.name) });
					}
				}
			}
			return flows.map((f) => {
				const outgoing = f.src === appName;
				const other = outgoing ? f.dst : f.src;
				return {
					direction: outgoing ? ("out" as const) : ("in" as const),
					peer: other ? (peers.get(other) ?? { type: null, id: null, name: other }) : { type: null, id: null, name: f.dstAddr },
					address: outgoing ? f.dstAddr : null,
					port: f.dstPort,
					peak: f.peak,
					samples: f.samples,
					firstSeen: f.firstSeen,
					lastSeen: f.lastSeen,
				};
			});
		}),

	/** Deploy phases with their start times, read from the ##skyline-step markers in the log. */
	deploymentSteps: withPermission("deployment", "read")
		.input(z.object({ deploymentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const d = await findDeploymentById(input.deploymentId);
			const serviceId = d.application?.applicationId ?? d.compose?.composeId;
			if (!serviceId) return [];
			await checkServiceAccess(ctx, serviceId, "read");
			const serverId = d.buildServerId ?? d.serverId ?? d.application?.serverId ?? d.compose?.serverId ?? null;
			const cmd = `grep -a '^##skyline-step ' ${quote([d.logPath])} || true`;
			const { stdout } = serverId ? await execAsyncRemote(serverId, cmd) : await execAsync(cmd);
			return stdout
				.split("\n")
				.map((l) => l.trim().split(" "))
				.filter((p) => p.length === 3 && !Number.isNaN(Date.parse(p[2]!)))
				.map(([, step, at]) => ({ step: step!, at: at! }));
		}),

	/** Stored size history of a volume (sampled every 10 minutes); diskUsed is in bytes. */
	volumeMetrics: protectedProcedure
		.input(z.object({ mountId: z.string().min(1), ...range }))
		.query(async ({ ctx, input }) => {
			const { mount } = await loadMount(input.mountId);
			await checkServicePermissionAndAccess(ctx, mount.serviceId, { volume: ["read"] });
			const scope = `volume:${mount.volumeName}`;
			const res = await getMetricSeries({ scopes: [scope], from: input.from, to: input.to, maxPoints: input.maxPoints });
			return { step: res.step, points: res.series[scope] ?? [] };
		}),

	/** Links between the services of an environment for the canvas layers. */
	canvasLinks: withPermission("monitoring", "read")
		.input(z.object({ environmentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const environment = await findEnvironmentById(input.environmentId);
			if (environment.project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this environment" });
			}
			const services: { key: string; name: string; appName: string; env: string }[] = [];
			for (const type of TYPES) {
				const t = TABLES[type];
				const rows = (await db
					.select()
					.from(t.table as typeof TABLES.application.table)
					.where(eq((t.table as typeof TABLES.application.table).environmentId, input.environmentId))) as unknown as Record<string, unknown>[];
				for (const r of rows) services.push({ key: `${type}:${String(r[t.idKey])}`, name: String(r.name ?? ""), appName: String(r.appName), env: String(r.env ?? "") });
			}
			const byApp = new Map(services.map((x) => [x.appName, x.key]));
			const variables: { from: string; to: string; names: string[] }[] = [];
			for (const src of services) {
				const hits = new Map<string, string[]>();
				for (const line of src.env.split("\n")) {
					const m = line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*(.*)$/);
					if (!m) continue;
					const others = services.filter((dst) => dst.key !== src.key);
					const referenced = new Set<string>();
					for (const ref of m[2]!.matchAll(/\$\{\{\s*([^{}]+?)\.[A-Za-z_]\w*\s*\}\}/g)) {
						const name = ref[1]!.trim();
						if (/^(project|environment|vault)(\.|$)/.test(name)) continue;
						const dst = findReferencedService(others, name);
						if (dst) referenced.add(dst.key);
					}
					for (const dst of others) {
						if (!dst.appName) continue;
						if (
							referenced.has(dst.key) ||
							new RegExp(`(^|[^\\w-])${dst.appName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w-]|$)`).test(m[2]!)
						) {
							hits.set(dst.key, [...(hits.get(dst.key) ?? []), m[1]!]);
						}
					}
				}
				for (const [to, names] of hits) variables.push({ from: src.key, to, names });
			}
			const flows = await getFlows({
				scopes: services.map((x) => x.appName),
				from: new Date(Date.now() - 15 * 60_000),
				to: new Date(),
			});
			const traffic = new Map<string, { from: string; to: string; connections: number; ports: number[] }>();
			for (const f of flows) {
				const from = byApp.get(f.src);
				const to = f.dst ? byApp.get(f.dst) : undefined;
				if (!from || !to || from === to) continue;
				const k = `${from}>${to}`;
				const cur = traffic.get(k) ?? { from, to, connections: 0, ports: [] };
				cur.connections = Math.max(cur.connections, f.peak);
				if (!cur.ports.includes(f.dstPort)) cur.ports.push(f.dstPort);
				traffic.set(k, cur);
			}
			return { variables, traffic: [...traffic.values()] };
		}),

	retention: adminProcedure.query(async () => ({
		...(await getRetentionSettings()),
		max: MAX_RETENTION_DAYS,
		logBytes: await logStoreSize(),
	})),

	setRetention: adminProcedure
		.input(
			z.object({
				metricsDays: z.number().int().min(1).max(MAX_RETENTION_DAYS).optional(),
				logsDays: z.number().int().min(1).max(MAX_RETENTION_DAYS).optional(),
			}),
		)
		.mutation(({ input }) => setRetentionSettings(input)),
};
