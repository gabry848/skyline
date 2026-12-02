import {
	ArrowDown,
	ArrowRight,
	ArrowUp,
	Braces,
	Check,
	ChevronRight,
	Copy,
	Download,
	EllipsisVertical,
	Filter,
	Search,
	Settings,
	X,
} from "lucide-react";
import {
	type CSSProperties,
	memo,
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { toast } from "sonner";
import { getLogType } from "@/components/dashboard/docker/logs/utils";
import { api } from "@/utils/api";
import { cx, type ServiceType } from "../lib";
import { Menu, useCopy } from "../ui";

export type LogLevel = "info" | "warn" | "error";
export type LogLine = {
	key: string;
	n: number;
	t: number;
	level: LogLevel;
	msg: string;
	svc?: string;
	dep?: string;
	rep?: string;
	ctr?: string;
};
export type TagCol = "svc" | "dep" | "rep";
export type ViewOpts = {
	level: boolean;
	data: boolean;
	attrs: boolean;
	json: boolean;
	wrap: boolean;
	svc?: boolean;
	dep?: boolean;
	rep?: boolean;
};

const pad = (n: number) => String(n).padStart(2, "0");
export const fmtTs = (ms: number) => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};
export const fmtMin = (ms: number) => fmtTs(ms).slice(0, 16);
export const fmtHm = (ms: number) => fmtTs(ms).slice(11, 16);
const tzPart = (locale: string) => {
	try {
		return new Intl.DateTimeFormat(locale, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
	} catch {
		return "";
	}
};
/** "CET" for the column header, "GMT+1" for absolute timestamps (both are shown). */
export const tzShort = () => tzPart("en-GB") || "local";
export const tzGmt = () => tzPart("en-US");

export function levelOf(msg: string): LogLevel {
	const t = getLogType(msg).type;
	return t === "error" ? "error" : t === "warning" ? "warn" : "info";
}

const CONTINUATION = /^\s+\S|^\s*(?:Caused by:|Traceback \(most recent call last\)|During handling of|\}|\])/;
/** A stack trace is one event: its indented frames and "Caused by" lines take the level of the line that opened it. */
export function levelAfter(prev: LogLevel | undefined, msg: string): LogLevel {
	if (prev && prev !== "info" && CONTINUATION.test(msg)) return prev;
	return levelOf(msg);
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes from container output
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const TS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})\s?/;
export function splitTimestamp(raw: string): { t: number | null; msg: string } {
	const line = raw.replace(ANSI, "").replace(/\r/g, "");
	const m = line.match(TS);
	if (!m) return { t: null, msg: line };
	const ms = (m[2] ?? "0").slice(0, 3).padEnd(3, "0");
	const t = Date.parse(`${m[1]}.${ms}${m[3]}`);
	return { t: Number.isNaN(t) ? null : t, msg: line.slice(m[0].length) };
}

function tokenize(q: string) {
	return (q.match(/-?@\w+:"[^"]*"|"[^"]*"|\S+/g) ?? []).filter((t) => !/^(AND|OR)$/.test(t));
}
function matches(l: LogLine, toks: string[]) {
	return toks.every((raw) => {
		let tk = raw;
		let neg = false;
		if (tk.startsWith("-") && tk.length > 1) {
			neg = true;
			tk = tk.slice(1);
		}
		let ok: boolean;
		const m = tk.match(/^@(\w+):(.*)$/);
		if (m) {
			const v = m[2]!.replace(/^"|"$/g, "").toLowerCase();
			const f = ({ service: l.svc, level: l.level, deployment: l.dep, replica: l.rep, container: l.ctr } as Record<string, string | undefined>)[m[1]!.toLowerCase()];
			ok = !v || (f != null && f.toLowerCase().includes(v));
		} else {
			ok = `${l.msg} ${l.ctr ?? ""}`.toLowerCase().includes(tk.replace(/^"|"$/g, "").toLowerCase());
		}
		return neg ? !ok : ok;
	});
}

