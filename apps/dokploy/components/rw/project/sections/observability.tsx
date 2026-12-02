import {
	ArrowDownLeft,
	ArrowUpRight,
	Calendar,
	ChevronDown,
	Clock,
	Cpu,
	EllipsisVertical,
	FileText,
	HardDrive,
	MemoryStick,
	Pause,
	Pencil,
	Play,
	Plus,
	Search,
	SquarePlus,
	Trash2,
	X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { cx, type RouterOutputs, SPRING } from "../../lib";
import { Dialog, Layer, Menu } from "../../ui";
import { useProject } from "../context";
import { fmtTs, type StoredSource, useStickyScroll, useStoredLogs } from "../log-viewer";
import { historyNote, NO_DATA, type Pt, QUICK_RANGES, toPts, useHistoryRange } from "../metric-history";

export type MetricKey = "cpu" | "memory" | "egress" | "ingress" | "disk";
type EnvMetrics = RouterOutputs["rw"]["envMetrics"];
type MetricPoint = EnvMetrics[number]["points"][number];

export const COLORS = ["#51a2ff", "#EAC153", "#E07A9B", "#72C09C", "#A78BFA", "#E5590F", "#D4D4D8"];

export function fmtBytes(b: number) {
	if (!(b > 0)) return "0 B";
	const u = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	let v = b;
	while (v >= 1000 && i < 4) {
		v /= 1000;
		i++;
	}
	return `${Math.round(v * 10) / 10} ${u[i]}`;
}

export const METRICS: Record<MetricKey, { title: string; Icon: typeof Cpu; fmt: (v: number, step?: number) => string; floor: number }> = {
	cpu: { title: "CPU Usage", Icon: Cpu, fmt: (v, s) => `${v.toFixed(s === undefined || s < 0.01 ? 3 : s < 0.1 ? 2 : 1)} vCPU`, floor: 0.01 },
	memory: { title: "Memory Usage", Icon: MemoryStick, fmt: (v) => fmtBytes(v), floor: 1e7 },
	egress: { title: "Network Egress", Icon: ArrowUpRight, fmt: (v) => fmtBytes(v), floor: 1e3 },
	ingress: { title: "Network Ingress", Icon: ArrowDownLeft, fmt: (v) => fmtBytes(v), floor: 1e3 },
	disk: { title: "Disk I/O", Icon: HardDrive, fmt: (v) => fmtBytes(v), floor: 1e4 },
};

/* Counters (network, block I/O) are cumulative since container start: a bucket gets the bytes moved
   between consecutive samples, and a restart (counter going down) or a long gap contributes nothing. */
const MAX_GAP_MS = 60_000;
export function bucketize(points: MetricPoint[], metric: MetricKey, t0: number, t1: number, n: number): (number | null)[] {
	const step = (t1 - t0) / n;
	const sum = new Array<number>(n).fill(0);
	const cnt = new Array<number>(n).fill(0);
	const at = (t: number) => Math.min(n - 1, Math.floor((t - t0) / step));
	for (let i = 0; i < points.length; i++) {
		const p = points[i]!;
		if (p.t < t0 || p.t > t1) continue;
		const b = at(p.t);
		if (metric === "cpu" || metric === "memory") {
			sum[b]! += metric === "cpu" ? p.cpu : p.mem;
			cnt[b]!++;
			continue;
		}
		const prev = points[i - 1];
		cnt[b]!++;
		if (!prev || p.t - prev.t > MAX_GAP_MS) continue;
		const d =
			metric === "egress" ? p.tx - prev.tx : metric === "ingress" ? p.rx - prev.rx : p.rd + p.wr - (prev.rd + prev.wr);
		if (d > 0) sum[b]! += d;
	}
	return sum.map((s, i) => (cnt[i] ? (metric === "cpu" || metric === "memory" ? s / cnt[i]! : s) : null));
}

/** Per-bucket averages of the stored history; network and disk are per-second rates, not byte totals. */
function bucketHistory(points: Pt[], metric: MetricKey, t0: number, t1: number, n: number): (number | null)[] {
	const span = (t1 - t0) / n;
	const sum = new Array<number>(n).fill(0);
	const cnt = new Array<number>(n).fill(0);
	for (const p of points) {
		if (p.t < t0 || p.t > t1) continue;
		const v =
			metric === "cpu"
				? p.cpu
				: metric === "memory"
					? p.mem
					: metric === "egress"
						? p.netTx
						: metric === "ingress"
							? p.netRx
							: p.diskRead === null && p.diskWrite === null
								? null
								: (p.diskRead ?? 0) + (p.diskWrite ?? 0);
		if (v === null) continue;
		const b = Math.min(n - 1, Math.floor((p.t - t0) / span));
		sum[b]! += v;
		cnt[b]!++;
	}
	return sum.map((v, i) => (cnt[i] ? v / cnt[i]! : null));
}
const RATE = new Set<MetricKey>(["egress", "ingress", "disk"]);
const rateFmt = (v: number) => `${fmtBytes(v)}/s`;

function useDebounced<T>(value: T, ms: number) {
	const [v, setV] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setV(value), ms);
		return () => clearTimeout(t);
	}, [value, ms]);
	return v;
}

