import { ArrowLeft, ArrowRight, Box, Check, ChevronDown, ChevronRight, Clock, Globe, Key, Laptop, Plug } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { BrandLogo } from "@/components/rw/brand-logos";
import { ago, cx, type RouterOutputs } from "@/components/rw/lib";
import { useWidth } from "@/components/rw/project/metric-history";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { useAct } from "../workspace/common";
import { AccountTitle } from "./layout";

type AppItem = RouterOutputs["connectedApps"]["list"][number];
type AppDetail = RouterOutputs["connectedApps"]["get"];
type CallItem = RouterOutputs["connectedApps"]["calls"]["items"][number];
type Day = AppDetail["days"][number];

const BASE = "/account/connected-apps";
const PAGE = 20;
const REFRESH_MS = 30_000;
const RANGES: [number, string][] = [
	[7, "Last 7 days"],
	[14, "Last 14 days"],
	[30, "Last 30 days"],
];
const FILTERS: [Filter, string][] = [
	["all", "All"],
	["read", "Reads"],
	["write", "Changes"],
	["error", "Errors"],
];
type Filter = "all" | "read" | "write" | "error";
const SERIES = [
	{ k: "r", label: "Reads", color: "#5E8EED" },
	{ k: "w", label: "Changes", color: "#C9A33A" },
	{ k: "e", label: "Errors", color: "#E5484D" },
] as const;
type SeriesKey = (typeof SERIES)[number]["k"];

