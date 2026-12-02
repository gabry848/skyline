import { useEffect, useState } from "react";
import { api } from "@/utils/api";
import { cx } from "../../../lib";
import { ICO, type SecDef, type SettingsCtx, useSettings } from "./kit";

const GiB = 1024 ** 3;
const NANO = 1e9;

export function scaleSection(x: SettingsCtx): SecDef {
	const isCompose = x.s.type === "compose";
	return {
		id: "scale",
		title: "Scale",
		icon: ICO.scale,
		sets: [
			{
				id: "region",
				title: "Region",
				desc: "The server this service runs on and its location.",
				k: "region location server vm",
				body: <Region />,
			},
			{
				id: "replicas",
				title: "Replicas",
				desc: "Run multiple replicas for horizontal scaling.",
				k: "replicas horizontal scaling",
				body: <Replicas />,
			},
			{
				id: "limits",
				title: "Replica Limits",
				desc: "Allocate a maximum vCPU and Memory for each replica.",
				k: "cpu memory limits resources vcpu gb",
				body: <Limits kind="limit" disabled={isCompose} />,
			},
			...(isCompose ? [] : [{
				id: "reservations",
				title: "Replica Reservations",
				desc: "Guarantee a minimum vCPU and Memory for each replica.",
				k: "cpu memory reservation reserve resources vcpu gb",
				body: <Limits kind="reservation" disabled={false} />,
			}]),
		],
	};
}

/* Host capacity from the swarm node (docker node inspect), used as the slider maximum. */
const flag = (cc?: string) =>
	cc ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";

function Region() {
	const x = useSettings();
	const regions = api.rw.regions.useQuery(undefined, { staleTime: 60_000 });
	const serverId = (x.d.serverId as string | null | undefined) ?? "local";
	const r = regions.data?.find((g) => g.serverId === serverId);
	return (
		<div className="rws-box">
			<span className="main">
				<span className="l1">
					{r?.region ? `${flag(r.region.country)} ${r.region.name}`.trim() : "No location set"}
				</span>
				<span className="l2">
					Runs on {r?.name ?? "this VM"}
					{r?.ipAddress ? ` (${r.ipAddress})` : ""} · set server locations in{" "}
					<a href="/workspace/server">Workspace › Server</a>
				</span>
			</span>
		</div>
	);
}

function useNodeResources(serverId?: string | null) {
	const nodes = api.swarm.getNodes.useQuery({ serverId: serverId ?? undefined }, { staleTime: 300_000 });
	const list = (nodes.data as { ID: string; Self?: boolean; ManagerStatus?: string }[] | undefined) ?? [];
	const node = list.find((n) => n.Self) ?? list.find((n) => n.ManagerStatus === "Leader") ?? list[0];
	const info = api.swarm.getNodeInfo.useQuery({ nodeId: node?.ID ?? "", serverId: serverId ?? undefined }, { enabled: !!node, staleTime: 300_000 });
	const res = (info.data as { Description?: { Resources?: { NanoCPUs?: number; MemoryBytes?: number } } } | undefined)?.Description?.Resources;
	return {
		cpus: res?.NanoCPUs ? res.NanoCPUs / NANO : null,
		memGB: res?.MemoryBytes ? Math.floor((res.MemoryBytes / GiB) * 4) / 4 : null,
	};
}

function Replicas() {
	const x = useSettings();
	const { s, d } = x;
	const isCompose = s.type === "compose";
	const hasVol = s.volumes.length > 0 || x.isDb;
	const lock = isCompose || hasVol;
	const real = (d.replicas as number | undefined) ?? 1;
	const replicas = x.draft<number>("Replicas", real);
	const [v, setV] = useState(String(replicas));
	useEffect(() => setV(String(replicas)), [replicas]);
	const commit = () => {
		const n = Math.max(1, Math.min(20, Number.parseInt(v, 10) || 1));
		setV(String(n));
		if (n === real) return x.unstage("Replicas");
		x.stageSet({ name: "Replicas", from: String(real), to: String(n), value: n, apply: () => x.update({ replicas: n }) });
	};
	const banner = hasVol ? (
		"Replicas are not available for attached volumes."
	) : isCompose ? (
		<>Replicas are defined in docker-compose.yml for compose services.</>
	) : (
		<>Replicas run on this server&apos;s Docker Swarm.</>
	);
	return (
		<>
			<div className="rws-row" style={{ flexWrap: "nowrap" }}>
				<label className={cx("rws-replicas", lock && "disabled", x.staged("Replicas") && "staged")}>
					<input
						type="number"
						min={1}
						max={20}
						value={lock ? 1 : v}
						disabled={lock}
						aria-label="Replicas"
						onChange={(e) => setV(e.target.value)}
						onBlur={commit}
						onKeyDown={(e) => e.key === "Enter" && commit()}
					/>
					<span>Replica{Number(v) > 1 && !lock ? "s" : ""}</span>
				</label>
			</div>
			<div className="rws-banner pur" style={{ marginTop: 4, marginBottom: 12 }}>
				<span>{banner}</span>
			</div>
		</>
	);
}

