import { Calendar, Clock, LayoutGrid, Pause, Play } from "lucide-react";
import {
	type MouseEvent,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { cx, type RouterOutputs } from "../lib";
import { Menu } from "../ui";

export type RawPoint =
	RouterOutputs["rw"]["serviceMetrics"]["series"][string][number];
export type Pt = Omit<RawPoint, "t"> & { t: number };

export const toPts = (raw: RawPoint[] | undefined): Pt[] =>
	(raw ?? []).map((p) => ({ ...p, t: Date.parse(p.t) }));

export const QUICK_RANGES: [string, number][] = [
	["1 hour", 60],
	["6 hours", 360],
	["24 hours", 1440],
	["7 days", 10080],
	["30 days", 43200],
];
export const REFRESH_MS = 30_000;
const FOLLOW_MAX_MIN = 1440;

/* Containers are sampled every 30 s (the host every 15 s), so on raw ranges two missed samples
   make a gap; on rollups a missing 5-minute bucket already is one. */
export const gapFor = (stepSec: number | undefined, minSec = 75) =>
	Math.max(minSec, (stepSec ?? 15) * 2.5) * 1000;

export function niceStep(v: number) {
	const e = 10 ** Math.floor(Math.log10(v));
	for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= v) return m * e;
	return 10 * e;
}
export function levels(max: number, n: number, minStep: number) {
	const step = Math.max(minStep, max > 0 ? niceStep(max / n) : minStep);
	return Array.from({ length: n + 1 }, (_, i) => +(i * step).toPrecision(12));
}
export const fmtBytes = (b: number) =>
	b === 0
		? "0 B"
		: b < 1000
			? `${Math.round(b)} B`
			: b < 1e6
				? `${+(b / 1e3).toFixed(1)} KB`
				: b < 1e9
					? `${+(b / 1e6).toFixed(1)} MB`
					: `${+(b / 1e9).toFixed(2)} GB`;
export const fmtRate = (b: number) => `${fmtBytes(b)}/s`;
export const fmtCores = (v: number, step?: number) =>
	`${v.toFixed(step === undefined || step < 0.01 ? 3 : step < 0.1 ? 2 : 1)} vCPU`;
export const fmtWhen = (t: number, seconds = false) =>
	new Date(t).toLocaleString("en-US", {
		month: "short",
		day: "numeric",
		hour: "2-digit",
		minute: "2-digit",
		...(seconds ? { second: "2-digit" } : {}),
		hour12: false,
	});
export const fmtStep = (sec: number) =>
	sec < 60
		? `${sec} s`
		: sec < 3600
			? `${Math.round(sec / 60)} min`
			: `${+(sec / 3600).toFixed(1)} h`;

/** Toolbar hint: how far back the data in the range goes and how coarse it is. */
export function historyNote(
	firstT: number | undefined,
	start: number,
	end: number,
	stepSec: number | undefined,
) {
	const parts: string[] = [];
	if (
		firstT !== undefined &&
		firstT - start > Math.max(gapFor(stepSec), (end - start) * 0.03)
	)
		parts.push(`Recorded since ${fmtWhen(firstT)}`);
	if (stepSec)
		parts.push(
			stepSec >= 300
				? `${fmtStep(stepSec)} averages`
				: `${fmtStep(stepSec)} resolution`,
		);
	return parts.join(" · ");
}

