import { lt, sql } from "drizzle-orm";
import postgres from "postgres";
import { docker } from "../../constants";
import { db, dbUrl } from "../../db";
import { ensureSkylineSchema, type MetricRow, metric5m, metricRaw, netFlows } from "../db";
import { startLogCollector } from "../logs/store";
import { getRetentionSettings } from "../settings";
import { checkVolumeAlerts } from "../volume-alerts";
import { sampleContainers } from "./containers";
import { sampleFlows } from "./flows";
import { sampleHost } from "./host";

export const LOCAL_SERVER = "local";
export const HOST_SCOPE = "host";

const HOST_EVERY_MS = 15_000;
const CONTAINERS_EVERY_MS = 30_000;
const VOLUMES_EVERY_MS = 10 * 60_000;
const ROLLUP_EVERY_MS = 60_000;
const CLEANUP_EVERY_MS = 60 * 60_000;
const RAW_KEEP_MS = 24 * 60 * 60_000;
const LOCK_KEY = 7469102;

const round = (n: number | null | undefined, digits = 4) =>
	n === null || n === undefined || !Number.isFinite(n) ? null : Number(n.toFixed(digits));

const insertRaw = async (rows: MetricRow[]) => {
	if (rows.length) await db.insert(metricRaw).values(rows).onConflictDoNothing();
};

const collectHost = async () => {
	const h = await sampleHost();
	if (!h) return;
	await insertRaw([
		{
			serverId: LOCAL_SERVER,
			scope: HOST_SCOPE,
			ts: new Date(),
			cpu: round(h.cpu),
			cpuMax: round(h.cpu),
			iowait: round(h.iowait),
			mem: h.mem,
			memMax: h.mem,
			memLimit: h.memLimit,
			netRx: round(h.netRx, 1),
			netTx: round(h.netTx, 1),
			diskRead: round(h.diskRead, 1),
			diskWrite: round(h.diskWrite, 1),
			diskUsed: h.diskUsed,
			diskTotal: h.diskTotal,
			cores: h.ncpu,
		},
	]);
};

const collectContainers = async () => {
	const ts = new Date();
	const samples = await sampleContainers(docker);
	await insertRaw(
		samples.map((s) => ({
			serverId: LOCAL_SERVER,
			scope: `app:${s.scope}`,
			ts,
			cpu: round(s.cpu),
			cpuMax: round(s.cpu),
			mem: s.mem,
			memMax: s.mem,
			memLimit: s.memLimit,
			netRx: round(s.netRx, 1),
			netTx: round(s.netTx, 1),
			diskRead: round(s.diskRead, 1),
			diskWrite: round(s.diskWrite, 1),
			containers: s.containers,
		})),
	);
};

const collectFlows = async () => {
	const flows = await sampleFlows(docker);
	if (!flows?.length) return;
	const ts = new Date();
	await db.insert(netFlows).values(flows.map((f) => ({ serverId: LOCAL_SERVER, ts, ...f })));
};

// Docker computes volume sizes on demand (a du per volume), so this runs rarely.
const collectVolumes = async () => {
	const ts = new Date();
	// dockerode's df() drops query options; type=volume skips sizing images and build cache.
	const df = await new Promise<{
		Volumes?: { Name: string; UsageData?: { Size?: number } | null }[] | null;
	}>((resolve, reject) =>
		docker.modem.dial(
			{ path: "/system/df?", method: "GET", options: { type: "volume" }, statusCodes: { 200: true, 500: "server error" } },
			(err, data) => (err ? reject(err) : resolve(data as never)),
		),
	);
	const sized = (df.Volumes ?? []).filter((v) => (v.UsageData?.Size ?? -1) >= 0);
	await insertRaw(
		sized.map((v) => ({
			serverId: LOCAL_SERVER,
			scope: `volume:${v.Name}`,
			ts,
			diskUsed: v.UsageData!.Size!,
		})),
	);
	await checkVolumeAlerts(new Map(sized.map((v) => [v.Name, v.UsageData!.Size!])), LOCAL_SERVER, HOST_SCOPE).catch((error) =>
		console.error("[skyline-alerts] volume check failed:", error instanceof Error ? error.message : error),
	);
};

