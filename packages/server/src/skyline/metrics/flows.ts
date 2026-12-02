import { readFile } from "node:fs/promises";
import type Docker from "dockerode";
import { appNameOf } from "./containers";

// Each container has its own network namespace; its TCP sockets are listed in
// /proc/<pid>/net/tcp{,6} of the host. That needs the host /proc mounted at SKYLINE_HOST_PROC.
const HOST_PROC = process.env.SKYLINE_HOST_PROC || "/host/proc";

export interface Flow {
	src: string;
	dst: string | null;
	dstAddr: string;
	dstPort: number;
	connections: number;
}

const hexToIpv4 = (h: string) =>
	[h.slice(6, 8), h.slice(4, 6), h.slice(2, 4), h.slice(0, 2)].map((b) => Number.parseInt(b, 16)).join(".");

const hexToIp = (h: string) => {
	if (h.length === 8) return hexToIpv4(h);
	// IPv4-mapped IPv6 (::ffff:a.b.c.d) as the kernel prints it.
	if (h.startsWith("0000000000000000FFFF0000")) return hexToIpv4(h.slice(24));
	const words: string[] = [];
	for (let i = 0; i < 32; i += 8) {
		const w = h.slice(i, i + 8);
		const le = w.slice(6, 8) + w.slice(4, 6) + w.slice(2, 4) + w.slice(0, 2);
		words.push(le.slice(0, 4), le.slice(4, 8));
	}
	return words.map((w) => w.replace(/^0+(?=.)/, "").toLowerCase()).join(":");
};

const ESTABLISHED = "01";

/** Outgoing connections only: those whose local port is not one the container listens on. */
const readSockets = async (pid: number) => {
	const rows: { local: number; remoteAddr: string; remotePort: number; state: string }[] = [];
	for (const f of ["tcp", "tcp6"]) {
		const text = await readFile(`${HOST_PROC}/${pid}/net/${f}`, "utf8").catch(() => "");
		for (const line of text.split("\n").slice(1)) {
			const p = line.trim().split(/\s+/);
			if (p.length < 4) continue;
			const [, la, ra, st] = p as [string, string, string, string];
			const [, lport] = la.split(":");
			const [raddr, rport] = ra.split(":");
			rows.push({ local: Number.parseInt(lport!, 16), remoteAddr: hexToIp(raddr!), remotePort: Number.parseInt(rport!, 16), state: st });
		}
	}
	const listening = new Set(rows.filter((r) => r.state === "0A").map((r) => r.local));
	return rows.filter((r) => r.state === ESTABLISHED && !listening.has(r.local));
};

/** null when the host /proc is not mounted (e.g. local development). */
export const sampleFlows = async (docker: Docker): Promise<Flow[] | null> => {
	try {
		await readFile(`${HOST_PROC}/1/net/dev`, "utf8");
	} catch {
		return null;
	}
	const list = await docker.listContainers();
	const scopeByIp = new Map<string, string>();
	const targets: { scope: string; pid: number }[] = [];
	for (const c of list) {
		const scope = appNameOf(c.Labels) ?? c.Names[0]?.replace(/^\//, "") ?? c.Id.slice(0, 12);
		for (const n of Object.values(c.NetworkSettings?.Networks ?? {})) {
			if (n.IPAddress) scopeByIp.set(n.IPAddress, scope);
		}
		const pid = (await docker.getContainer(c.Id).inspect().catch(() => null))?.State.Pid;
		if (pid) targets.push({ scope, pid });
	}
	// Swarm services are reached through their virtual IP, not a container IP.
	for (const svc of await docker.listServices().catch(() => [])) {
		const scope = svc.Spec?.Labels?.["com.docker.stack.namespace"] || svc.Spec?.Name;
		for (const v of svc.Endpoint?.VirtualIPs ?? []) {
			if (scope && v.Addr) scopeByIp.set(v.Addr.split("/")[0]!, scope);
		}
	}
	const flows = new Map<string, Flow>();
	for (const t of targets) {
		for (const s of await readSockets(t.pid)) {
			if (s.remoteAddr === "127.0.0.1" || s.remoteAddr === "::1") continue;
			const dst = scopeByIp.get(s.remoteAddr) ?? null;
			if (dst === t.scope) continue;
			const key = `${t.scope}|${dst ?? s.remoteAddr}|${s.remotePort}`;
			const f = flows.get(key);
			if (f) f.connections += 1;
			else flows.set(key, { src: t.scope, dst, dstAddr: s.remoteAddr, dstPort: s.remotePort, connections: 1 });
		}
	}
	return [...flows.values()];
};