export function parseWhen(input: string, now: number): number | null {
	const s = input.trim().toLowerCase();
	if (!s || s === "now") return now;
	if (s === "yesterday") return now - 864e5;
	const rel = s.match(
		/^(\d+(?:\.\d+)?)\s*(s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|weeks?)\s*(ago)?$/,
	);
	if (rel) {
		const u = rel[2]![0];
		const mult =
			u === "s"
				? 1e3
				: u === "m"
					? 6e4
					: u === "h"
						? 36e5
						: u === "d"
							? 864e5
							: 6048e5;
		return now - Number(rel[1]) * mult;
	}
	const day = s.match(
		/^(today|yesterday)(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/,
	);
	if (day) {
		const d = new Date(now);
		if (day[1] === "yesterday") d.setDate(d.getDate() - 1);
		let h = day[2] ? Number(day[2]) : 0;
		if (day[4] === "pm" && h < 12) h += 12;
		if (day[4] === "am" && h === 12) h = 0;
		d.setHours(h, day[3] ? Number(day[3]) : 0, 0, 0);
		return d.getTime();
	}
	const t = Date.parse(input);
	return Number.isNaN(t) ? null : t;
}

export type HistoryWin = {
	min: number;
	end: number | null;
	label: string;
	quick: number | null;
};
const agoText = (m: number) =>
	`${m < 60 ? `${m}m` : m < 1440 ? `${m / 60}h` : `${m / 1440}d`} ago`;
const quickLabel = (m: number) =>
	QUICK_RANGES.find(([, v]) => v === m)?.[0] ?? `${m} min`;

/** Range state shared by the history charts; the window only moves on the 30 s refresh, so query keys stay stable. */
export function useHistoryRange(defaultMin = 60) {
	const [win, setWin] = useState<HistoryWin>(() => ({
		min: defaultMin,
		end: null,
		label: `Last ${quickLabel(defaultMin)}`,
		quick: defaultMin,
	}));
	const [paused, setPaused] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	const [fromText, setFromText] = useState(agoText(defaultMin));
	const [untilText, setUntilText] = useState("");
	const canFollow = win.end === null && win.min <= FOLLOW_MAX_MIN;
	const following = canFollow && !paused;
	useEffect(() => {
		if (!following) return;
		const t = setInterval(() => setNow(Date.now()), REFRESH_MS);
		return () => clearInterval(t);
	}, [following]);
	const end = win.end ?? now;
	const start = end - win.min * 60_000;
	const pick = (m: number) => {
		setWin({ min: m, end: null, label: `Last ${quickLabel(m)}`, quick: m });
		setFromText(agoText(m));
		setUntilText("");
		setNow(Date.now());
	};
	const applyCustom = () => {
		const t = Date.now();
		const from = parseWhen(fromText, t);
		const u = untilText.trim();
		const hasUntil = !!u && u.toLowerCase() !== "now";
		const until = hasUntil ? parseWhen(u, t) : null;
		if (from === null || (hasUntil && until === null)) {
			toast.error("Could not understand that time");
			return false;
		}
		if (from >= (until ?? t)) {
			toast.error("The start must be before the end");
			return false;
		}
		const f = fromText.trim();
		setWin({
			min: ((until ?? t) - from) / 60_000,
			end: until,
			label: until ? `${f} → ${u}` : `Last ${f.replace(/\s*ago$/i, "")}`,
			quick: null,
		});
		setNow(t);
		return true;
	};
	const togglePause = () => {
		if (paused) setNow(Date.now());
		setPaused((v) => !v);
	};
	return {
		win,
		start,
		end,
		canFollow,
		following,
		paused,
		togglePause,
		pick,
		applyCustom,
		fromText,
		setFromText,
		untilText,
		setUntilText,
	};
}
export type HistoryRange = ReturnType<typeof useHistoryRange>;

export function RangeMenu({ r }: { r: HistoryRange }) {
	return (
		<Menu
			label="Time range"
			triggerClassName="rwm-range"
			align="right"
			width={346}
			className="rwm-range-pop"
			trigger={
				<>
					<Clock className="lucide" />
					<span>{r.win.label}</span>
				</>
			}
		>
			{(close) => (
				<div role="dialog" aria-label="Time range">
					<p className="lbl">Quick range</p>
					<div className="q">
						{QUICK_RANGES.map(([l, m]) => (
							<button
								key={m}
								type="button"
								className={cx(r.win.quick === m && "on")}
								onClick={() => {
									r.pick(m);
									close();
								}}
							>
								{l}
							</button>
						))}
					</div>
					<p className="lbl">From</p>
					<label className="in">
						<input
							aria-label="Start time"
							placeholder="2 hours ago, yesterday 3pm, Dec 25 2023"
							value={r.fromText}
							onChange={(e) => r.setFromText(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && r.applyCustom() && close()}
						/>
						<Calendar className="lucide" />
					</label>
					<p className="lbl">Until</p>
					<label className="in">
						<input
							aria-label="End time"
							placeholder="1h ago, 2023-12-25, now"
							value={r.untilText}
							onChange={(e) => r.setUntilText(e.target.value)}
							onKeyDown={(e) => e.key === "Enter" && r.applyCustom() && close()}
						/>
						<Calendar className="lucide" />
					</label>
				</div>
			)}
		</Menu>
	);
}

export function LiveButton({ r }: { r: HistoryRange }) {
	const title = !r.canFollow
		? "Auto-refresh runs for ranges up to 24 hours that end now"
		: r.paused
			? "Resume auto-refresh"
			: "Pause auto-refresh (every 30 s)";
	return (
		<button
			type="button"
			className={cx("rwm-live", r.following && "on")}
			aria-label={title}
			title={title}
			disabled={!r.canFollow}
			onClick={r.togglePause}
		>
			{r.following ? <Pause className="lucide" /> : <Play className="lucide" />}
		</button>
	);
}

export function useWidth<T extends HTMLElement>() {
	const ref = useRef<T>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const ro = new ResizeObserver(() => setWidth(el.clientWidth));
		ro.observe(el);
		setWidth(el.clientWidth);
		return () => ro.disconnect();
	}, []);
	return { ref, width };
}

