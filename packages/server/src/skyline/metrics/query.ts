import { sql } from "drizzle-orm";
import { db } from "../../db";
import { ensureSkylineSchema } from "../db";
import { LOCAL_SERVER } from "./collector";

export interface MetricPoint {
	t: string;
	cpu: number | null;
	cpuMax: number | null;
	cores: number | null;
	iowait: number | null;
	mem: number | null;
	memMax: number | null;
	memLimit: number | null;
	netRx: number | null;
	netTx: number | null;
	diskRead: number | null;
	diskWrite: number | null;
	diskUsed: number | null;
	diskTotal: number | null;
}

const RAW_WINDOW_MS = 6 * 60 * 60_000;
const RAW_KEEP_MS = 24 * 60 * 60_000;

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * Time series for one or more scopes ("host", "app:<appName>"), bucketed so a range returns at
 * most ~maxPoints points. Short recent ranges read raw samples, longer ones the 5-minute rollups.
 */
export const getMetricSeries = async (input: {
	scopes: string[];
	from: Date;
	to: Date;
	serverId?: string;
	maxPoints?: number;
}) => {
	await ensureSkylineSchema();
	if (!input.scopes.length) return { step: 0, raw: true, series: {} as Record<string, MetricPoint[]> };
	const from = input.from.getTime();
	const to = input.to.getTime();
	const raw = to - from <= RAW_WINDOW_MS && from >= Date.now() - RAW_KEEP_MS;
	const minStep = raw ? 15 : 300;
	const wanted = (to - from) / 1000 / (input.maxPoints ?? 720);
	const step = Math.max(minStep, Math.ceil(wanted / minStep) * minStep);
	const table = sql.raw(raw ? "skyline.metric_raw" : "skyline.metric_5m");
	const stepSql = sql.raw(String(step));

	const rows = (await db.execute(sql`
		SELECT scope,
			to_timestamp(floor(extract(epoch FROM ts) / ${stepSql}) * ${stepSql}) AS t,
			avg(cpu) AS cpu, max(cpu_max) AS cpu_max, max(cores) AS cores, avg(iowait) AS iowait,
			avg(mem) AS mem, max(mem_max) AS mem_max, max(mem_limit) AS mem_limit,
			avg(net_rx) AS net_rx, avg(net_tx) AS net_tx,
			avg(disk_read) AS disk_read, avg(disk_write) AS disk_write,
			max(disk_used) AS disk_used, max(disk_total) AS disk_total
		FROM ${table}
		WHERE server_id = ${input.serverId ?? LOCAL_SERVER}
			AND scope IN (${sql.join(
				input.scopes.map((s) => sql`${s}`),
				sql`, `,
			)})
			AND ts >= ${input.from.toISOString()}::timestamptz AND ts < ${input.to.toISOString()}::timestamptz
		GROUP BY scope, t
		ORDER BY t`)) as unknown as Record<string, unknown>[];

	const series: Record<string, MetricPoint[]> = Object.fromEntries(input.scopes.map((s) => [s, []]));
	for (const r of rows) {
		series[String(r.scope)]?.push({
			t: new Date(r.t as string).toISOString(),
			cpu: num(r.cpu),
			cpuMax: num(r.cpu_max),
			cores: num(r.cores),
			iowait: num(r.iowait),
			mem: num(r.mem),
			memMax: num(r.mem_max),
			memLimit: num(r.mem_limit),
			netRx: num(r.net_rx),
			netTx: num(r.net_tx),
			diskRead: num(r.disk_read),
			diskWrite: num(r.disk_write),
			diskUsed: num(r.disk_used),
			diskTotal: num(r.disk_total),
		});
	}
	return { step, raw, series };
};

/** Connections from or to the given scopes in a time range, aggregated per peer. */
export const getFlows = async (input: { scopes: string[]; from: Date; to: Date; serverId?: string }) => {
	await ensureSkylineSchema();
	if (!input.scopes.length) return [];
	const list = sql.join(
		input.scopes.map((s) => sql`${s}`),
		sql`, `,
	);
	const rows = (await db.execute(sql`
		SELECT src, dst, dst_addr, dst_port, max(connections) AS peak, count(*) AS samples,
			min(ts) AS first_seen, max(ts) AS last_seen
		FROM skyline.net_flows
		WHERE server_id = ${input.serverId ?? LOCAL_SERVER}
			AND (src IN (${list}) OR dst IN (${list}))
			AND ts >= ${input.from.toISOString()}::timestamptz AND ts < ${input.to.toISOString()}::timestamptz
		GROUP BY src, dst, dst_addr, dst_port
		ORDER BY max(ts) DESC
		LIMIT 500`)) as unknown as Record<string, unknown>[];
	return rows.map((r) => ({
		src: String(r.src),
		dst: (r.dst as string | null) ?? null,
		dstAddr: String(r.dst_addr),
		dstPort: Number(r.dst_port),
		peak: Number(r.peak),
		samples: Number(r.samples),
		firstSeen: new Date(r.first_seen as string).toISOString(),
		lastSeen: new Date(r.last_seen as string).toISOString(),
	}));
};
