import { TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { cx, type RouterOutputs } from "@/components/rw/lib";
import {
	BarLegend,
	type BarSide,
	Card,
	type Frame,
	fmtBytes,
	fmtCores,
	fmtRate,
	fmtWhen,
	gapFor,
	historyNote,
	LayoutToggle,
	Legend,
	LineChart,
	LiveButton,
	levels,
	PairBars,
	type Pt,
	RangeMenu,
	toPts,
	useHistoryRange,
	useWidth,
} from "@/components/rw/project/metric-history";
import { useMe } from "@/components/rw/shell";
import { api } from "@/utils/api";
import { useAct, WsHead } from "./common";
import { Machines } from "./machines";

const LATEST_MS = 5 * 60_000;
const STALE_MS = 2 * 60_000;
const NET: [BarSide, BarSide] = [
	{ label: "Egress", color: "#5E8EED", pick: (p) => p.netTx },
	{ label: "Ingress", color: "#C9A33A", pick: (p) => p.netRx },
];
const DISK: [BarSide, BarSide] = [
	{ label: "Write", color: "#E07A9B", pick: (p) => p.diskWrite },
	{ label: "Read", color: "#5AA6A7", pick: (p) => p.diskRead },
];
const NO_NET =
	"Host network is not measured: Skyline cannot read the host's /proc/net/dev";

const maxOf = (pts: Pt[], picks: ((p: Pt) => number | null)[]) => {
	let m = 0;
	for (const p of pts) for (const pick of picks) m = Math.max(m, pick(p) ?? 0);
	return m;
};
const pct = (a: number | null | undefined, b: number | null | undefined) =>
	a === null || a === undefined || !b
		? null
		: Math.min(100, Math.max(0, (a / b) * 100));

function Tile({
	label,
	value,
	sub,
	bar,
}: {
	label: string;
	value: ReactNode;
	sub?: ReactNode;
	bar?: number | null;
}) {
	return (
		<div className="rwsv-tile">
			<div className="l">{label}</div>
			<div className="v">{value}</div>
			{bar !== undefined && (
				<div
					className={cx(
						"rwsv-bar",
						bar !== null && bar >= 90
							? "hot"
							: bar !== null && bar >= 75
								? "warn"
								: null,
					)}
				>
					<i style={{ width: `${bar ?? 0}%` }} />
				</div>
			)}
			{sub && <div className="s">{sub}</div>}
		</div>
	);
}

export function ServerPage() {
	const me = useMe();
	const admin = me.role === "owner" || me.role === "admin";
	return (
		<main className="rwws-wsp rwws-root rwsv-page">
			<WsHead title="Server" />
			{me.role && !admin ? (
				<section className="rwws-sec nb">
					<p className="rwws-desc">
						Only workspace owners and admins can see the server&apos;s metrics
						and retention settings.
					</p>
				</section>
			) : me.role ? (
				<>
					<Machines />
					<ServerHealth />
					<Locations />
					<Retention />
				</>
			) : null}
		</main>
	);
}

function ServerHealth() {
	const r = useHistoryRange(60);
	const [tick, setTick] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setTick(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);
	const latest = api.rw.hostMetrics.useQuery(
		{ from: new Date(tick - LATEST_MS), to: new Date(tick + 1000) },
		{
			placeholderData: (prev) => prev,
			refetchOnWindowFocus: false,
			retry: false,
		},
	);
	const hist = api.rw.hostMetrics.useQuery(
		{ from: new Date(r.start), to: new Date(r.end) },
		{
			placeholderData: (prev) => prev,
			refetchOnWindowFocus: false,
			retry: false,
		},
	);
	const now = useMemo(() => toPts(latest.data?.points).at(-1), [latest.data]);
	const pts = useMemo(() => toPts(hist.data?.points), [hist.data]);
	const hw = now ?? pts.at(-1);
	const stale = !now || tick - now.t > STALE_MS;

	const [layout, setLayout] = useState<"grid" | "list">("grid");
	const [on, setOn] = useState<Record<string, boolean>>({
		cpu: true,
		cpuMax: true,
		iowait: true,
		cores: false,
		mem: true,
		memMax: true,
		memLimit: true,
		diskUsed: true,
		diskTotal: true,
	});
	const toggle = (k: string) => setOn((o) => ({ ...o, [k]: !o[k] }));
	const { ref: grid, width: gw } = useWidth<HTMLDivElement>();
	const W = Math.max(
		200,
		Math.floor((layout === "list" ? gw : (gw - 24) / 2) - 34),
	);
	const f: Frame = { W, start: r.start, end: r.end };
	const step = hist.data?.step;
	const gap = gapFor(step, 45);

	const cpuLines = [
		...(on.cores
			? [
					{
						key: "cores",
						label: "vCPUs",
						color: "#9f9fa4",
						pick: (p: Pt) => p.cores,
						dash: true,
						faint: true,
					},
				]
			: []),
		...(on.cpuMax
			? [
					{
						key: "cpuMax",
						label: "Max",
						color: "#9DB8F2",
						pick: (p: Pt) => p.cpuMax,
						area: true,
						faint: true,
					},
				]
			: []),
		...(on.cpu
			? [{ key: "cpu", label: "CPU", color: "#5E8EED", pick: (p: Pt) => p.cpu }]
			: []),
		...(on.iowait
			? [
					{
						key: "iowait",
						label: "I/O wait",
						color: "#E5590F",
						pick: (p: Pt) => p.iowait,
					},
				]
			: []),
	];
	const cpuLv = levels(
		maxOf(
			pts,
			cpuLines.map((l) => l.pick),
		),
		5,
		0.01,
	);
	const memLines = [
		...(on.memLimit
			? [
					{
						key: "memLimit",
						label: "Total",
						color: "#9f9fa4",
						pick: (p: Pt) => p.memLimit,
						dash: true,
						faint: true,
					},
				]
			: []),
		...(on.memMax
			? [
					{
						key: "memMax",
						label: "Max",
						color: "#8DB8FF",
						pick: (p: Pt) => p.memMax,
						area: true,
						faint: true,
					},
				]
			: []),
		...(on.mem
			? [
					{
						key: "mem",
						label: "Used",
						color: "#2b7fff",
						pick: (p: Pt) => p.mem,
					},
				]
			: []),
	];
	const memLv = levels(
		maxOf(
			pts,
			memLines.map((l) => l.pick),
		),
		5,
		1e6,
	);
	const diskLines = [
		...(on.diskTotal
			? [
					{
						key: "diskTotal",
						label: "Size",
						color: "#9f9fa4",
						pick: (p: Pt) => p.diskTotal,
						dash: true,
						faint: true,
					},
				]
			: []),
		...(on.diskUsed
			? [
					{
						key: "diskUsed",
						label: "Used",
						color: "#72C09C",
						pick: (p: Pt) => p.diskUsed,
						area: true,
					},
				]
			: []),
	];
	const diskLv = levels(
		maxOf(
			pts,
			diskLines.map((l) => l.pick),
		),
		5,
		1e6,
	);
	const netMeasured = pts.some((p) => p.netRx !== null || p.netTx !== null);
	const inRange = pts.filter((p) => p.t >= r.start && p.t <= r.end);
	const nothing =
		!latest.isLoading &&
		!hist.isLoading &&
		!now &&
		!pts.length &&
		!latest.error &&
		!hist.error;
	const error = latest.error?.message ?? hist.error?.message;
	const status = hist.isLoading
		? "Loading metrics…"
		: inRange.length
			? historyNote(inRange[0]?.t, r.start, r.end, step)
			: null;

	return (
		<>
			<section className="rwws-sec">
				<h2 className="rwws-h2 sm">Hardware and health</h2>
				{error && <p className="rwws-err">{error}</p>}
				{nothing ? (
					<div className="rwsv-note">
						<TriangleAlert className="lucide" />
						<span>
							No host samples have been recorded. The collector reads the
							machine&apos;s <span className="mono">/proc</span>, which only
							exists when Skyline runs on Linux, so there is no host data in
							local development on macOS.
						</span>
					</div>
				) : (
					<>
						{!latest.isLoading && stale && (
							<div className="rwsv-note">
								<TriangleAlert className="lucide" />
								<span>
									No sample in the last {LATEST_MS / 60_000} minutes
									{pts.length
										? `; the last one in this range is from ${fmtWhen(pts[pts.length - 1]!.t)}`
										: ""}
									. The values below are not current.
								</span>
							</div>
						)}
						<div className="rwsv-tiles">
							<Tile
								label="vCPUs"
								value={hw?.cores ?? "—"}
								sub="CPU cores visible to the machine"
							/>
							<Tile
								label="RAM"
								value={hw?.memLimit ? fmtBytes(hw.memLimit) : "—"}
								sub="Total memory"
							/>
							<Tile
								label="Disk"
								value={
									hw?.diskTotal ? (
										<>
											{fmtBytes(hw.diskUsed ?? 0)}{" "}
											<small>/ {fmtBytes(hw.diskTotal)}</small>
										</>
									) : (
										"—"
									)
								}
								bar={hw?.diskTotal ? pct(hw.diskUsed, hw.diskTotal) : undefined}
								sub={
									hw?.diskTotal
										? `${pct(hw.diskUsed, hw.diskTotal)?.toFixed(0)}% used`
										: "Not measured"
								}
							/>
							<Tile
								label="CPU"
								value={now && now.cpu !== null ? fmtCores(now.cpu, 0.05) : "—"}
								bar={now ? pct(now.cpu, now.cores) : undefined}
								sub={
									now?.cores
										? `${pct(now.cpu, now.cores)?.toFixed(0)}% of ${now.cores} vCPUs busy`
										: undefined
								}
							/>
							<Tile
								label="I/O wait"
								value={
									now && now.iowait !== null ? fmtCores(now.iowait, 0.05) : "—"
								}
								sub="Idle time spent waiting for the disk, not CPU work"
							/>
							<Tile
								label="Memory"
								value={
									now && now.mem !== null ? (
										<>
											{fmtBytes(now.mem)}{" "}
											{now.memLimit ? (
												<small>/ {fmtBytes(now.memLimit)}</small>
											) : null}
										</>
									) : (
										"—"
									)
								}
								bar={now ? pct(now.mem, now.memLimit) : undefined}
								sub={
									now?.memLimit
										? `${pct(now.mem, now.memLimit)?.toFixed(0)}% of RAM in use`
										: undefined
								}
							/>
							<Tile
								label="Network"
								value={
									now && (now.netRx !== null || now.netTx !== null)
										? `↓ ${fmtRate(now.netRx ?? 0)}  ↑ ${fmtRate(now.netTx ?? 0)}`
										: "—"
								}
								sub={
									now && now.netRx === null && now.netTx === null
										? "Not measured (host /proc not mounted)"
										: "Received · sent"
								}
							/>
							<Tile
								label="Disk I/O"
								value={
									now && (now.diskRead !== null || now.diskWrite !== null)
										? `R ${fmtRate(now.diskRead ?? 0)}  W ${fmtRate(now.diskWrite ?? 0)}`
										: "—"
								}
								sub="Read · written"
							/>
							<Tile
								label="Last sample"
								value={now ? fmtWhen(now.t) : "—"}
								sub={
									now
										? `About ${Math.max(0, Math.round((tick - now.t) / 1000))} s ago`
										: undefined
								}
							/>
						</div>
					</>
				)}
			</section>
			<section className="rwws-sec">
				<h2 className="rwws-h2 sm">History</h2>
				<div className="rwm">
					<div className="rwm-bar">
						<div className="rwm-left">
							{status && <span className="rwm-status">{status}</span>}
						</div>
						<LayoutToggle layout={layout} setLayout={setLayout} />
						<RangeMenu r={r} />
						<LiveButton r={r} />
					</div>
					<div
						ref={grid}
						className={cx("rwm-grid", layout === "list" && "list")}
					>
						{gw > 0 && (
							<>
								<Card
									title="CPU"
									legend={
										<Legend
											items={[
												{ key: "cpu", label: "CPU", color: "#5E8EED" },
												{
													key: "cpuMax",
													label: "Max",
													color: "#9DB8F2",
													title: "Highest sample in each interval",
												},
												{
													key: "iowait",
													label: "I/O wait",
													color: "#E5590F",
													title: "Time waiting for the disk, not CPU work",
												},
												{ key: "cores", label: "vCPUs", color: "#9f9fa4" },
											]}
											on={on}
											toggle={toggle}
										/>
									}
								>
									<LineChart
										f={f}
										pts={pts}
										gap={gap}
										lv={cpuLv}
										fmt={(v) => fmtCores(v, cpuLv[1])}
										tip={(v) => fmtCores(v)}
										lines={cpuLines}
									/>
								</Card>
								<Card
									title="Memory"
									legend={
										<Legend
											items={[
												{ key: "mem", label: "Used", color: "#2b7fff" },
												{
													key: "memMax",
													label: "Max",
													color: "#8DB8FF",
													title: "Highest sample in each interval",
												},
												{ key: "memLimit", label: "Total", color: "#9f9fa4" },
											]}
											on={on}
											toggle={toggle}
										/>
									}
								>
									<LineChart
										f={f}
										pts={pts}
										gap={gap}
										lv={memLv}
										fmt={fmtBytes}
										tip={fmtBytes}
										step
										lines={memLines}
									/>
								</Card>
								<Card title="Network Traffic" foot={<BarLegend pair={NET} />}>
									<PairBars
										f={f}
										pts={pts}
										pair={NET}
										empty={pts.length && !netMeasured ? NO_NET : undefined}
									/>
								</Card>
								<Card title="Disk I/O" foot={<BarLegend pair={DISK} />}>
									<PairBars f={f} pts={pts} pair={DISK} />
								</Card>
								<Card
									title="Disk Usage"
									legend={
										<Legend
											items={[
												{ key: "diskUsed", label: "Used", color: "#72C09C" },
												{ key: "diskTotal", label: "Size", color: "#9f9fa4" },
											]}
											on={on}
											toggle={toggle}
										/>
									}
								>
									<LineChart
										f={f}
										pts={pts}
										gap={gap}
										lv={diskLv}
										fmt={fmtBytes}
										tip={fmtBytes}
										step
										lines={diskLines}
									/>
								</Card>
							</>
						)}
					</div>
				</div>
			</section>
		</>
	);
}

type ServerRegion = RouterOutputs["rw"]["regions"][number];
const flag = (cc?: string) =>
	cc && /^[A-Z]{2}$/.test(cc)
		? String.fromCodePoint(
				...[...cc].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65),
			)
		: "";