export type Frame = { W: number; start: number; end: number };

const TICK_MIN = [
	1, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720, 1440, 2880, 10080,
];
// Wide enough for the longest y label ("0.00 vCPU", "1000 MB"), so it never runs into the plotted lines.
const PL = 72;

function Axes({
	f,
	lv,
	fmt,
	Y0,
	TOP,
}: {
	f: Frame;
	lv: number[];
	fmt: (v: number) => string;
	Y0: number;
	TOP: number;
}) {
	const PR = f.W - 2;
	const n = lv.length - 1;
	const rangeMin = (f.end - f.start) / 60000;
	const every =
		(TICK_MIN.find((m) => (m / rangeMin) * (PR - PL) >= 72) ?? 10080) * 60000;
	const off = new Date().getTimezoneOffset() * 60000;
	const ticks: number[] = [];
	for (
		let t = Math.ceil((f.start - off) / every) * every + off;
		t <= f.end;
		t += every
	)
		ticks.push(t);
	const label = (t: number) => {
		const d = new Date(t);
		return rangeMin >= 2880
			? d.toLocaleDateString("en-US", { month: "short", day: "numeric" })
			: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
	};
	return (
		<>
			{lv.map((v, i) => {
				const y = Y0 - (i * (Y0 - TOP)) / n;
				return (
					<g key={v}>
						<line
							x1={PL}
							x2={PR}
							y1={y}
							y2={y}
							stroke="rgba(255,255,255,.045)"
						/>
						{(i < n || n <= 3) && (
							<text x={PL - 8} y={y} textAnchor="end" dominantBaseline="middle">
								{fmt(v)}
							</text>
						)}
					</g>
				);
			})}
			{ticks.map((t) => {
				const x = PL + ((t - f.start) / (f.end - f.start)) * (PR - PL);
				return x > PL + 14 && x < PR - 20 ? (
					<text key={t} x={x} y={Y0 + 21} textAnchor="middle">
						{label(t)}
					</text>
				) : null;
			})}
		</>
	);
}

function Empty({
	f,
	Y0,
	TOP,
	children,
}: {
	f: Frame;
	Y0: number;
	TOP: number;
	children: ReactNode;
}) {
	return (
		<div
			className="rwm-empty"
			style={{
				left: PL,
				top: TOP,
				width: Math.max(0, f.W - 2 - PL),
				height: Y0 - TOP,
			}}
		>
			{children}
		</div>
	);
}

export const NO_DATA = "No data recorded yet for this range";

export type Line = {
	key: string;
	label: string;
	color: string;
	pick: (p: Pt) => number | null;
	area?: boolean;
	faint?: boolean;
	dash?: boolean;
};