export function useLogView(lines: LogLine[], initialView: ViewOpts, initialQuery = "") {
	const [query, setQuery] = useState(initialQuery);
	const [view, setView] = useState(initialView);
	const [detail, setDetail] = useState<string | null>(null);
	const toks = useMemo(() => tokenize(query), [query]);
	const shown = useMemo(() => (toks.length ? lines.filter((l) => matches(l, toks)) : lines), [lines, toks]);
	const addFilter = useCallback((f: string) => setQuery((q) => (q.trim() ? `${q.trim()} ${f}` : f)), []);
	return { lines, query, setQuery, view, setView, shown, detail, setDetail, addFilter };
}
export type LogView = ReturnType<typeof useLogView>;

export function LogSearch({
	lv,
	placeholder = "Filter and search logs",
	tags,
	chips = [],
}: {
	lv: { query: string; setQuery: (q: string) => void };
	placeholder?: string;
	tags?: [string, string][] | null;
	chips?: string[];
}) {
	const inp = useRef<HTMLInputElement>(null);
	const [focus, setFocus] = useState(false);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
			const a = document.activeElement as HTMLElement | null;
			if (a && (/INPUT|TEXTAREA|SELECT/.test(a.tagName) || a.isContentEditable)) return;
			if (!inp.current?.isConnected) return;
			e.preventDefault();
			e.stopImmediatePropagation();
			inp.current.focus();
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, []);
	const insert = (ins: string) => {
		const v = lv.query;
		const sep = v && !/\s$/.test(v) && (ins.startsWith("@") || ins === "-") ? " " : "";
		lv.setQuery(v + sep + (v ? ins : ins.trimStart()));
		inp.current?.focus();
	};
	const pop = !!tags && focus && (!lv.query || /[\s@-]$/.test(lv.query));
	return (
		<label
			className={cx("dpl-search", focus && "focus")}
			onMouseDown={(e) => {
				if ((e.target as HTMLElement).closest("[data-ins]")) e.preventDefault();
			}}
		>
			<Search className="lucide" />
			<input
				ref={inp}
				value={lv.query}
				placeholder={placeholder}
				autoComplete="off"
				spellCheck={false}
				onChange={(e) => lv.setQuery(e.target.value)}
				onFocus={() => setFocus(true)}
				onBlur={() => setFocus(false)}
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.stopPropagation();
						inp.current?.blur();
					}
				}}
			/>
			<span className="dpl-kbd">/</span>
			{tags && (
				<div className={cx("dpl-pop", pop && "on")}>
					<div className="ph">Tags</div>
					{tags.map(([t, d]) => (
						<button key={t} type="button" className="pi" data-ins onClick={() => insert(`${t}:`)}>
							{t}
							<span>{d}</span>
						</button>
					))}
					<div className="pf">
						Tags:
						{chips.map((t) => (
							<button key={t} type="button" className="chip" data-ins onClick={() => insert(`${t}:`)}>{t}</button>
						))}
						<span className="gap" />
						Operators:
						{["-", "AND", "OR"].map((o) => (
							<button key={o} type="button" className="chip" data-ins onClick={() => insert(o === "-" ? "-" : ` ${o} `)}>{o}</button>
						))}
					</div>
				</div>
			)}
		</label>
	);
}

type Row = Record<string, string | number>;
export function exportText(rows: Row[], fmt: "txt" | "json" | "csv", cols: string[], txt: (r: Row) => string) {
	if (fmt === "json") return JSON.stringify(rows, null, 2);
	if (fmt === "csv") {
		const esc = (v: unknown) => {
			const s = String(v ?? "");
			return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
		};
		return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
	}
	return rows.map(txt).join("\n");
}

export function LogOptions({ lv, fileName }: { lv: LogView; fileName: string }) {
	const copy = useCopy();
	const run = (act: "download" | "copy", fmt: "txt" | "json" | "csv") => {
		const rows = lv.shown.map((l) => ({
			timestamp: new Date(l.t).toISOString(),
			level: l.level,
			message: l.msg,
			...(l.svc ? { service: l.svc } : {}),
			...(l.dep ? { deployment: l.dep } : {}),
			...(l.rep ? { replica: l.rep } : {}),
		}));
		const txt = exportText(rows, fmt, ["timestamp", "level", "service", "deployment", "replica", "message"], (r) => `${fmtTs(Date.parse(String(r.timestamp)))} ${r.message}`);
		const label = { txt: "Plain text", json: "JSON", csv: "CSV" }[fmt];
		if (act === "copy") {
			void copy(txt);
			toast.success(`Copied ${rows.length} log lines as ${label}`);
			return;
		}
		const a = document.createElement("a");
		a.href = URL.createObjectURL(new Blob([txt], { type: fmt === "json" ? "application/json" : fmt === "csv" ? "text/csv" : "text/plain" }));
		a.download = `${fileName}.${fmt === "txt" ? "log" : fmt}`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	};
	return <ExportMenu run={run} />;
}