function Locations() {
	const regions = api.rw.regions.useQuery(undefined, { retry: false });
	return (
		<section className="rwws-sec">
			<h2 className="rwws-h2 sm">Location</h2>
			{regions.error ? (
				<p className="rwws-err">{regions.error.message}</p>
			) : (
				<div className="rwsv-locs">
					{regions.isLoading && (
						<div className="skeleton" style={{ height: 64 }} />
					)}
					{regions.data?.map((s) => (
						<LocationRow key={s.serverId} s={s} />
					))}
				</div>
			)}
		</section>
	);
}

function LocationRow({ s }: { s: ServerRegion }) {
	const utils = api.useUtils();
	const set = api.rw.setRegion.useMutation();
	const act = useAct();
	const [name, setName] = useState(s.region?.name ?? "");
	const [country, setCountry] = useState(s.region?.country ?? "");
	useEffect(() => {
		setName(s.region?.name ?? "");
		setCountry(s.region?.country ?? "");
	}, [s.region?.name, s.region?.country]);
	const cc = country.trim().toUpperCase();
	const ccOk = !cc || /^[A-Z]{2}$/.test(cc);
	const dirty =
		name.trim() !== (s.region?.name ?? "") || cc !== (s.region?.country ?? "");
	const canSave = dirty && ccOk && (!!name.trim() || (!cc && !!s.region));
	const save = () =>
		act(
			async () => {
				await set.mutateAsync({
					serverId: s.serverId,
					region: name.trim()
						? { name: name.trim(), ...(cc ? { country: cc } : {}) }
						: null,
				});
				await utils.rw.regions.invalidate();
			},
			name.trim()
				? `Location of ${s.name} saved`
				: `Location of ${s.name} cleared`,
		);
	return (
		<form
			className="rwsv-loc"
			onSubmit={(e) => {
				e.preventDefault();
				if (canSave) void save();
			}}
		>
			<div className="who">
				<b>{s.name}</b>
				{s.serverId !== "local" && s.ipAddress && <span>{s.ipAddress}</span>}
			</div>
			<div className="f">
				<label className="rwws-label" htmlFor={`loc-${s.serverId}`}>
					Location
				</label>
				<input
					className="input"
					id={`loc-${s.serverId}`}
					placeholder="e.g. Sweden Central"
					maxLength={80}
					value={name}
					onChange={(e) => setName(e.target.value)}
					autoComplete="off"
				/>
			</div>
			<div className="f cc">
				<label className="rwws-label" htmlFor={`cc-${s.serverId}`}>
					Country
				</label>
				<div className="row" style={{ gap: 8 }}>
					<input
						className="input mono"
						id={`cc-${s.serverId}`}
						placeholder="SE"
						maxLength={2}
						value={country}
						onChange={(e) => setCountry(e.target.value.toUpperCase())}
						autoComplete="off"
						aria-invalid={!ccOk}
					/>
					<span className="flag" aria-hidden="true">
						{flag(cc)}
					</span>
				</div>
			</div>
			<button
				type="submit"
				className="btn primary"
				disabled={!canSave || set.isPending}
			>
				Save
			</button>
			{!ccOk && (
				<p className="rwws-err">
					Use a two-letter country code (ISO 3166-1), e.g. SE.
				</p>
			)}
			{!name.trim() && !!cc && (
				<p className="rwws-err">
					Enter a location name to go with the country.
				</p>
			)}
		</form>
	);
}

