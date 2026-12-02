import { readdir, readFile, statfs } from "node:fs/promises";

// /proc/stat, /proc/meminfo and /proc/diskstats are not namespaced, so inside the Skyline
// container they describe the whole VM. /proc/net/dev is namespaced: the host's interfaces are
// only visible through a host /proc mounted at SKYLINE_HOST_PROC (e.g. -v /proc:/host/proc:ro).

const HOST_PROC = process.env.SKYLINE_HOST_PROC || "/host/proc";
// Any bind mount that lives on the VM's root filesystem tells us the VM's disk usage.
const HOST_FS = process.env.SKYLINE_HOST_FS_PATH || "/etc/dokploy";

interface Counters {
	at: number;
	cpuBusy: number;
	cpuIowait: number;
	cpuTotal: number;
	diskRead: number;
	diskWrite: number;
	netRx: number | null;
	netTx: number | null;
}

export interface HostSample {
	ncpu: number;
	cpu: number;
	iowait: number;
	mem: number;
	memLimit: number;
	diskRead: number | null;
	diskWrite: number | null;
	diskUsed: number | null;
	diskTotal: number | null;
	netRx: number | null;
	netTx: number | null;
}

const readCpu = async () => {
	const lines = (await readFile("/proc/stat", "utf8")).split("\n");
	const v = lines[0]!.trim().split(/\s+/).slice(1).map(Number);
	const [user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0] = v;
	// guest time is already counted inside user/nice; iowait is idle time spent waiting on disk.
	const busy = user + nice + system + irq + softirq + steal;
	const ncpu = lines.filter((l) => /^cpu\d+\s/.test(l)).length || 1;
	return { busy, iowait, total: busy + idle + iowait, ncpu };
};

const readMem = async () => {
	const kb = (name: string, text: string) =>
		Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(text)?.[1] ?? 0) * 1024;
	const text = await readFile("/proc/meminfo", "utf8");
	const total = kb("MemTotal", text);
	return { total, used: total - kb("MemAvailable", text) };
};

let wholeDisks: Set<string> | undefined;
const readDisk = async () => {
	wholeDisks ??= new Set(
		(await readdir("/sys/block").catch(() => [] as string[])).filter(
			(d) => !/^(loop|ram|zram|sr|fd|nbd)/.test(d),
		),
	);
	let read = 0;
	let write = 0;
	for (const line of (await readFile("/proc/diskstats", "utf8")).split("\n")) {
		const f = line.trim().split(/\s+/);
		if (f.length < 10 || !wholeDisks.has(f[2]!)) continue;
		read += Number(f[5]) * 512;
		write += Number(f[9]) * 512;
	}
	return { read, write };
};

const VIRTUAL_IF = /^(lo|docker|veth|br-|vx|cali|flannel|cni|virbr|tunl|kube|ip6tnl|sit|gre|dummy|ingress)/;
const readHostNet = async () => {
	try {
		const text = await readFile(`${HOST_PROC}/1/net/dev`, "utf8");
		let rx = 0;
		let tx = 0;
		for (const line of text.split("\n").slice(2)) {
			const [name, rest] = line.split(":");
			if (!rest || VIRTUAL_IF.test(name!.trim())) continue;
			const f = rest.trim().split(/\s+/).map(Number);
			rx += f[0] ?? 0;
			tx += f[8] ?? 0;
		}
		return { rx, tx };
	} catch {
		return null;
	}
};

const readFs = async () => {
	try {
		const s = await statfs(HOST_FS);
		return { total: s.blocks * s.bsize, used: (s.blocks - s.bfree) * s.bsize };
	} catch {
		return null;
	}
};

let prev: Counters | undefined;

/** Returns null where /proc is not available (e.g. local development on macOS). */
export const sampleHost = async (): Promise<HostSample | null> => {
	let cpu: Awaited<ReturnType<typeof readCpu>>;
	try {
		cpu = await readCpu();
	} catch {
		return null;
	}
	const [mem, disk, net, fs] = await Promise.all([
		readMem(),
		readDisk().catch(() => ({ read: 0, write: 0 })),
		readHostNet(),
		readFs(),
	]);
	const now: Counters = {
		at: Date.now(),
		cpuBusy: cpu.busy,
		cpuIowait: cpu.iowait,
		cpuTotal: cpu.total,
		diskRead: disk.read,
		diskWrite: disk.write,
		netRx: net?.rx ?? null,
		netTx: net?.tx ?? null,
	};
	const p = prev;
	prev = now;
	if (!p || now.cpuTotal <= p.cpuTotal) return null;

	const dt = (now.at - p.at) / 1000;
	const totalDelta = now.cpuTotal - p.cpuTotal;
	const rate = (a: number | null, b: number | null) =>
		a === null || b === null || a < b ? null : (a - b) / dt;
	return {
		ncpu: cpu.ncpu,
		cpu: ((now.cpuBusy - p.cpuBusy) / totalDelta) * cpu.ncpu,
		iowait: ((now.cpuIowait - p.cpuIowait) / totalDelta) * cpu.ncpu,
		mem: mem.used,
		memLimit: mem.total,
		diskRead: rate(now.diskRead, p.diskRead),
		diskWrite: rate(now.diskWrite, p.diskWrite),
		diskUsed: fs?.used ?? null,
		diskTotal: fs?.total ?? null,
		netRx: rate(now.netRx, p.netRx),
		netTx: rate(now.netTx, p.netTx),
	};
};