/** Recomputes the last few 5-minute buckets, so late samples are folded in. */
export const rollup = async () => {
	await db.execute(sql`
		INSERT INTO skyline.metric_5m AS m
			(server_id, scope, ts, cpu, cpu_max, cores, iowait, mem, mem_max, mem_limit,
			 net_rx, net_tx, disk_read, disk_write, disk_used, disk_total, containers)
		SELECT server_id, scope, to_timestamp(floor(extract(epoch FROM ts) / 300) * 300) AS bucket,
			avg(cpu), max(cpu_max), max(cores), avg(iowait), avg(mem)::bigint, max(mem_max), max(mem_limit),
			avg(net_rx), avg(net_tx), avg(disk_read), avg(disk_write),
			max(disk_used), max(disk_total), max(containers)
		FROM skyline.metric_raw
		WHERE ts >= to_timestamp(floor(extract(epoch FROM now() - interval '15 minutes') / 300) * 300)
		GROUP BY server_id, scope, bucket
		ON CONFLICT (server_id, scope, ts) DO UPDATE SET
			cpu = excluded.cpu, cpu_max = excluded.cpu_max, cores = excluded.cores, iowait = excluded.iowait,
			mem = excluded.mem, mem_max = excluded.mem_max, mem_limit = excluded.mem_limit,
			net_rx = excluded.net_rx, net_tx = excluded.net_tx,
			disk_read = excluded.disk_read, disk_write = excluded.disk_write,
			disk_used = excluded.disk_used, disk_total = excluded.disk_total,
			containers = excluded.containers`);
};

export const cleanupMetrics = async () => {
	const { metricsDays } = await getRetentionSettings();
	await db.delete(metricRaw).where(lt(metricRaw.ts, new Date(Date.now() - RAW_KEEP_MS)));
	await db.delete(metric5m).where(lt(metric5m.ts, new Date(Date.now() - metricsDays * 86_400_000)));
	await db.delete(netFlows).where(lt(netFlows.ts, new Date(Date.now() - metricsDays * 86_400_000)));
};

const every = (ms: number, label: string, fn: () => Promise<unknown>) => {
	let running = false;
	const tick = async () => {
		if (running) return;
		running = true;
		try {
			await fn();
		} catch (error) {
			console.error(`[skyline-metrics] ${label} failed:`, error instanceof Error ? error.message : error);
		} finally {
			running = false;
		}
	};
	void tick();
	return setInterval(tick, ms);
};

let started = false;

/**
 * Starts the background collector. Only one process per database collects: the others keep
 * retrying the advisory lock, so a restarted or second instance takes over cleanly.
 */
export const startMetricsCollector = async () => {
	if (started) return;
	started = true;
	await ensureSkylineSchema();
	const lockClient = postgres(dbUrl, { max: 1, idle_timeout: 0 });
	const tryLock = async () => {
		const [row] = await lockClient`SELECT pg_try_advisory_lock(${LOCK_KEY}) AS locked`;
		return Boolean(row?.locked);
	};
	const run = () => {
		every(HOST_EVERY_MS, "host sample", collectHost);
		every(CONTAINERS_EVERY_MS, "container sample", collectContainers);
		every(VOLUMES_EVERY_MS, "volume sample", collectVolumes);
		every(60_000, "flow sample", collectFlows);
		every(ROLLUP_EVERY_MS, "rollup", rollup);
		every(CLEANUP_EVERY_MS, "cleanup", cleanupMetrics);
		console.log("[skyline-metrics] collector running");
		startLogCollector(docker).catch((e) => console.error("[skyline-logs] failed to start:", e));
	};
	if (await tryLock()) return run();
	const retry = setInterval(async () => {
		try {
			if (await tryLock()) {
				clearInterval(retry);
				run();
			}
		} catch {}
	}, 60_000);
};