function Retention() {
	const utils = api.useUtils();
	const ret = api.rw.retention.useQuery(undefined, { retry: false });
	const save = api.rw.setRetention.useMutation();
	const act = useAct();
	const [metrics, setMetrics] = useState("");
	const [logs, setLogs] = useState("");
	useEffect(() => {
		if (!ret.data) return;
		setMetrics(String(ret.data.metricsDays));
		setLogs(String(ret.data.logsDays));
	}, [ret.data]);
	const max = ret.data?.max ?? 30;
	const valid = (v: string) =>
		/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= max;
	const dirty =
		!!ret.data &&
		(Number(metrics) !== ret.data.metricsDays ||
			Number(logs) !== ret.data.logsDays);
	const ok = valid(metrics) && valid(logs);
	const submit = () =>
		act(async () => {
			await save.mutateAsync({
				metricsDays: Number(metrics),
				logsDays: Number(logs),
			});
			await utils.rw.retention.invalidate();
		}, "Retention updated");

	return (
		<section className="rwws-sec nb">
			<h2 className="rwws-h2 sm">Data retention</h2>
			{ret.error ? (
				<p className="rwws-err">{ret.error.message}</p>
			) : (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						if (dirty && ok) void submit();
					}}
				>
					<div className="rwws-gen-grid">
						<div>
							<label className="rwws-label" htmlFor="ret-metrics">
								Metrics (days)
							</label>
							<input
								className="input"
								id="ret-metrics"
								type="number"
								min={1}
								max={max}
								value={metrics}
								disabled={!ret.data}
								onChange={(e) => setMetrics(e.target.value)}
							/>
						</div>
						<div>
							<label className="rwws-label" htmlFor="ret-logs">
								Logs (days)
							</label>
							<input
								className="input"
								id="ret-logs"
								type="number"
								min={1}
								max={max}
								value={logs}
								disabled={!ret.data}
								onChange={(e) => setLogs(e.target.value)}
							/>
							<p className="rwsv-help">
								Stored: {ret.data ? fmtBytes(ret.data.logBytes) : "…"}
							</p>
						</div>
					</div>
					{(!valid(metrics) || !valid(logs)) && ret.data && (
						<p className="rwws-err">
							Enter a whole number of days from 1 to {max}.
						</p>
					)}
					<button
						type="submit"
						className="btn primary rwws-md"
						style={{ marginTop: 24 }}
						disabled={!dirty || !ok || save.isPending}
					>
						Save retention
					</button>
				</form>
			)}
		</section>
	);
}