export function useEnvMetrics(environmentId: string | undefined, live = true) {
	return api.rw.envMetrics.useQuery(
		{ environmentId: environmentId ?? "", sample: live },
		{ enabled: !!environmentId, refetchInterval: live ? 5000 : false, refetchOnWindowFocus: false, retry: false },
	);
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const NICE = [1, 2, 5, 10];
function niceStep(x: number) {
	const e = 10 ** Math.floor(Math.log10(x));
	for (const m of NICE) if (m * e >= x) return m * e;
	return 10 * e;
}

export type ChartSeries = { key: string; name: string; color: string; values: (number | null)[] };

export function StepChart({
	metric,
	series,
	t0,
	t1,
	height,
	empty,
	fmt = METRICS[metric].fmt,
}: {
	metric: MetricKey;
	series: ChartSeries[];
	t0: number;
	t1: number;
	height?: number;
	empty?: ReactNode;
	fmt?: (v: number, step?: number) => string;
}) {
	const box = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState({ w: 0, h: 0 });
	const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
	useLayoutEffect(() => {
		const el = box.current;
		if (!el) return;
		const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
		measure();
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	}, []);

	const { w: W, h: H } = size;
	const PT = 17;
	const PB = H - 28;
	const PH = Math.max(10, PB - PT);
	const rangeMin = (t1 - t0) / 60000;
	const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
	const hasData = all.length > 0;
	const maxV = Math.max(...all, METRICS[metric].floor);
	const avail = Math.max(1, PH / 48);
	const step = niceStep((maxV * 1.08) / avail);
	const yMax = step * avail;
	const yText: string[] = [];
	for (let k = 0; k * step <= yMax + 1e-9; k++) yText.push(fmt(k * step, step));
	// The plot starts right of the widest y label, so labels like "0.00 vCPU" never sit on the lines.
	const PL = Math.max(46, Math.ceil(Math.max(0, ...yText.map((t) => t.length)) * 6.8) + 14);
	const PW = Math.max(10, W - PL);
	const y = (v: number) => PB - (v / yMax) * PH;
	const x = (t: number) => PL + ((t - t0) / (t1 - t0)) * PW;
	const n = series[0]?.values.length ?? 0;

	const grid: ReactNode[] = [];
	const labels: ReactNode[] = [];
	const xl: ReactNode[] = [];
	if (W && H) {
		for (let k = 0; (k * step) / 2 <= yMax + 1e-9; k++) {
			const yy = y((k * step) / 2);
			grid.push(<line key={`g${k}`} x1={PL} x2={W} y1={yy} y2={yy} stroke={`rgba(255,255,255,${k === 0 ? 0.1 : 0.025})`} />);
		}
		for (let k = 0; k * step <= yMax + 1e-9; k++) {
			const yy = y(k * step);
			if (yy - PT < 14) break;
			labels.push(
				<text key={`y${k}`} className="rwo-ax" x={PL - 8} y={yy} textAnchor="end" dominantBaseline="middle">
					{yText[k]}
				</text>,
			);
		}
		const ticks = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880, 10080];
		const every = ticks.find((m) => (m / rangeMin) * PW >= 56) ?? 10080;
		const first = Math.ceil(t0 / (every * 60000)) * every * 60000;
		for (let t = first; t <= t1; t += every * 60000) {
			const xx = x(t);
			if (xx < PL + 8) continue;
			const d = new Date(t);
			const label = rangeMin >= 2880 ? d.toLocaleDateString("en-US", { month: "short", day: "numeric" }) : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
			if (xx + label.length * 3.4 > W - 2) continue;
			xl.push(
				<text key={`x${t}`} className="rwo-ax" x={xx} y={H - 12} textAnchor="middle" dominantBaseline="middle">
					{label}
				</text>,
			);
		}
	}
	const path = (vals: (number | null)[]) => {
		const dx = PW / Math.max(1, vals.length - 1);
		let d = "";
		let open = false;
		vals.forEach((v, i) => {
			if (v === null) {
				open = false;
				return;
			}
			const px = (PL + i * dx).toFixed(1);
			const py = y(v).toFixed(1);
			d += open ? `H${px}V${py}` : `M${px},${py}`;
			open = true;
		});
		return d;
	};

	const onMove = (e: React.MouseEvent<SVGRectElement>) => {
		if (!n) return;
		const r = e.currentTarget.getBoundingClientRect();
		const i = Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
		setHover({ i, x: e.clientX, y: e.clientY });
	};
	const hx = hover && n > 1 ? PL + (hover.i / (n - 1)) * PW : 0;
	const ht = hover && n > 1 ? t0 + (hover.i / (n - 1)) * (t1 - t0) : 0;

	return (
		<div ref={box} className="rwo-chart" style={height ? { height, flex: "none" } : undefined}>
			{W > 0 && H > 0 && (
				<svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
					{grid}
					<line x1={PL} x2={W} y1={PT} y2={PT} stroke="rgba(255,255,255,.025)" />
					{labels}
					{xl}
					{series.map((s) => (
						<path key={s.key} d={path(s.values)} fill="none" stroke={s.color} strokeWidth={1.5} strokeLinejoin="round" />
					))}
					{hover && <line x1={hx} x2={hx} y1={PT} y2={PB} stroke="rgba(255,255,255,.25)" />}
					<rect x={PL} y={PT} width={PW} height={PH} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
				</svg>
			)}
			{!hasData && W > 0 && <div className="rwo-nodata">{empty ?? "No data in this time range"}</div>}
			{hover && hasData && (
				<Layer>
					<ChartTip x={hover.x} y={hover.y}>
						<div className="tt">
							{new Date(ht).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}
						</div>
						{series.map((s) => (
							<div key={s.key} className="tr">
								<i style={{ background: s.color }} />
								{s.name}
								<b>{s.values[hover.i] === null || s.values[hover.i] === undefined ? "—" : fmt(s.values[hover.i]!, metric === "cpu" ? undefined : 0)}</b>
							</div>
						))}
					</ChartTip>
				</Layer>
			)}
		</div>
	);
}