export function ExportMenu({ run }: { run: (act: "download" | "copy", fmt: "txt" | "json" | "csv") => void }) {
	return (
		<Menu label="Options" triggerClassName="dpl-btn" className="dpl-menu" align="right" width={190} trigger={<Download className="lucide" />}>
			<div className="mlabel">Download logs as...</div>
			<button type="button" className="mi" onClick={() => run("download", "txt")}>Plain text</button>
			<button type="button" className="mi" onClick={() => run("download", "json")}>JSON</button>
			<button type="button" className="mi" onClick={() => run("download", "csv")}>CSV</button>
			<div className="msep" />
			<div className="mlabel">Copy logs as...</div>
			<button type="button" className="mi" onClick={() => run("copy", "txt")}>Plain text</button>
			<button type="button" className="mi" onClick={() => run("copy", "json")}>JSON</button>
			<button type="button" className="mi" onClick={() => run("copy", "csv")}>CSV</button>
		</Menu>
	);
}

const COLW: Record<TagCol, string> = { svc: "164px", dep: "112px", rep: "240px" };
const VIEW_OPTS: [keyof ViewOpts, string][] = [
	["level", "Show severity level"],
	["data", "Show data column"],
	["attrs", "Show attributes in data column"],
	["json", "Display data column as JSON"],
	["wrap", "Wrap long lines"],
];

const LogRow = memo(function LogRow({
	l,
	cols,
	json,
	sel,
	onPick,
	onSvc,
}: {
	l: LogLine;
	cols: string[];
	json: boolean;
	sel: boolean;
	onPick: (k: string) => void;
	onSvc: (s: string) => void;
}) {
	return (
		<div className={cx("dpl-row", l.level, sel && "sel")} onClick={() => onPick(l.key)}>
			{cols.map((k) => {
				if (k === "t") return <div key={k} className="t">{fmtTs(l.t)}</div>;
				if (k === "svc")
					return (
						<div key={k} className="s">
							<button type="button" onClick={(e) => { e.stopPropagation(); if (l.svc) onSvc(l.svc); }}>{l.svc}</button>
						</div>
					);
				if (k === "dep") return <div key={k} className="x">{l.dep}</div>;
				if (k === "rep") return <div key={k} className="x">{l.rep}</div>;
				if (k === "d")
					return (
						<div key={k} className="d">
							<span className="msg">
								{l.ctr && !json && <span className="ctr">{l.ctr}</span>}
								{json ? JSON.stringify({ level: l.level, message: l.msg, ...(l.ctr ? { container: l.ctr } : {}) }) : l.msg}
							</span>
						</div>
					);
				return <div key={k} />;
			})}
		</div>
	);
});

export function LogEmptyArt() {
	const widths = [72, 54, 38, 66, 24, 70, 44, 60, 30, 56];
	return (
		<svg width="98" height="84" viewBox="0 0 98 84" fill="none" aria-hidden="true">
			<rect x="1" y="1" width="96" height="80" rx="5" stroke="#2b2b2e" strokeWidth="1.5" />
			<rect x="1" y="78" width="96" height="5" rx="2.5" fill="#19191c" />
			<rect x="8" y="9" width="60" height="4" rx="1" fill="#2b2b2e" />
			<rect x="72" y="9" width="17" height="4" rx="1" fill="#2b2b2e" />
			{[22, 27, 32, 37, 42, 47, 52, 57, 62, 67].map((y, i) => (
				<rect key={y} x="8" y={y} width={widths[i]} height="1.6" rx=".8" fill="#2b2b2e" />
			))}
		</svg>
	);
}

export function LogEmpty({ title, children }: { title: string; children?: ReactNode }) {
	return (
		<div className="dpl-empty">
			<LogEmptyArt />
			<h2>{title}</h2>
			{children}
		</div>
	);
}