export function LineChart({
	f,
	pts,
	lines,
	lv,
	fmt,
	tip,
	gap,
	step = false,
	empty = NO_DATA,
}: {
	f: Frame;
	pts: Pt[];
	lines: Line[];
	lv: number[];
	fmt: (v: number) => string;
	tip: (v: number) => string;
	gap: number;
	step?: boolean;
	empty?: ReactNode;
}) {
	const [hover, setHover] = useState<{
		t: number;
		mx: number;
		my: number;
	} | null>(null);
	const box = useRef<HTMLDivElement>(null);
	const Y0 = 284;
	const TOP = 7;
	const PR = f.W - 2;
	const max = lv.at(-1) || 1;
	const xs = (t: number) =>
		PL + ((t - f.start) / (f.end - f.start)) * (PR - PL);
	const ys = (v: number) =>
		Y0 - (Math.min(Math.max(v, 0), max) / max) * (Y0 - TOP);
	const paths = lines.map((l) => {
		let d = "";
		let area = "";
		let prevT: number | null = null;
		let lastX = 0;
		for (const p of pts) {
			const v = l.pick(p);
			if (v === null || p.t < f.start || p.t > f.end) {
				if (prevT !== null) area += `L${lastX.toFixed(1)},${Y0}Z`;
				prevT = null;
				continue;
			}
			const x = xs(p.t).toFixed(1);
			const y = ys(v).toFixed(1);
			if (prevT === null || p.t - prevT > gap) {
				if (prevT !== null) area += `L${lastX.toFixed(1)},${Y0}Z`;
				d += `M${x},${y}h0.1`;
				area += `M${x},${Y0}L${x},${y}`;
			} else {
				const seg = step ? `H${x}V${y}` : `L${x},${y}`;
				d += seg;
				area += seg;
			}
			prevT = p.t;
			lastX = Number(x);
		}
		if (prevT !== null) area += `L${lastX.toFixed(1)},${Y0}Z`;
		return { l, d, area };
	});
	const hasData = paths.some((p) => p.d);
	const onMove = (e: MouseEvent<SVGRectElement>) => {
		if (!box.current) return;
		const rc = e.currentTarget.getBoundingClientRect();
		const br = box.current.getBoundingClientRect();
		setHover({
			t: f.start + ((e.clientX - rc.left) / rc.width) * (f.end - f.start),
			mx: e.clientX - br.left,
			my: e.clientY - br.top,
		});
	};
	let hp: Pt | undefined;
	if (hover && pts.length) {
		let best = pts[0]!;
		for (const p of pts)
			if (Math.abs(p.t - hover.t) < Math.abs(best.t - hover.t)) best = p;
		if (Math.abs(best.t - hover.t) <= gap / 2) hp = best;
	}
	return (
		<div ref={box} style={{ position: "relative" }}>
			<svg className="rwm-svg" width={f.W} height={309} aria-hidden="true">
				<Axes f={f} lv={lv} fmt={fmt} Y0={Y0} TOP={TOP} />
				{paths.map(({ l, area }) =>
					l.area && area ? (
						<path
							key={`${l.key}-a`}
							d={area}
							fill={l.color}
							fillOpacity={0.1}
							stroke="none"
						/>
					) : null,
				)}
				{paths.map(({ l, d }) =>
					d ? (
						<path
							key={l.key}
							d={d}
							stroke={l.color}
							strokeWidth={l.faint ? 1.25 : 2}
							strokeOpacity={l.faint ? 0.6 : 1}
							strokeDasharray={l.dash ? "4 4" : undefined}
							fill="none"
							strokeLinejoin="round"
							strokeLinecap="round"
						/>
					) : null,
				)}
				{hp && (
					<line
						x1={xs(hp.t)}
						x2={xs(hp.t)}
						y1={TOP}
						y2={Y0}
						stroke="rgba(255,255,255,.25)"
					/>
				)}
				<rect
					x={PL}
					y={TOP}
					width={Math.max(0, PR - PL)}
					height={Y0 - TOP}
					fill="transparent"
					onMouseMove={onMove}
					onMouseLeave={() => setHover(null)}
				/>
			</svg>
			{!hasData && lines.length > 0 && (
				<Empty f={f} Y0={Y0} TOP={TOP}>
					{empty}
				</Empty>
			)}
			{hover && hasData && (
				<div
					className="rwm-tip"
					style={{
						left: Math.min(f.W - 190, hover.mx + 12),
						top: hover.my - 40 - lines.length * 8,
					}}
				>
					{hp ? (
						lines.map((l) => {
							const v = l.pick(hp);
							return (
								<b key={l.key}>
									<i className="rwm-dot" style={{ background: l.color }} />
									{l.label} {v === null ? "—" : tip(v)}
								</b>
							);
						})
					) : (
						<b>No data recorded</b>
					)}
					<span>{fmtWhen(hp?.t ?? hover.t, f.end - f.start <= 6 * 36e5)}</span>
				</div>
			)}
		</div>
	);
}