function ChartTip({ x, y, children }: { x: number; y: number; children: ReactNode }) {
	const ref = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState({ left: x + 16, top: y + 12 });
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const left = x + 16 + el.offsetWidth > innerWidth ? x - 16 - el.offsetWidth : x + 16;
		const top = Math.min(innerHeight - el.offsetHeight - 8, y + 12);
		setPos({ left, top });
	}, [x, y]);
	return (
		<div ref={ref} className="rwo-tip" style={pos}>
			{children}
		</div>
	);
}

type BlockKind = MetricKey | "logs";
type Widget = { id: string; metric: BlockKind; svc: string; name: string; desc: string; w: number; h: number; filter?: string };
const LOGS = { title: "Logs", Icon: FileText };
const blockInfo = (k: BlockKind) => (k === "logs" ? LOGS : METRICS[k]);
const DEFAULT_WIDGETS: Widget[] = [
	{ id: "w1", metric: "egress", svc: "", name: "Network Egress", desc: "", w: 1, h: 1 },
	{ id: "w2", metric: "cpu", svc: "", name: "CPU Usage", desc: "", w: 2, h: 2 },
	{ id: "w3", metric: "memory", svc: "", name: "Memory Usage", desc: "", w: 1, h: 1 },
];

// Layout lives in this browser until Dokploy has a place to store per-project dashboards.
const layoutKey = (projectId: string) => `rw-observability-layout:${projectId}`;
function useLayout(projectId: string) {
	const [widgets, setState] = useState<Widget[]>(DEFAULT_WIDGETS);
	useEffect(() => {
		if (!projectId) return;
		try {
			const raw = localStorage.getItem(layoutKey(projectId));
			setState(raw ? (JSON.parse(raw) as Widget[]) : DEFAULT_WIDGETS);
		} catch {
			setState(DEFAULT_WIDGETS);
		}
	}, [projectId]);
	const setWidgets = useCallback(
		(fn: (prev: Widget[]) => Widget[]) =>
			setState((prev) => {
				const next = fn(prev);
				try {
					localStorage.setItem(layoutKey(projectId), JSON.stringify(next));
				} catch {
					/* per-browser layout only */
				}
				return next;
			}),
		[projectId],
	);
	return [widgets, setWidgets] as const;
}

