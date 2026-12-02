import {
	execAsync,
	execAsyncRemote,
	filterEnvironmentServices,
	findEnvironmentById,
	getRemoteDocker,
	readStatsFile,
	recordAdvancedStats,
} from "@skyline/server";
import { IS_CLOUD } from "@skyline/server/constants";
import { db } from "@skyline/server/db";
import {
	applications,
	compose,
	libsql,
	mariadb,
	mongo,
	mysql,
	postgres,
	redis,
} from "@skyline/server/db/schema";
import { findMemberByUserId } from "@skyline/server/services/permission";
import { TRPCError } from "@trpc/server";
import { inArray } from "drizzle-orm";
import { z } from "zod";
import { withPermission } from "@/server/api/trpc";

export const TYPES = ["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
type MetricType = (typeof TYPES)[number];

export const TABLES = {
	application: { table: applications, id: applications.applicationId, envKey: "applications", idKey: "applicationId" },
	compose: { table: compose, id: compose.composeId, envKey: "compose", idKey: "composeId" },
	postgres: { table: postgres, id: postgres.postgresId, envKey: "postgres", idKey: "postgresId" },
	mysql: { table: mysql, id: mysql.mysqlId, envKey: "mysql", idKey: "mysqlId" },
	mariadb: { table: mariadb, id: mariadb.mariadbId, envKey: "mariadb", idKey: "mariadbId" },
	mongo: { table: mongo, id: mongo.mongoId, envKey: "mongo", idKey: "mongoId" },
	redis: { table: redis, id: redis.redisId, envKey: "redis", idKey: "redisId" },
	libsql: { table: libsql, id: libsql.libsqlId, envKey: "libsql", idKey: "libsqlId" },
} as const;

const STATS_FORMAT =
	'{"BlockIO":"{{.BlockIO}}","CPUPerc":"{{.CPUPerc}}","Container":"{{.Container}}","ID":"{{.ID}}","MemPerc":"{{.MemPerc}}","MemUsage":"{{.MemUsage}}","Name":"{{.Name}}","NetIO":"{{.NetIO}}"}';

const BYTE_UNITS: Record<string, number> = {
	B: 1,
	kB: 1e3,
	KB: 1e3,
	MB: 1e6,
	GB: 1e9,
	TB: 1e12,
	KiB: 1024,
	MiB: 1024 ** 2,
	GiB: 1024 ** 3,
	TiB: 1024 ** 4,
};
const toBytes = (raw: unknown) => {
	if (typeof raw === "number") return raw;
	if (typeof raw !== "string") return 0;
	const v = Number.parseFloat(raw);
	if (Number.isNaN(v)) return 0;
	return v * (BYTE_UNITS[raw.replace(/[0-9.\s]/g, "")] ?? 1);
};

type StatPoint = { value: unknown; time: string };
type Sample = { t: number; cpu: number; mem: number; rx: number; tx: number; rd: number; wr: number };

const BUCKET_MS = 5000;
const CARRY_MS = 20_000;

// Files are written by the legacy monitoring websocket (1.3 s) and by this sampler (5 s), so
// containers of one compose service never share timestamps: bucket them and carry the last
// value forward so the cumulative network/disk counters do not dip when summed.
function mergeSeries(perContainer: Sample[][]): Sample[] {
	const lists = perContainer.filter((l) => l.length).map((l) => [...l].sort((a, b) => a.t - b.t));
	if (!lists.length) return [];
	if (lists.length === 1) return lists[0]!;
	const buckets = [...new Set(lists.flatMap((l) => l.map((p) => Math.ceil(p.t / BUCKET_MS) * BUCKET_MS)))].sort((a, b) => a - b);
	const idx = lists.map(() => 0);
	const out: Sample[] = [];
	for (const b of buckets) {
		const sum: Sample = { t: b, cpu: 0, mem: 0, rx: 0, tx: 0, rd: 0, wr: 0 };
		lists.forEach((l, i) => {
			while (idx[i]! + 1 < l.length && l[idx[i]! + 1]!.t <= b) idx[i]!++;
			const p = l[idx[i]!]!;
			if (p.t > b || b - p.t > CARRY_MS) return;
			sum.cpu += p.cpu;
			sum.mem += p.mem;
			sum.rx += p.rx;
			sum.tx += p.tx;
			sum.rd += p.rd;
			sum.wr += p.wr;
		});
		out.push(sum);
	}
	return out;
}

// recordAdvancedStats stamps each file with its own new Date(), so the four files of one sample
// differ by a few milliseconds: align them on the cpu timestamps.
const ALIGN_MS = 1000;
function nearest(list: StatPoint[], t: number, from: { i: number }) {
	while (from.i + 1 < list.length && new Date(list[from.i + 1]!.time).getTime() <= t + ALIGN_MS) from.i++;
	const p = list[from.i];
	return p && Math.abs(new Date(p.time).getTime() - t) <= ALIGN_MS ? p : undefined;
}

async function readHistory(key: string): Promise<Sample[]> {
	const [cpu, memory, network, block] = (await Promise.all([
		readStatsFile(key, "cpu"),
		readStatsFile(key, "memory"),
		readStatsFile(key, "network"),
		readStatsFile(key, "block"),
	])) as StatPoint[][];
	const mi = { i: 0 };
	const ni = { i: 0 };
	const bi = { i: 0 };
	const out: Sample[] = [];
	for (const c of cpu ?? []) {
		const t = new Date(c.time).getTime();
		if (!Number.isFinite(t)) continue;
		const m = nearest(memory ?? [], t, mi)?.value as { used?: string } | undefined;
		const n = nearest(network ?? [], t, ni)?.value as { inputMb?: number; outputMb?: number } | undefined;
		const b = nearest(block ?? [], t, bi)?.value as { readMb?: number; writeMb?: number } | undefined;
		out.push({
			t,
			cpu: (Number.parseFloat(String(c.value)) || 0) / 100,
			mem: toBytes(m?.used),
			rx: (n?.inputMb ?? 0) * 1e6,
			tx: (n?.outputMb ?? 0) * 1e6,
			rd: (b?.readMb ?? 0) * 1e6,
			wr: (b?.writeMb ?? 0) * 1e6,
		});
	}
	return out.sort((a, b) => a.t - b.t);
}

type Target = { containerId: string; key: string; running: boolean };
type ServiceTargets = {
	type: MetricType;
	id: string;
	name: string;
	serverId: string | null;
	targets: Target[];
};

type ContainerInfo = Awaited<ReturnType<Awaited<ReturnType<typeof getRemoteDocker>>["listContainers"]>>[number];

const lastSample = new Map<string, { at: number; run: Promise<void> }>();
const SAMPLE_EVERY_MS = 4000;

async function sampleNow(services: ServiceTargets[]) {
	const byServer = new Map<string | null, Target[]>();
	for (const s of services) {
		const running = s.targets.filter((t) => t.running && /^[a-f0-9]{12,64}$/.test(t.containerId));
		if (running.length) byServer.set(s.serverId, [...(byServer.get(s.serverId) ?? []), ...running]);
	}
	await Promise.all(
		[...byServer.entries()].map(async ([serverId, targets]) => {
			const cmd = `docker stats --no-stream --format '${STATS_FORMAT}' ${targets.map((t) => t.containerId).join(" ")}`;
			const { stdout } = serverId ? await execAsyncRemote(serverId, cmd) : await execAsync(cmd);
			const rows = stdout
				.trim()
				.split("\n")
				.filter(Boolean)
				.flatMap((l) => {
					try {
						return [JSON.parse(l) as { ID: string } & Parameters<typeof recordAdvancedStats>[0]];
					} catch {
						return [];
					}
				});
			const seen = new Set<string>();
			for (const t of targets) {
				// replicas of one swarm service share the legacy file key; record only the first like the stock monitor
				if (seen.has(t.key)) continue;
				const row = rows.find((r) => t.containerId.startsWith(r.ID) || r.ID.startsWith(t.containerId));
				if (!row) continue;
				seen.add(t.key);
				await recordAdvancedStats(row, t.key);
			}
		}),
	);
}

/* The Observability page needs CPU/memory/network series for every service of an environment in one call.
   Dokploy only keeps per-container stats files written while a monitoring websocket is open, so this
   samples the environment's containers (throttled, same files and format as the stock monitor) and
   returns the stored history aggregated per service. */
export const rwObservabilityProcedures = {
	envMetrics: withPermission("monitoring", "read")
		.input(z.object({ environmentId: z.string().min(1), sample: z.boolean().default(true) }))
		.query(async ({ input, ctx }) => {
			if (IS_CLOUD) {
				throw new TRPCError({ code: "UNAUTHORIZED", message: "Functionality not available in cloud version" });
			}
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
					TYPES.map(async (type) => {
						const t = TABLES[type];
						const ids = (env[t.envKey] ?? []).map((r) => String(r[t.idKey]));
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

			const servers = [...new Set(rows.map((r) => r.serverId))];
			const containersByServer = new Map(
				await Promise.all(
					servers.map(async (serverId) => {
						try {
							const docker = await getRemoteDocker(serverId);
							return [serverId, await docker.listContainers({ all: true })] as [string | null, ContainerInfo[]];
						} catch {
							return [serverId, []] as [string | null, ContainerInfo[]];
						}
					}),
				),
			);

			const services: ServiceTargets[] = rows.map((r) => {
				const label =
					r.type !== "compose"
						? ["com.docker.swarm.service.name", r.appName]
						: r.composeType === "stack"
							? ["com.docker.stack.namespace", r.appName]
							: ["com.docker.compose.project", r.appName];
				const targets = (containersByServer.get(r.serverId) ?? [])
					.filter((c) => c.Labels?.[label[0]!] === label[1])
					.map((c) => ({
						containerId: c.Id,
						key: r.type === "compose" ? (c.Names?.[0] ?? c.Id).replace(/^\//, "") : r.appName,
						running: c.State === "running",
					}));
				return { type: r.type, id: r.id, name: r.name, serverId: r.serverId, targets };
			});

			if (input.sample) {
				const prev = lastSample.get(input.environmentId);
				if (!prev || Date.now() - prev.at > SAMPLE_EVERY_MS) {
					const run = sampleNow(services).catch((e: unknown) => {
						console.error("[rw.metrics] sampling failed:", e instanceof Error ? e.message : e);
					});
					lastSample.set(input.environmentId, { at: Date.now(), run });
					await run;
				} else {
					await prev.run;
				}
			}

			return Promise.all(
				services.map(async (s) => {
					const keys = [...new Set(s.targets.map((t) => t.key))];
					const series = mergeSeries(await Promise.all(keys.map(readHistory)));
					return {
						type: s.type,
						id: s.id,
						name: s.name,
						containers: s.targets.length,
						running: s.targets.filter((t) => t.running).length,
						points: series,
					};
				}),
			);
		}),
};