export type BarSide = {
	label: string;
	color: string;
	pick: (p: Pt) => number | null;
};

/* Stacked bars of the average per-second rate in each bucket. Rollup buckets at the edges of the
   history are only partly covered by samples, so turning rates into byte totals would overstate them. */
export function PairBars({
	f,
	pts,
	pair,
	buckets = 30,
	empty = NO_DATA,
}: {
	f: Frame;
	pts: Pt[];
	pair: [BarSide, BarSide];
	buckets?: number;
	empty?: ReactNode;
}) {
	const [hover, setHover] = useState<{
		i: number;
		mx: number;
		my: number;
	} | null>(null);
	const box = useRef<HTMLDivElement>(null);
	const a = new Array<number>(buckets).fill(0);
	const b = new Array<number>(buckets).fill(0);
	const cnt = new Array<number>(buckets).fill(0);
	const span = (f.end - f.start) / buckets;
	for (const p of pts) {
		if (p.t < f.start || p.t > f.end) continue;
		const va = pair[0].pick(p);
		const vb = pair[1].pick(p);
		if (va === null && vb === null) continue;
		const i = Math.min(buckets - 1, Math.floor((p.t - f.start) / span));
		cnt[i]!++;
		a[i]! += va ?? 0;
		b[i]! += vb ?? 0;
	}
	for (let i = 0; i < buckets; i++) {
		if (!cnt[i]) continue;
		a[i]! /= cnt[i]!;
		b[i]! /= cnt[i]!;
	}
	const hasData = cnt.some((c) => c > 0);
	const peak = Math.max(0, ...a.map((e, i) => e + b[i]!));
	const lv = peak <= 6000 ? [0, 2000, 4000, 6000] : levels(peak, 3, 2000);
	const max = lv.at(-1)!;
	const Y0 = 246;
	const TOP = 19;
	const PR = f.W - 2;
	const bw = (PR - PL) / buckets;
	const h = (v: number) => (Math.min(v, max) / max) * (Y0 - TOP);
	const hb = hover ? hover.i : -1;
	return (
		<div ref={box} style={{ position: "relative" }}>
			<svg className="rwm-svg" width={f.W} height={272} aria-hidden="true">
				<Axes f={f} lv={lv} fmt={fmtRate} Y0={Y0} TOP={TOP} />
				{a.map((va, i) => {
					const x = PL + i * bw + 1.5;
					const w = Math.max(1, bw - 3);
					const ha = h(va);
					const hb2 = h(b[i]!);
					return (
						<g key={i} opacity={hb >= 0 && hb !== i ? 0.55 : 1}>
							{ha > 0.5 && (
								<rect
									x={x}
									y={Y0 - ha}
									width={w}
									height={ha}
									fill={`${pair[0].color}1f`}
									stroke={pair[0].color}
									strokeWidth={1.5}
								/>
							)}
							{hb2 > 0.5 && (
								<rect
									x={x}
									y={Y0 - ha - hb2}
									width={w}
									height={hb2}
									fill={`${pair[1].color}1f`}
									stroke={pair[1].color}
									strokeWidth={1.5}
								/>
							)}
						</g>
					);
				})}
				<line
					x1={PL}
					x2={PR}
					y1={Y0}
					y2={Y0}
					stroke={hasData ? pair[0].color : "rgba(255,255,255,.1)"}
					strokeWidth={hasData ? 2 : 1}
				/>
				<rect
					x={PL}
					y={TOP}
					width={Math.max(0, PR - PL)}
					height={Y0 - TOP}
					fill="transparent"
					onMouseMove={(e) => {
						if (!box.current) return;
						const rc = e.currentTarget.getBoundingClientRect();
						const i = Math.min(
							buckets - 1,
							Math.max(
								0,
								Math.floor(((e.clientX - rc.left) / rc.width) * buckets),
							),
						);
						const br = box.current.getBoundingClientRect();
						setHover({ i, mx: e.clientX - br.left, my: e.clientY - br.top });
					}}
					onMouseLeave={() => setHover(null)}
				/>
			</svg>
			{!hasData && (
				<Empty f={f} Y0={Y0} TOP={TOP}>
					{empty}
				</Empty>
			)}
			{hover && hasData && (
				<div
					className="rwm-tip"
					style={{
						left: Math.min(f.W - 190, hover.mx + 12),
						top: hover.my - 52,
					}}
				>
					{cnt[hover.i] ? (
						<>
							<b>
								{fmtRate(a[hover.i]!)} {pair[0].label.toLowerCase()}
							</b>
							<b>
								{fmtRate(b[hover.i]!)} {pair[1].label.toLowerCase()}
							</b>
						</>
					) : (
						<b>No data recorded</b>
					)}
					<span>
						{fmtWhen(f.start + hover.i * span)} –{" "}
						{fmtWhen(f.start + (hover.i + 1) * span)}
					</span>
				</div>
			)}
		</div>
	);
}