export function ObservabilitySection() {
	const { projectId, environmentId, services } = useProject();
	const [widgets, setWidgets] = useLayout(projectId);
	const r = useHistoryRange(60);
	const [hidden, setHidden] = useState<Record<string, string[]>>({});
	const [dialog, setDialog] = useState<{ open: boolean; editing: Widget | null }>({ open: false, editing: null });
	const svcList = useMemo(() => services.slice(0, 60).map((s) => ({ type: s.type, id: s.id })), [services]);
	const metrics = api.rw.serviceMetrics.useQuery(
		{ services: svcList.length ? svcList : [{ type: "application", id: "none" }], from: new Date(r.start), to: new Date(r.end), maxPoints: 240 },
		{ enabled: !!environmentId && svcList.length > 0, placeholderData: (prev) => prev, refetchOnWindowFocus: false, retry: false },
	);

	const t0 = r.start;
	const t1 = r.end;
	const step = metrics.data?.step ?? 60;
	const bucketSec = step < 300 ? Math.max(60, 2 * step) : step;
	const buckets = Math.max(12, Math.min(120, Math.round((t1 - t0) / 1000 / bucketSec)));

	const colorOf = useMemo(() => {
		const m = new Map(services.map((s, i) => [`${s.type}:${s.id}`, COLORS[i % COLORS.length]!]));
		return (k: string) => m.get(k) ?? COLORS[0]!;
	}, [services]);
	const history = useMemo(() => {
		const m = new Map<string, Pt[]>();
		for (const [id, pts] of Object.entries(metrics.data?.series ?? {})) m.set(id, toPts(pts));
		return m;
	}, [metrics.data]);
	const rows = useMemo(() => services.filter((s) => history.has(s.id)), [services, history]);
	const firstT = Math.min(...[...history.values()].map((p) => p.find((x) => x.t >= t0)?.t ?? Number.POSITIVE_INFINITY));
	const anyData = Number.isFinite(firstT);

	const seriesFor = (w: Pick<Widget, "id" | "metric" | "svc">): { list: ChartSeries[]; legend: { key: string; name: string; color: string }[] } => {
		if (w.metric === "logs") return { list: [], legend: [] };
		const metric = w.metric;
		const mine = rows.filter((s) => !w.svc || `${s.type}:${s.id}` === w.svc);
		const off = new Set(hidden[w.id] ?? []);
		const legend = mine.map((s) => ({ key: `${s.type}:${s.id}`, name: s.name, color: colorOf(`${s.type}:${s.id}`) }));
		const list = mine
			.filter((s) => !off.has(`${s.type}:${s.id}`))
			.map((s) => ({
				key: `${s.type}:${s.id}`,
				name: s.name,
				color: colorOf(`${s.type}:${s.id}`),
				values: bucketHistory(history.get(s.id) ?? [], metric, t0, t1, buckets),
			}));
		return { list, legend };
	};
	const logSources = (svc: string): StoredSource[] =>
		services
			.filter((s) => !svc || `${s.type}:${s.id}` === svc)
			.slice(0, 30)
			.map((s) => ({ type: s.type, id: s.id, svc: s.name }));

	const toggleLegend = (wid: string, key: string) =>
		setHidden((h) => {
			const cur = new Set(h[wid] ?? []);
			cur.has(key) ? cur.delete(key) : cur.add(key);
			return { ...h, [wid]: [...cur] };
		});

	const errorMsg = metrics.error?.message;
	const note = !errorMsg && metrics.data ? (anyData ? historyNote(firstT, t0, t1, metrics.data.step) : "No metrics recorded for this environment in this range") : null;

	return (
		<div id="page" className="rwo-page">
			<div className="rwo-bar">
				<button type="button" className="btn" onClick={() => setDialog({ open: true, editing: null })}>
					<SquarePlus className="lucide" />
					Add block
				</button>
				{errorMsg && <span className="muted" style={{ fontSize: 13 }}>{errorMsg}</span>}
				{note && <span className="muted" style={{ fontSize: 13 }}>{note}</span>}
				<span className="grow" />
				<Menu label="Time range" triggerClassName="btn" align="right" width={346} className="rwo-range" trigger={<><Clock className="lucide" /><span>{r.win.label}</span></>}>
					{(close) => (
						<>
							<div className="rp-label">Quick range</div>
							<div className="rp-grid">
								{QUICK_RANGES.map(([l, m]) => (
									<button key={m} type="button" className={cx(r.win.quick === m && "on")} onClick={() => { r.pick(m); close(); }}>
										{l}
									</button>
								))}
							</div>
							<label htmlFor="rwo-from">From</label>
							<div className="rp-in">
								<input id="rwo-from" aria-label="Start time" placeholder="2 hours ago, yesterday 3pm, Dec 25 2023" value={r.fromText} onChange={(e) => r.setFromText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && r.applyCustom() && close()} />
								<Calendar className="lucide" />
							</div>
							<label htmlFor="rwo-until">Until</label>
							<div className="rp-in">
								<input id="rwo-until" aria-label="End time" placeholder="1h ago, 2023-12-25, now" value={r.untilText} onChange={(e) => r.setUntilText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && r.applyCustom() && close()} />
								<Calendar className="lucide" />
							</div>
						</>
					)}
				</Menu>
				<button
					type="button"
					className={cx("btn rwo-live", !r.following && "paused")}
					disabled={!r.canFollow}
					aria-label={!r.canFollow ? "Auto-refresh runs for ranges up to 24 hours that end now" : r.paused ? "Resume auto-refresh" : "Pause auto-refresh"}
					title={!r.canFollow ? "Auto-refresh runs for ranges up to 24 hours that end now" : r.paused ? "Resume auto-refresh" : "Pause auto-refresh (every 30 s)"}
					onClick={() => {
						r.togglePause();
						toast(r.paused ? "Auto-refresh resumed" : "Auto-refresh paused");
					}}
				>
					{r.following ? <Pause className="lucide" /> : <Play className="lucide" />}
				</button>
			</div>
			<div className="rwo-grid">
				<AnimatePresence initial={false}>
					{widgets.map((w) => {
						const { list, legend } = seriesFor(w);
						const off = new Set(hidden[w.id] ?? []);
						return (
							<motion.section
								key={w.id}
								layout
								className="rwo-w"
								style={{ gridColumn: `span ${w.w}`, gridRow: `span ${w.h}` }}
								initial={{ opacity: 0, scale: 0.98 }}
								animate={{ opacity: 1, scale: 1 }}
								exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
								transition={SPRING.stack}
							>
								<header>
									<h3>{w.name || blockInfo(w.metric).title}</h3>
									{w.desc && <span className="rwo-desc">{w.desc}</span>}
									<Menu label="Options" triggerClassName="icon-btn rwo-opt" align="right" width={104} className="rwo-wopt" trigger={<EllipsisVertical className="lucide" />}>
										<button type="button" className="mi" onClick={() => setDialog({ open: true, editing: w })}>
											<Pencil className="lucide" />
											Edit
										</button>
										<button
											type="button"
											className="mi danger"
											onClick={() => {
												setWidgets((ws) => ws.filter((x) => x.id !== w.id));
												toast(`Deleted "${w.name}"`);
											}}
										>
											<Trash2 className="lucide" />
											Delete
										</button>
									</Menu>
								</header>
								{w.metric === "logs" ? (
									<LogsBlock
										sources={logSources(w.svc)}
										t0={t0}
										t1={t1}
										filter={w.filter ?? ""}
										onFilter={(v) => setWidgets((ws) => ws.map((x) => (x.id === w.id ? { ...x, filter: v } : x)))}
										multi={!w.svc}
									/>
								) : (
									<>
										<StepChart metric={w.metric} series={list} t0={t0} t1={t1} fmt={RATE.has(w.metric) ? rateFmt : undefined} empty={metrics.isLoading ? "Loading metrics…" : NO_DATA} />
										<div className="rwo-legend">
											{legend.map((s) => (
												<button key={s.key} type="button" className={cx(off.has(s.key) && "off")} title={s.name} onClick={() => toggleLegend(w.id, s.key)}>
													<i style={{ background: s.color }} />
													{s.name}
												</button>
											))}
										</div>
									</>
								)}
							</motion.section>
						);
					})}
				</AnimatePresence>
				{!widgets.length && (
					<div className="empty rwo-empty">
						<div>
							<div style={{ marginBottom: 12 }}>No blocks yet</div>
							<button type="button" className="btn" onClick={() => setDialog({ open: true, editing: null })}>
								<SquarePlus className="lucide" />
								Add block
							</button>
						</div>
					</div>
				)}
			</div>
			<BlockDialog
				open={dialog.open}
				editing={dialog.editing}
				onClose={() => setDialog({ open: false, editing: null })}
				services={services.map((s) => ({ key: `${s.type}:${s.id}`, name: s.name, color: colorOf(`${s.type}:${s.id}`) }))}
				preview={(d) => {
					const { list, legend } = seriesFor({ id: "preview", metric: d.metric, svc: d.svc });
					return { list, legend, t0, t1, logs: logSources(d.svc) };
				}}
				onSave={(d) => {
					if (dialog.editing) {
						const id = dialog.editing.id;
						setWidgets((ws) => ws.map((x) => (x.id === id ? { ...x, ...d } : x)));
						toast("Item updated");
					} else {
						setWidgets((ws) => [...ws, { id: `w${Date.now()}`, ...d, w: d.metric === "logs" ? 2 : 1, h: 1 }]);
						toast("Item added");
					}
					setDialog({ open: false, editing: null });
				}}
			/>
		</div>
	);
}