/** Keeps a scroll container pinned to the bottom while new rows arrive, unless the user scrolled up. */
export function useStickyScroll(dep: unknown) {
	const ref = useRef<HTMLDivElement>(null);
	const stick = useRef(true);
	const [atTop, setAtTop] = useState(true);
	const [atBottom, setAtBottom] = useState(true);
	const sync = useCallback(() => {
		const el = ref.current;
		if (!el) return;
		stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
		setAtTop(el.scrollTop < 4);
		setAtBottom(el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
	}, []);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el || !stick.current) return;
		el.scrollTop = el.scrollHeight;
		// rows below the fold are sized lazily (content-visibility), so settle once more after paint
		const r = requestAnimationFrame(() => {
			el.scrollTop = el.scrollHeight;
			sync();
		});
		return () => cancelAnimationFrame(r);
	}, [dep, sync]);
	const toTop = () => ref.current?.scrollTo({ top: 0, behavior: "smooth" });
	const toBottom = () => {
		stick.current = true;
		ref.current?.scrollTo({ top: ref.current.scrollHeight, behavior: "smooth" });
	};
	return { ref, sync, atTop, atBottom, toTop, toBottom };
}

export function JumpButtons({ s }: { s: ReturnType<typeof useStickyScroll> }) {
	return (
		<div className="dpl-jump">
			<button type="button" aria-label="Jump to top" disabled={s.atTop} onClick={s.toTop}><ArrowUp className="lucide" /></button>
			<button type="button" aria-label="Jump to bottom" disabled={s.atBottom} onClick={s.toBottom}><ArrowDown className="lucide" /></button>
		</div>
	);
}

export function LogTable({
	lv,
	tagCols = [],
	start,
	meta,
	loading,
	empty,
}: {
	lv: LogView;
	tagCols?: [TagCol, string][];
	start?: number;
	meta?: (l: LogLine) => Record<string, string | undefined>;
	loading?: boolean;
	empty?: ReactNode;
}) {
	const { view } = lv;
	const cols: [string, string, string][] = [["t", `Time (${tzShort()})`, "196px"]];
	for (const [k, l] of tagCols) if (view[k]) cols.push([k, l, COLW[k]]);
	cols.push(view.data ? ["d", "Data", "1fr"] : ["_", "", "1fr"]);
	const colKeys = cols.map((c) => c[0]);
	const last = lv.shown[lv.shown.length - 1]?.key;
	const scroll = useStickyScroll(`${lv.shown.length}:${last}:${view.wrap}`);
	const detailLine = lv.detail ? lv.lines.find((l) => l.key === lv.detail) : undefined;
	const pick = useCallback((k: string) => lv.setDetail(k), [lv.setDetail]);
	const onSvc = useCallback((s: string) => lv.addFilter(`@service:${s}`), [lv.addFilter]);

	useEffect(() => {
		if (!lv.detail) return;
		const k = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || document.querySelector(".menu.open, .overlay.open")) return;
			e.stopImmediatePropagation();
			lv.setDetail(null);
		};
		window.addEventListener("keydown", k, true);
		return () => window.removeEventListener("keydown", k, true);
	}, [lv.detail, lv.setDetail]);

	const toggle = (k: keyof ViewOpts) => lv.setView((v) => ({ ...v, [k]: !v[k] }));
	return (
		<div
			className={cx("dpl-wrap", !view.wrap && "nowrap", !view.level && "no-level", !view.attrs && "no-attrs")}
			style={{ "--cols": cols.map((c) => c[2]).join(" ") } as CSSProperties}
		>
			<div className="dpl-head">
				{cols.map(([k, l]) => (
					<div key={k} className={["svc", "dep", "rep"].includes(k) ? "cap" : undefined}>{l}</div>
				))}
				<Menu label="Layout settings" triggerClassName="dpl-gear" className="dpl-view" align="right" width={318} trigger={<Settings className="lucide" />}>
					<div className="vl">View options</div>
					{VIEW_OPTS.map(([k, l]) => (
						<button key={k} type="button" className="vo" onClick={() => toggle(k)}>
							<span className={cx("checkbox", view[k] && "on")}><Check className="lucide" /></span>
							{l}
						</button>
					))}
					{tagCols.length > 0 && (
						<>
							<div className="vl mt">Skyline tag columns</div>
							{tagCols.map(([k, l]) => (
								<button key={k} type="button" className="vo" onClick={() => toggle(k)}>
									<span className={cx("checkbox", view[k] && "on")}><Check className="lucide" /></span>
									{l}
								</button>
							))}
						</>
					)}
				</Menu>
			</div>
			<div className="dpl-rows" ref={scroll.ref} onScroll={scroll.sync}>
				{start != null && !loading && (
					<div className="dpl-start">
						<span className="pill">
							You reached the start of the range <ArrowRight className="lucide" />
							<span className="mono">{fmtMin(start)}</span>
						</span>
					</div>
				)}
				{loading && !lv.lines.length ? (
					<div className="dpl-loading">Loading logs…</div>
				) : !lv.lines.length && empty ? (
					empty
				) : lv.shown.length ? (
					lv.shown.map((l) => <LogRow key={l.key} l={l} cols={colKeys} json={view.json} sel={l.key === lv.detail} onPick={pick} onSvc={onSvc} />)
				) : (
					<div className="dpl-nores">
						No logs match <span className="mono">{lv.query}</span>
					</div>
				)}
			</div>
			<JumpButtons s={scroll} />
			{detailLine && <LineDetail l={detailLine} lv={lv} meta={meta} />}
		</div>
	);
}