function Limits({ kind, disabled }: { kind: "limit" | "reservation"; disabled: boolean }) {
	const x = useSettings();
	const node = useNodeResources(x.d.serverId as string | null);
	const cpuMax = node.cpus ?? 2;
	const memMax = node.memGB ?? 8;
	return (
		<>
			{disabled && (
				<div className="rws-banner pur">
					<span>Resources for compose services are set per service in docker-compose.yml.</span>
				</div>
			)}
			<div className="rws-limits">
				<LimitRow kind={kind} res="cpu" label="CPU" unit="vCPU" max={cpuMax} step={0.25} disabled={disabled} />
				<LimitRow kind={kind} res="memory" label="Memory" unit="GB" max={memMax} step={0.25} disabled={disabled} />
			</div>
		</>
	);
}

const fmt = (n: number) => (n % 1 ? n.toFixed(2).replace(/0$/, "") : String(n));

function LimitRow({ kind, res, label, unit, max, step, disabled }: { kind: "limit" | "reservation"; res: "cpu" | "memory"; label: string; unit: string; max: number; step: number; disabled: boolean }) {
	const x = useSettings();
	const field = `${res}${kind === "limit" ? "Limit" : "Reservation"}`;
	const name = `${label} ${kind === "limit" ? "Limit" : "Reservation"}`;
	const toUnits = (raw: string | null | undefined) => {
		const n = raw ? Number(raw) : 0;
		if (!n) return null;
		return res === "cpu" ? n / NANO : n / GiB;
	};
	const real = toUnits(x.d[field] as string | null);
	const staged = x.staged(name);
	const cur = x.draft<number | null>(name, real);
	const min = kind === "limit" ? step : 0;
	const shown = cur ?? (kind === "limit" ? max : 0);
	const [v, setV] = useState(Math.min(shown, max));
	useEffect(() => setV(Math.min(shown, max)), [shown, max]);
	const commit = () => {
		const unlimited = kind === "limit" ? v >= max : v <= 0;
		const next = unlimited ? null : v;
		if (next === real || (next !== null && real !== null && Math.abs(next - real) < 1e-6)) return x.unstage(name);
		const raw = next === null ? null : String(Math.round(res === "cpu" ? next * NANO : next * GiB));
		x.stageSet({
			name,
			from: real === null ? (kind === "limit" ? "no limit" : "none") : `${fmt(real)} ${unit}`,
			to: next === null ? (kind === "limit" ? "no limit" : "none") : `${fmt(next)} ${unit}`,
			value: next,
			apply: () => x.update({ [field]: raw }),
		});
	};
	const pct = ((v - min) / (max - min || 1)) * 100;
	const valueLabel = kind === "reservation" && v <= 0 ? "None" : `${fmt(v)} ${unit}`;
	return (
		<div className={cx("rws-lim", disabled && "off")}>
			<div className="top">
				<span>
					{label}: <b className={cx(staged && "staged")}>{valueLabel}</b>
					{kind === "limit" && cur === null && !disabled && <span className="rws-clear" style={{ cursor: "default" }}>no limit</span>}
				</span>
				<span>Server limit: {fmt(max)} {unit}</span>
			</div>
			<input
				type="range"
				className="rws-range"
				min={min}
				max={max}
				step={step}
				value={v}
				disabled={disabled}
				aria-label={`${label} ${kind}`}
				style={{ ["--pct" as string]: `${pct}%` }}
				onChange={(e) => setV(Number(e.target.value))}
				onPointerUp={commit}
				onKeyUp={commit}
			/>
		</div>
	);
}