export function BarLegend({ pair }: { pair: [BarSide, BarSide] }) {
	return (
		<div className="rwm-foot">
			{pair.map((s) => (
				<span key={s.label}>
					<i style={{ borderColor: s.color, background: `${s.color}4d` }} />
					{s.label}
				</span>
			))}
		</div>
	);
}

export type LegendItem = {
	key: string;
	label: string;
	color: string;
	title?: string;
};

export function Legend({
	items,
	on,
	toggle,
}: {
	items: LegendItem[];
	on: Record<string, boolean>;
	toggle: (k: string) => void;
}) {
	return (
		<div className="rwm-leg">
			{items.map((it) => (
				<button
					key={it.key}
					type="button"
					className={cx(on[it.key] && "on")}
					title={it.title}
					aria-pressed={!!on[it.key]}
					onClick={() => toggle(it.key)}
				>
					<i
						style={
							on[it.key]
								? { background: it.color, borderColor: it.color }
								: undefined
						}
					/>
					{it.label}
				</button>
			))}
		</div>
	);
}

export function Card({
	title,
	legend,
	children,
	foot,
}: {
	title: string;
	legend?: ReactNode;
	children: ReactNode;
	foot?: ReactNode;
}) {
	return (
		<div className="rwm-card">
			<div className="rwm-card-h">
				<h3>{title}</h3>
				{legend}
			</div>
			{children}
			{foot}
		</div>
	);
}

export function LayoutToggle({
	layout,
	setLayout,
}: {
	layout: "grid" | "list";
	setLayout: (l: "grid" | "list") => void;
}) {
	return (
		<div className="rwm-seg">
			<button
				type="button"
				aria-pressed={layout === "list"}
				aria-label="List layout"
				className={cx(layout === "list" && "on")}
				onClick={() => setLayout("list")}
			>
				<svg
					className="lucide"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					strokeWidth={2}
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<rect x="3" y="3.5" width="18" height="7" rx="2" />
					<rect x="3" y="13.5" width="18" height="7" rx="2" />
				</svg>
			</button>
			<button
				type="button"
				aria-pressed={layout === "grid"}
				aria-label="Grid layout"
				className={cx(layout === "grid" && "on")}
				onClick={() => setLayout("grid")}
			>
				<LayoutGrid className="lucide" />
			</button>
		</div>
	);
}