function LineDetail({ l, lv, meta }: { l: LogLine; lv: LogView; meta?: (l: LogLine) => Record<string, string | undefined> }) {
	const [tab, setTab] = useState<"attrs" | "raw">("attrs");
	const [metaOpen, setMetaOpen] = useState(false);
	const copy = useCopy();
	const attrs: [string, string][] = [["level", l.level], ...(l.ctr ? ([["container", l.ctr]] as [string, string][]) : [])];
	const m = Object.fromEntries(
		Object.entries({ ...(meta?.(l) ?? {}), replica: l.rep, timestamp: new Date(l.t).toISOString() }).filter(([, v]) => v != null && v !== ""),
	) as Record<string, string>;
	const raw = JSON.stringify({ message: l.msg, attributes: Object.fromEntries(attrs), tags: m }, null, 2);
	return (
		<div className="dpl-detail open">
			<div className="dh">
				<span className={cx("lvl", l.level)}>{l.level}</span>
				<span className="ts">{fmtTs(l.t)}</span>
				<span className="grow" />
				<Menu label="Log line actions" triggerClassName="sq" className="dpl-menu" align="right" width={190} trigger={<EllipsisVertical className="lucide" />}>
					<button type="button" className="mi" onClick={() => { void copy(l.msg); toast.success("Copied log message"); }}><Copy className="lucide" />Copy message</button>
					<button type="button" className="mi" onClick={() => { void copy(JSON.stringify({ timestamp: new Date(l.t).toISOString(), level: l.level, message: l.msg })); toast.success("Copied as JSON"); }}><Braces className="lucide" />Copy as JSON</button>
					<button type="button" className="mi" onClick={() => { lv.setQuery(`@level:${l.level}`); lv.setDetail(null); }}><Filter className="lucide" />Filter by this level</button>
				</Menu>
				<button type="button" className="sq" aria-label="Close" onClick={() => lv.setDetail(null)}><X className="lucide" /></button>
			</div>
			<div className="dsub">
				{l.svc && <span>Service <b>{l.svc}</b></span>}
				{l.dep && <span>Deployment <b className="mono" style={{ fontSize: 12 }}>{l.dep}</b></span>}
				{l.rep && <span>Replica <b className="mono" style={{ fontSize: 12 }}>{l.rep}</b></span>}
			</div>
			<div className="dtabs">
				<button type="button" className={cx(tab === "attrs" && "active")} onClick={() => setTab("attrs")}>Attributes</button>
				<button type="button" className={cx(tab === "raw" && "active")} onClick={() => setTab("raw")}>Raw Data</button>
			</div>
			<div className="dbody">
				{tab === "raw" ? (
					<pre>{raw}</pre>
				) : (
					<>
						<div className="msgbox">
							{l.msg}
							<button type="button" className="cp" aria-label="Copy" onClick={() => { void copy(l.msg); toast.success("Copied log message"); }}><Copy className="lucide" /></button>
						</div>
						<table>
							<tbody>
								<tr><th>Name</th><th>Value</th></tr>
								{attrs.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
							</tbody>
						</table>
						<button type="button" className={cx("meta-t", metaOpen && "open")} onClick={() => setMetaOpen((v) => !v)}>
							<ChevronRight className="lucide" />Skyline metadata
						</button>
						{metaOpen && (
							<table className="meta">
								<tbody>
									{Object.entries(m).map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}
								</tbody>
							</table>
						)}
					</>
				)}
			</div>
		</div>
	);
}

const wsBase = () => `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}`;
const MAX_LINES = 5000;

export type DockerTarget = {
	containerId: string;
	serverId?: string | null;
	serviceId: string;
	svc?: string;
	dep?: string;
	rep?: string;
	ctr?: string;
};

/** One /docker-container-logs websocket per container (same socket the legacy log viewer uses), merged by timestamp. */
export function useDockerLogs(targets: DockerTarget[], { tail = 1000, since = "all", paused = false }: { tail?: number; since?: string; paused?: boolean } = {}) {
	const [lines, setLines] = useState<LogLine[]>([]);
	const [loading, setLoading] = useState(true);
	const pending = useRef<LogLine[]>([]);
	const pausedRef = useRef(paused);
	const flushRef = useRef<() => void>(() => {});
	const sig = `${targets.map((t) => `${t.serviceId}/${t.containerId}`).join("|")}#${tail}#${since}`;
	const targetsRef = useRef(targets);
	targetsRef.current = targets;

	useEffect(() => {
		const list = targetsRef.current;
		setLines([]);
		pending.current = [];
		if (!list.length) {
			setLoading(false);
			return;
		}
		setLoading(true);
		let alive = true;
		let seq = 0;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const flush = () => {
			timer = null;
			if (!alive || pausedRef.current || !pending.current.length) return;
			const add = pending.current.splice(0);
			setLines((prev) => {
				const all = prev.concat(add);
				all.sort((a, b) => a.t - b.t || a.n - b.n);
				return all.length > MAX_LINES ? all.slice(-MAX_LINES) : all;
			});
			setLoading(false);
		};
		flushRef.current = flush;
		const schedule = () => {
			if (!timer) timer = setTimeout(flush, 120);
		};
		let closed = 0;
		const sockets = list.map((t, ti) => {
			const params = new URLSearchParams({ containerId: t.containerId, tail: String(tail), since, runType: "native", serviceId: t.serviceId });
			if (t.serverId) params.set("serverId", t.serverId);
			const ws = new WebSocket(`${wsBase()}/docker-container-logs?${params.toString()}`);
			let rest = "";
			let prevLevel: LogLevel | undefined;
			const push = (raw: string) => {
				const { t: ts, msg } = splitTimestamp(raw);
				if (!msg.trim()) return;
				const n = seq++;
				prevLevel = levelAfter(prevLevel, msg);
				pending.current.push({ key: `${ti}:${n}`, n, t: ts ?? Date.now(), level: prevLevel, msg, svc: t.svc, dep: t.dep, rep: t.rep, ctr: t.ctr });
			};
			ws.onmessage = (e) => {
				const parts = (rest + String(e.data)).split("\n");
				rest = parts.pop() ?? "";
				for (const p of parts) push(p);
				schedule();
			};
			ws.onclose = () => {
				if (rest) push(rest);
				rest = "";
				schedule();
				if (++closed === list.length && alive) setLoading(false);
			};
			return ws;
		});
		const noData = setTimeout(() => alive && setLoading(false), 2500);
		return () => {
			alive = false;
			clearTimeout(noData);
			if (timer) clearTimeout(timer);
			for (const ws of sockets) {
				ws.onclose = null;
				ws.onmessage = null;
				ws.close();
			}
		};
	}, [sig]);

	useEffect(() => {
		pausedRef.current = paused;
		if (!paused) flushRef.current();
	}, [paused]);

	return { lines, loading };
}

export type StoredSource = {
	type: ServiceType;
	id: string;
	svc?: string;
	dep?: string;
	ctrOf?: (container: string) => { rep?: string; ctr?: string };
};

/** Lines kept by Skyline's own log store (beyond what Docker still holds), one query per service so lines keep their service. */
export function useStoredLogs(
	sources: StoredSource[],
	{ from, to, contains, limit = 1000, enabled = true }: { from: number; to: number; contains?: string; limit?: number; enabled?: boolean },
) {
	const qs = api.useQueries((t) =>
		sources.map((s) =>
			t.rw.logHistory(
				{ services: [{ type: s.type, id: s.id }], from: new Date(from), to: new Date(to), contains: contains || undefined, limit },
				{ enabled, placeholderData: (prev) => prev, refetchOnWindowFocus: false, retry: false, staleTime: 15_000 },
			),
		),
	);
	const sig = qs.map((q) => q.dataUpdatedAt).join(",");
	const lines = useMemo(() => {
		const out: LogLine[] = [];
		qs.forEach((q, i) => {
			const s = sources[i];
			if (!s || !q.data) return;
			const seen = new Map<string, number>();
			const prevByCtr = new Map<string, LogLevel>();
			q.data.forEach((row, n) => {
				const { t, msg } = splitTimestamp(`${row.t} ${row.message}`);
				if (t === null || !msg.trim()) return;
				const level = levelAfter(prevByCtr.get(row.container), msg);
				prevByCtr.set(row.container, level);
				const id = `${row.t}:${row.container}`;
				const dup = seen.get(id) ?? 0;
				seen.set(id, dup + 1);
				const c = s.ctrOf?.(row.container);
				out.push({ key: `h:${s.id}:${id}:${dup}`, n, t, level, msg, svc: s.svc, dep: s.dep, rep: c?.rep ?? row.container, ctr: c?.ctr });
			});
		});
		out.sort((a, b) => a.t - b.t || a.n - b.n);
		return out.length > limit ? out.slice(-limit) : out;
	}, [sig, sources, limit]);
	return {
		lines,
		loading: enabled && qs.some((q) => q.isLoading),
		error: qs.find((q) => q.error)?.error?.message,
	};
}

/** Tails a deployment's build log over Dokploy's /listen-deployment socket. Dokploy build logs carry no
    timestamps, so lines read in the initial dump get the deployment start time and later ones their arrival time. */
export function useBuildLog(logPath: string | null | undefined, serverId: string | null | undefined, startedAt: number, meta: { svc?: string; dep?: string }) {
	const [lines, setLines] = useState<LogLine[]>([]);
	const [loading, setLoading] = useState(true);
	const metaRef = useRef(meta);
	metaRef.current = meta;
	useEffect(() => {
		setLines([]);
		if (!logPath) {
			setLoading(false);
			return;
		}
		setLoading(true);
		let alive = true;
		let seq = 0;
		let rest = "";
		const opened = Date.now();
		const pending: LogLine[] = [];
		let timer: ReturnType<typeof setTimeout> | null = null;
		const flush = () => {
			timer = null;
			if (!alive || !pending.length) return;
			const add = pending.splice(0);
			setLines((prev) => {
				const all = prev.concat(add);
				return all.length > MAX_LINES ? all.slice(-MAX_LINES) : all;
			});
			setLoading(false);
		};
		let prevLevel: LogLevel | undefined;
		const push = (raw: string) => {
			if (raw.startsWith("##skyline-step ")) return;
			const { t, msg } = splitTimestamp(raw);
			if (!msg.trim()) return;
			const n = seq++;
			prevLevel = levelAfter(prevLevel, msg);
			pending.push({ key: `b${n}`, n, t: t ?? (Date.now() - opened < 1500 ? startedAt : Date.now()), level: prevLevel, msg, svc: metaRef.current.svc, dep: metaRef.current.dep, rep: "build" });
		};
		const ws = new WebSocket(`${wsBase()}/listen-deployment?logPath=${encodeURIComponent(logPath)}${serverId ? `&serverId=${encodeURIComponent(serverId)}` : ""}`);
		ws.onmessage = (e) => {
			const parts = (rest + String(e.data)).split("\n");
			rest = parts.pop() ?? "";
			for (const p of parts) push(p);
			if (!timer) timer = setTimeout(flush, 120);
		};
		ws.onclose = () => {
			if (rest) push(rest);
			rest = "";
			flush();
			if (alive) setLoading(false);
		};
		const noData = setTimeout(() => alive && setLoading(false), 2500);
		return () => {
			alive = false;
			clearTimeout(noData);
			if (timer) clearTimeout(timer);
			ws.onclose = null;
			ws.onmessage = null;
			ws.close();
		};
	}, [logPath, serverId, startedAt]);
	return { lines, loading };
}