function LogsBlock({
	sources,
	t0,
	t1,
	filter,
	onFilter,
	multi,
}: {
	sources: StoredSource[];
	t0: number;
	t1: number;
	filter: string;
	onFilter: (v: string) => void;
	multi: boolean;
}) {
	const contains = useDebounced(filter.trim(), 300);
	const key = sources.map((s) => s.id).join(",");
	const stable = useMemo(() => sources, [key]);
	const logs = useStoredLogs(stable, { from: t0, to: t1, contains: contains || undefined, limit: 300, enabled: stable.length > 0 });
	const scroll = useStickyScroll(`${logs.lines.length}:${logs.lines.at(-1)?.key}`);
	const long = t1 - t0 > 864e5;
	return (
		<div className="rwo-logs">
			<label className="rwo-logq">
				<Search className="lucide" />
				<input aria-label="Filter log lines" placeholder="Filter log lines" value={filter} onChange={(e) => onFilter(e.target.value)} />
			</label>
			<div className="rwo-loglist" ref={scroll.ref} onScroll={scroll.sync}>
				{logs.error ? (
					<div className="rwo-logmsg">{logs.error}</div>
				) : !sources.length ? (
					<div className="rwo-logmsg">No services in this environment</div>
				) : logs.loading && !logs.lines.length ? (
					<div className="rwo-logmsg">Loading logs…</div>
				) : !logs.lines.length ? (
					<div className="rwo-logmsg">{contains ? "No stored log lines match this filter" : "No stored log lines in this range"}</div>
				) : (
					logs.lines.map((l) => (
						<div key={l.key} className={cx("rwo-logl", l.level)} title={l.msg}>
							<span className="t">{long ? fmtTs(l.t).slice(5, 16) : fmtTs(l.t).slice(11)}</span>
							{multi && <span className="s">{l.svc}</span>}
							<span className="m">{l.msg}</span>
						</div>
					))
				)}
			</div>
			<div className="rwo-logfoot">
				{logs.lines.length >= 300 ? "Newest 300 lines" : `${logs.lines.length} ${logs.lines.length === 1 ? "line" : "lines"}`} from Skyline&apos;s log store
			</div>
		</div>
	);
}