const fmtN = (n: number) => n.toLocaleString("en-US");
const pct = (a: number, b: number) => `${b ? ((a / b) * 100).toFixed(1) : "0.0"}%`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const fmtTs = (t: string | Date) =>
	new Date(t).toLocaleString("en-US", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short" });
const dayLabel = (date: string, opts: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", opts);
/** ago() in a form that fits a tile: "Just now", "12 min ago", "3 h ago", "2 days ago". */
const agoShort = (t: string | Date) => {
	const s = (Date.now() - new Date(t).getTime()) / 1000;
	if (s < 60) return "Just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} h ago`;
	const d = Math.round(s / 86400);
	return d === 1 ? "1 day ago" : `${d} days ago`;
};

function AppLogo({ app, size = 20 }: { app: Pick<AppItem, "logo" | "kind">; size?: number }) {
	if (app.logo) return <BrandLogo name={app.logo} size={size} />;
	const Icon = app.kind === "key" ? Key : Plug;
	return <Icon className="lucide" style={{ width: size, height: size, color: "var(--gray-500)" }} />;
}

export function ConnectedAppsPage() {
	const apps = api.connectedApps.list.useQuery(undefined, { refetchInterval: REFRESH_MS });
	const list = apps.data ?? [];
	const sub = (a: AppItem) =>
		[
			a.note,
			a.blocked ? "Disconnected" : a.kind === "oauth" ? plural(a.sessions, "session") : null,
			a.lastUsed ? `Last used ${ago(a.lastUsed)}` : "Never used",
		]
			.filter(Boolean)
			.join(" · ");
	return (
		<>
			<AccountTitle>Connected apps</AccountTitle>
			<div className="rwca-w">
				{apps.isLoading ? (
					<div className="skeleton" style={{ height: 64 }} />
				) : list.length ? (
					<div className="rwac-card rwca-list">
						{list.map((a) => (
							<Link
								key={a.slug}
								href={`${BASE}/${encodeURIComponent(a.slug)}`}
								className={cx("rwca-row", a.blocked && "off")}
								aria-label={`${a.name}, ${sub(a)}, ${fmtN(a.calls7d)} calls in the last 7 days`}
							>
								<AppLogo app={a} />
								<div className="grow">
									<div className="t">
										{a.name}
										{a.live && !a.blocked && <span className="dot green" aria-label="Active in the last 15 minutes" />}
									</div>
									<div className="s">{sub(a)}</div>
								</div>
								<span className="rwca-n" aria-hidden="true" data-tip={`${fmtN(a.calls7d)} ${a.calls7d === 1 ? "call" : "calls"} in the last 7 days`}>{fmtN(a.calls7d)}</span>
								<ChevronRight className="lucide rwca-chev" />
							</Link>
						))}
					</div>
				) : (
					<div className="rwac-empty-dash">
						Apps that act on your account show up here after their first call: agents signed in through OAuth, the Skyline CLI and API tokens.
					</div>
				)}
				{apps.isError && <p className="rwws-err">{apps.error.message}</p>}
			</div>
		</>
	);
}

function UsageChart({ days, hidden }: { days: Day[]; hidden: Set<SeriesKey> }) {
	const { ref, width: W } = useWidth<HTMLDivElement>();
	const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
	const on = SERIES.filter((s) => !hidden.has(s.k));
	const H = 272;
	const PL = 44;
	const Y0 = 246;
	const TOP = 19;
	const PR = W - 2;
	const peak = Math.max(1, ...days.map((d) => on.reduce((a, s) => a + d[s.k], 0)));
	const step = niceStep(peak / 3);
	const max = step * 3;
	const bw = days.length ? (PR - PL) / days.length : 0;
	const h = (v: number) => (Math.min(v, max) / max) * (Y0 - TOP);
	const every = Math.ceil(days.length / Math.max(2, Math.floor((PR - PL) / 70)));
	const d = hover ? days[hover.i] : undefined;
	return (
		<div ref={ref} className="rwca-chart">
			{W > PL && (
				<svg className="rwm-svg" width={W} height={H} aria-hidden="true">
					{[0, 1, 2, 3].map((i) => {
						const y = Y0 - (i * (Y0 - TOP)) / 3;
						return (
							<g key={i}>
								<line x1={PL} x2={PR} y1={y} y2={y} stroke="rgba(255,255,255,.045)" />
								<text x={PL - 8} y={y} textAnchor="end" dominantBaseline="middle">{fmtN(step * i)}</text>
							</g>
						);
					})}
					{days.map((day, i) => {
						const w = Math.max(1, Math.min(bw - 3, 44));
						const x = PL + i * bw + (bw - w) / 2;
						let y = Y0;
						return (
							<g key={day.date} opacity={hover && hover.i !== i ? 0.55 : 1}>
								{on.map((s) => {
									const hh = h(day[s.k]);
									y -= hh;
									return hh > 0.5 ? <rect key={s.k} x={x} y={y} width={w} height={hh} fill={`${s.color}1f`} stroke={s.color} strokeWidth={1.5} /> : null;
								})}
								{(days.length - 1 - i) % every === 0 && (
									<text x={PL + i * bw + bw / 2} y={Y0 + 21} textAnchor="middle">{dayLabel(day.date, { month: "short", day: "numeric" })}</text>
								)}
							</g>
						);
					})}
					<line x1={PL} x2={PR} y1={Y0} y2={Y0} stroke={on[0]?.color ?? "rgba(255,255,255,.1)"} strokeWidth={2} />
					<rect
						x={PL}
						y={TOP}
						width={Math.max(0, PR - PL)}
						height={Y0 - TOP}
						fill="transparent"
						onMouseMove={(e) => {
							const rc = e.currentTarget.getBoundingClientRect();
							const box = ref.current?.getBoundingClientRect();
							if (!box) return;
							const i = Math.min(days.length - 1, Math.max(0, Math.floor(((e.clientX - rc.left) / rc.width) * days.length)));
							setHover({ i, x: e.clientX - box.left, y: e.clientY - box.top });
						}}
						onMouseLeave={() => setHover(null)}
					/>
				</svg>
			)}
			{hover && d && (
				<div className="rwm-tip" style={{ left: hover.x + 180 > W ? hover.x - 170 : hover.x + 14, top: Math.max(0, hover.y - 90) }}>
					<b>{dayLabel(d.date, { weekday: "short", month: "short", day: "numeric" })}</b>
					{on.map((s) => (
						<div key={s.k} className="rwca-tip-row">
							<span><i className="rwm-dot" style={{ background: s.color }} />{s.label}</span>
							<b>{fmtN(d[s.k])}</b>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function niceStep(v: number) {
	const p = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
	const m = v / p;
	return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

function CallRow({ c, open, onToggle }: { c: CallItem; open: boolean; onToggle: () => void }) {
	let args = c.args;
	try {
		if (args) args = JSON.stringify(JSON.parse(args), null, 2);
	} catch {}
	return (
		<div className={cx("rwws-al-ev rwca-ev", c.ok ? (c.write ? "k-write" : "k-read") : "k-err")}>
			<button type="button" className="rwca-ev-btn" aria-expanded={open} onClick={onToggle}>
				<span className="ts">
					{fmtTs(c.createdAt)} <span className="muted">· {fmtN(c.durationMs)} ms · {c.from}</span>
				</span>
				<span className="ln">
					<span className="ev mono">{c.name}</span>
					{c.project && (
						<>
							<span>on</span>
							<span className="pj">{c.project}</span>
						</>
					)}
					{c.service && (
						<>
							<span>/</span>
							<span className="sv"><Box className="lucide" />{c.service}</span>
						</>
					)}
					{!c.ok && <span className="rwca-fail">· failed</span>}
				</span>
			</button>
			{open && (
				<div className="rwca-x">
					<div>
						<div className="l">Arguments</div>
						<pre>{args || "None"}</pre>
					</div>
					<div>
						<div className="l">Result</div>
						<pre className={cx(!c.ok && "err")}>{c.result || (c.ok ? "OK" : "Failed")}</pre>
					</div>
				</div>
			)}
		</div>
	);
}

export function ConnectedAppPage({ slug }: { slug: string }) {
	const utils = api.useUtils();
	const act = useAct();
	const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
	const [days, setDays] = useState(7);
	const [hidden, setHidden] = useState<Set<SeriesKey>>(new Set());
	const [filter, setFilter] = useState<Filter>("all");
	const [offset, setOffset] = useState(0);
	const [open, setOpen] = useState<string | null>(null);
	const [confirm, setConfirm] = useState(false);
	const q = api.connectedApps.get.useQuery({ slug, days, tz }, { refetchInterval: REFRESH_MS, placeholderData: (p) => p, retry: false });
	const calls = api.connectedApps.calls.useQuery({ slug, filter, offset, limit: PAGE }, { refetchInterval: REFRESH_MS, placeholderData: (p) => p, retry: false });
	const revoke = api.connectedApps.revokeSession.useMutation();
	const disconnect = api.connectedApps.disconnect.useMutation();
	const reconnect = api.connectedApps.reconnect.useMutation();
	const refresh = () => utils.connectedApps.invalidate();

	const back = (
		<Link className="rwca-back" href={BASE}>
			<ArrowLeft className="lucide" />
			Connected apps
		</Link>
	);
	if (q.isError) {
		return (
			<>
				{back}
				<div className="rwac-empty-dash">{q.error.data?.code === "NOT_FOUND" ? "This app has not used your account, or it was removed." : "This app could not be loaded. Try again in a moment."}</div>
			</>
		);
	}
	const a = q.data;
	if (!a) {
		return (
			<>
				{back}
				<div className="skeleton" style={{ height: 64 }} />
			</>
		);
	}
	const t = a.totals;
	const rangeLabel = RANGES.find(([d]) => d === days)?.[1];
	const toolMax = a.tools[0]?.count || 1;
	const n = a.sessions.length;
	const total = calls.data?.total ?? 0;

	const doDisconnect = async () => {
		const ok = await act(() => disconnect.mutateAsync({ slug }), `${a.name} disconnected`);
		if (ok === undefined) return;
		setConfirm(false);
		await refresh();
	};

	return (
		<>
			{back}
			<div className="rwca-head">
				<span className="rwac-ico-box rwca-ico"><AppLogo app={a} size={30} /></span>
				<div className="rwca-title">
					<h1>{a.name}</h1>
					{a.live && !a.blocked && <span className="dot green" aria-label="Active in the last 15 minutes" />}
					{a.blocked && <span className="rwca-tag">Disconnected</span>}
				</div>
				{a.blocked ? (
					<button type="button" className="btn primary rwca-hbtn" disabled={reconnect.isPending} onClick={() => act(async () => { await reconnect.mutateAsync({ slug }); await refresh(); }, `${a.name} can connect again`)}>
						Reconnect
					</button>
				) : (
					<button type="button" className="btn danger-outline rwca-hbtn" onClick={() => setConfirm(true)}>Disconnect</button>
				)}
			</div>

			<div className="rwca-bar">
				<h2 className="rwac-h2">Usage</h2>
				<Menu label="Time range" triggerClassName="rwm-range" align="right" width={200} trigger={<><Clock className="lucide" /><span>{rangeLabel}</span><ChevronDown className="lucide" /></>}>
					{RANGES.map(([d, l]) => (
						<button key={d} type="button" className={cx("mi", d === days && "sel")} onClick={() => setDays(d)}>{l}</button>
					))}
				</Menu>
			</div>
			<div className="rwsv-tiles rwca-tiles">
				<div className="rwsv-tile"><div className="l">Calls</div><div className="v">{fmtN(t.calls)}</div></div>
				<div className="rwsv-tile"><div className="l">Changes</div><div className="v">{fmtN(t.writes)}<small>{pct(t.writes, t.calls)}</small></div></div>
				<div className="rwsv-tile"><div className="l">Errors</div><div className={cx("v", t.errors > 0 && "red")}>{fmtN(t.errors)}<small>{pct(t.errors, t.calls)}</small></div></div>
				<div className="rwsv-tile"><div className="l">Last call</div><div className="v">{a.lastCall ? agoShort(a.lastCall) : "Never"}</div></div>
			</div>

			<div className="rwm-card rwca-card">
				<div className="rwm-card-h">
					<h3>Calls</h3>
					<div className="rwm-leg" style={{ marginRight: 0 }}>
						{SERIES.map((s) => {
							const shown = !hidden.has(s.k);
							return (
								<button
									key={s.k}
									type="button"
									className={cx(shown && "on")}
									aria-pressed={shown}
									onClick={() =>
										setHidden((cur) => {
											const next = new Set(cur);
											next.has(s.k) ? next.delete(s.k) : next.add(s.k);
											return next.size === SERIES.length ? cur : next;
										})
									}
								>
									<i style={shown ? { background: s.color, borderColor: s.color } : undefined} />
									{s.label}
								</button>
							);
						})}
					</div>
				</div>
				<UsageChart days={a.days} hidden={hidden} />
			</div>

			<div className="rwca-two">
				<div className="rwm-card rwca-card">
					<div className="rwm-card-h"><h3>Top tools</h3><span className="rwca-aside">{rangeLabel}</span></div>
					{a.tools.length ? (
						<div className="rwca-tools">
							{a.tools.map((tool) => (
								<div key={tool.name}>
									<div className="top"><span className="mono">{tool.name}</span><span>{fmtN(tool.count)}</span></div>
									<div className="rwsv-bar"><i style={{ width: `${(tool.count / toolMax) * 100}%`, background: tool.write ? "#C9A33A" : "#5E8EED" }} /></div>
								</div>
							))}
						</div>
					) : (
						<p className="rwca-empty">No calls in this range</p>
					)}
				</div>
				<div className="rwm-card rwca-card">
					<div className="rwm-card-h"><h3>{a.kind === "oauth" ? "Sessions" : "Token"}</h3>{n > 0 && <span className="rwca-aside">{n} active</span>}</div>
					{a.kind === "key" ? (
						<p className="rwca-empty">
							{a.token?.start ? <span className="mono">{a.token.start}… · </span> : null}
							Created {a.token ? ago(a.token.createdAt) : ""}
							{a.token?.expiresAt ? ` · Expires ${new Date(a.token.expiresAt).toLocaleDateString("en-US")}` : " · Never expires"}
						</p>
					) : a.blocked ? (
						<p className="rwca-empty">Disconnected: Skyline refuses every token of this app until you reconnect it.</p>
					) : n ? (
						a.sessions.map((s) => (
							<div key={s.id} className="rwca-ses">
								<span className="rwca-ses-ico">{s.web ? <Globe className="lucide" /> : <Laptop className="lucide" />}</span>
								<div className="g">
									<div className="n"><span className="lbl" title={s.label}>{s.label}</span>{s.live && <span className="dot green" />}</div>
									<div className="d">{s.ip ?? "Unknown address"} · Last seen {ago(s.lastSeenAt)}</div>
									<div className="d">Signed in {ago(s.firstSeenAt)} · Expires {new Date(s.expiresAt).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
								</div>
								<button type="button" className="btn sm danger-outline" disabled={revoke.isPending} onClick={() => act(async () => { await revoke.mutateAsync({ sessionId: s.id }); await refresh(); }, "Session revoked")}>
									Revoke
								</button>
							</div>
						))
					) : (
						<p className="rwca-empty">No active session. The app signs in again on its next call.</p>
					)}
				</div>
			</div>

			<div className="rwca-bar" style={{ marginTop: 56 }}>
				<h2 className="rwac-h2">Activity</h2>
				<Menu label="Events" triggerClassName="rwws-al-f" align="right" width={200} trigger={<>Events{filter !== "all" && <b>{FILTERS.find(([f]) => f === filter)?.[1]}</b>}</>}>
					{FILTERS.map(([f, l]) => (
						<button key={f} type="button" className={cx("mi", f === filter && "sel")} onClick={() => { setFilter(f); setOffset(0); setOpen(null); }}>
							{l}
							{f === filter && <Check className="lucide" style={{ marginLeft: "auto", width: 14, height: 14 }} />}
						</button>
					))}
				</Menu>
			</div>
			<p className="rwac-desc" style={{ marginTop: -4 }}>Every call, reads included, for the last 30 days. Changes also show up in Workspace → Audit logs.</p>
			<div className="rwws-al-list rwca-events">
				{calls.data?.items.length ? (
					calls.data.items.map((c) => <CallRow key={c.id} c={c} open={open === c.id} onToggle={() => setOpen((o) => (o === c.id ? null : c.id))} />)
				) : (
					<div className="rwws-dash rwws-al-empty">{calls.isLoading ? "Loading…" : "No calls yet"}</div>
				)}
			</div>
			<div className="rwws-al-pg">
				<button type="button" disabled={offset + PAGE >= total} onClick={() => { setOffset((o) => o + PAGE); setOpen(null); }}><ArrowLeft className="lucide" />Older</button>
				<button type="button" disabled={offset === 0} onClick={() => { setOffset((o) => Math.max(0, o - PAGE)); setOpen(null); }}>Newer<ArrowRight className="lucide" /></button>
			</div>

			{!a.blocked && (
				<div className="rwca-dz">
					<div className="grow">
						<b>Disconnect {a.name}</b>
						<p>
							{a.kind === "key"
								? "Deletes the API token. Scripts that use it will get 401."
								: `${n === 0 ? "Blocks it now" : n === 1 ? "Ends its session now" : `Ends all ${plural(n, "session")} now`}; it can be reconnected later from this page.`}
						</p>
					</div>
					<button type="button" className="btn danger" onClick={() => setConfirm(true)}>Disconnect</button>
				</div>
			)}

			<Dialog open={confirm} onClose={() => setConfirm(false)}>
				<DialogHead title={`Disconnect ${a.name}`} danger onClose={() => setConfirm(false)} />
				<div className="dialog-body">
					<p style={{ margin: 0 }}>
						{a.kind === "oauth" ? (
							<>Skyline will refuse every token of <b>{a.name}</b>, including the ones it gets by refreshing, until you reconnect it here. {n > 0 && <>Its {plural(n, "active session")} {n === 1 ? "ends" : "end"} now.</>}</>
						) : (
							<>This deletes the API token <b>{a.note?.replace(/^Token /, "") ?? a.name}</b>. Scripts that use it will get 401. This cannot be undone.</>
						)}
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setConfirm(false)}>Cancel</button>
					<button type="button" className="btn danger" disabled={disconnect.isPending} onClick={() => void doDisconnect()}>
						{disconnect.isPending ? "Disconnecting…" : "Disconnect"}
					</button>
				</div>
			</Dialog>
		</>
	);
}
