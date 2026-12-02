import type Docker from "dockerode";

export interface ServiceSample {
	scope: string;
	cpu: number;
	mem: number;
	memLimit: number | null;
	netRx: number | null;
	netTx: number | null;
	diskRead: number | null;
	diskWrite: number | null;
	containers: number;
}

interface Cumulative {
	at: number;
	netRx: number;
	netTx: number;
	blkRead: number;
	blkWrite: number;
}

/** The Skyline service a container belongs to: its appName (stack, compose project or swarm service). */
export const appNameOf = (labels: Record<string, string> = {}) =>
	labels["com.docker.stack.namespace"] ||
	labels["com.docker.compose.project"] ||
	labels["com.docker.swarm.service.name"] ||
	null;

// biome-ignore lint/suspicious/noExplicitAny: Docker's stats payload differs between cgroup v1 and v2
const blkBytes = (stats: any, op: "read" | "write") =>
	((stats.blkio_stats?.io_service_bytes_recursive ?? []) as { op: string; value: number }[])
		.filter((e) => e.op.toLowerCase() === op)
		.reduce((s, e) => s + e.value, 0);

const prevByContainer = new Map<string, Cumulative>();

const mapLimit = async <T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>) => {
	const out: R[] = [];
	let i = 0;
	await Promise.all(
		Array.from({ length: Math.min(limit, items.length) }, async () => {
			while (i < items.length) {
				const item = items[i++]!;
				out.push(await fn(item));
			}
		}),
	);
	return out;
};

/**
 * Samples every running container once and sums the values per service.
 * CPU is in cores (1 = one full vCPU), the same unit the host sample uses.
 */
export const sampleContainers = async (docker: Docker): Promise<ServiceSample[]> => {
	const list = await docker.listContainers();
	const seen = new Set<string>();
	const rows = await mapLimit(list, 6, async (c) => {
		const scope = appNameOf(c.Labels) ?? c.Names[0]?.replace(/^\//, "") ?? c.Id.slice(0, 12);
		try {
			// biome-ignore lint/suspicious/noExplicitAny: see blkBytes
			const s: any = await docker.getContainer(c.Id).stats({ stream: false });
			seen.add(c.Id);
			const cpuDelta = s.cpu_stats.cpu_usage.total_usage - s.precpu_stats.cpu_usage.total_usage;
			const sysDelta = s.cpu_stats.system_cpu_usage - (s.precpu_stats.system_cpu_usage ?? 0);
			const online = s.cpu_stats.online_cpus || s.cpu_stats.cpu_usage.percpu_usage?.length || 1;
			const cache = s.memory_stats.stats?.inactive_file ?? s.memory_stats.stats?.total_inactive_file ?? 0;
			const nets = Object.values((s.networks ?? {}) as Record<string, { rx_bytes: number; tx_bytes: number }>);
			const now: Cumulative = {
				at: Date.now(),
				netRx: nets.reduce((a, n) => a + n.rx_bytes, 0),
				netTx: nets.reduce((a, n) => a + n.tx_bytes, 0),
				blkRead: blkBytes(s, "read"),
				blkWrite: blkBytes(s, "write"),
			};
			const p = prevByContainer.get(c.Id);
			prevByContainer.set(c.Id, now);
			const dt = p ? (now.at - p.at) / 1000 : 0;
			const rate = (a: number, b?: number) => (p && dt > 0 && b !== undefined && a >= b ? (a - b) / dt : null);
			return {
				scope,
				cpu: sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * online : 0,
				mem: Math.max(0, (s.memory_stats.usage ?? 0) - cache),
				memLimit: s.memory_stats.limit ?? null,
				netRx: rate(now.netRx, p?.netRx),
				netTx: rate(now.netTx, p?.netTx),
				diskRead: rate(now.blkRead, p?.blkRead),
				diskWrite: rate(now.blkWrite, p?.blkWrite),
			};
		} catch {
			return null;
		}
	});
	for (const id of prevByContainer.keys()) if (!seen.has(id)) prevByContainer.delete(id);

	const byScope = new Map<string, ServiceSample>();
	const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));
	for (const r of rows) {
		if (!r) continue;
		const cur = byScope.get(r.scope);
		if (!cur) {
			byScope.set(r.scope, { ...r, containers: 1 });
			continue;
		}
		cur.cpu += r.cpu;
		cur.mem += r.mem;
		cur.memLimit = add(cur.memLimit, r.memLimit);
		cur.netRx = add(cur.netRx, r.netRx);
		cur.netTx = add(cur.netTx, r.netTx);
		cur.diskRead = add(cur.diskRead, r.diskRead);
		cur.diskWrite = add(cur.diskWrite, r.diskWrite);
		cur.containers += 1;
	}
	return [...byScope.values()];
};