type Draft = { metric: BlockKind; svc: string; name: string; desc: string; filter?: string };

function BlockDialog({
	open,
	editing,
	onClose,
	services,
	preview,
	onSave,
}: {
	open: boolean;
	editing: Widget | null;
	onClose: () => void;
	services: { key: string; name: string; color: string }[];
	preview: (d: Draft) => { list: ChartSeries[]; legend: { key: string; name: string; color: string }[]; t0: number; t1: number; logs: StoredSource[] };
	onSave: (d: Draft) => void;
}) {
	const [d, setD] = useState<Draft>({ metric: "cpu", svc: "", name: "CPU Usage", desc: "" });
	const [showDesc, setShowDesc] = useState(false);
	useEffect(() => {
		if (!open) return;
		const init: Draft = editing
			? { metric: editing.metric, svc: editing.svc, name: editing.name, desc: editing.desc, filter: editing.filter }
			: { metric: "cpu", svc: "", name: "CPU Usage", desc: "" };
		setD(init);
		setShowDesc(!!init.desc);
	}, [open, editing]);
	const pv = preview(d);
	const M = blockInfo(d.metric);
	const svcName = services.find((s) => s.key === d.svc)?.name;
	const pickKind = (k: BlockKind) => setD((x) => ({ ...x, metric: k, name: !x.name || x.name === blockInfo(x.metric).title ? blockInfo(k).title : x.name }));
	return (
		<Dialog open={open} onClose={onClose} label={editing ? "Edit Item" : "New Item"}>
			<div className="rwo-ab">
				<button type="button" className="icon-btn rwo-ab-close" onClick={onClose} aria-label="Close">
					<X className="lucide" />
				</button>
				<h2>{editing ? "Edit Item" : "New Item"}</h2>
				<div className="rwo-ab-sel">
					<Menu
						label="Metric"
						triggerClassName="rwo-ab-metric"
						width={318}
						className="rwo-ab-menu"
						trigger={<><M.Icon className="lucide" /><span>{M.title}</span><ChevronDown className="lucide chev" /></>}
					>
						{(Object.keys(METRICS) as MetricKey[]).map((k) => {
							const I = METRICS[k].Icon;
							return (
								<button key={k} type="button" className={cx("mi", d.metric === k && "sel")} onClick={() => pickKind(k)}>
									<I className="lucide" />
									{METRICS[k].title}
								</button>
							);
						})}
						<div className="msep" />
						<button type="button" className={cx("mi", d.metric === "logs" && "sel")} onClick={() => pickKind("logs")}>
							<FileText className="lucide" />
							Logs
						</button>
					</Menu>
					<Menu
						label="Service"
						triggerClassName="rwo-ab-svc"
						width={300}
						align="right"
						className="rwo-ab-menu"
						trigger={<><span>{svcName ?? "(All services)"}</span><ChevronDown className="lucide chev" /></>}
					>
						<button type="button" className={cx("mi", !d.svc && "sel")} onClick={() => setD((x) => ({ ...x, svc: "" }))}>
							(All services)
						</button>
						<div className="msep" />
						{services.map((s) => (
							<button key={s.key} type="button" className={cx("mi", d.svc === s.key && "sel")} onClick={() => setD((x) => ({ ...x, svc: s.key }))}>
								<i style={{ width: 8, height: 8, borderRadius: 99, background: s.color, display: "inline-block" }} />
								{s.name}
							</button>
						))}
					</Menu>
				</div>
				<section className="rwo-w rwo-ab-preview">
					<header>
						<h3>{d.name || M.title}</h3>
						{d.desc && <span className="rwo-desc">{d.desc}</span>}
					</header>
					{d.metric === "logs" ? (
						<LogsBlock sources={pv.logs} t0={pv.t0} t1={pv.t1} filter={d.filter ?? ""} onFilter={(v) => setD((x) => ({ ...x, filter: v }))} multi={!d.svc} />
					) : (
						<>
							<StepChart metric={d.metric} series={pv.list} t0={pv.t0} t1={pv.t1} height={276} fmt={RATE.has(d.metric) ? rateFmt : undefined} empty={NO_DATA} />
							<div className="rwo-legend">
								{pv.legend.map((s) => (
									<button key={s.key} type="button" title={s.name}>
										<i style={{ background: s.color }} />
										{s.name}
									</button>
								))}
							</div>
						</>
					)}
				</section>
				<div className="rwo-ab-name">
					<input aria-label="Name" placeholder="Name" value={d.name} onChange={(e) => setD((x) => ({ ...x, name: e.target.value }))} />
					{!showDesc && (
						<button type="button" onClick={() => setShowDesc(true)}>
							<Plus className="lucide" />
							Add Description
						</button>
					)}
				</div>
				{showDesc && (
					<textarea
						className="input rwo-ab-desc"
						rows={2}
						placeholder="Description"
						value={d.desc}
						autoFocus
						onChange={(e) => setD((x) => ({ ...x, desc: e.target.value }))}
					/>
				)}
				<button
					type="button"
					className="btn primary block rwo-ab-save"
					onClick={() => onSave({ ...d, name: d.name.trim() || M.title, desc: d.desc.trim(), ...(d.metric === "logs" ? { filter: d.filter?.trim() ?? "" } : {}) })}
				>
					Save Item
				</button>
			</div>
		</Dialog>
	);
}
