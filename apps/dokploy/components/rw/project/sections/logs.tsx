import { CalendarDays, Clock, ExternalLink, Pause, Play } from "lucide-react";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/utils/api";
import { cx } from "../../lib";
import { Menu } from "../../ui";
import { useProject } from "../context";
import {
	type DockerTarget,
	fmtHm,
	fmtTs,
	LogEmpty,
	LogOptions,
	LogSearch,
	LogTable,
	type StoredSource,
	useDockerLogs,
	useLogView,
	useStoredLogs,
} from "../log-viewer";

const RANGES: [string, number][] = [
	["5 min", 5],
	["15 min", 15],
	["30 min", 30],
	["1 hour", 60],
	["3 hour", 180],
	["6 hour", 360],
	["1 day", 1440],
	["7 day", 10080],
	["30 day", 43200],
];
const BUCKETS = 90;
const MIN = 60e3;
const ctrName = (s: { type: string; appName: string }, name: string) =>
	s.type === "compose" ? name.replace(new RegExp(`^${s.appName}[-_]`), "").replace(/[-.]\d+(\.\w+)?$/, "") : undefined;

/** "15m ago", "2 hours ago", "yesterday 3pm", "now", or anything Date can parse. */
function parseWhen(input: string, now: number): number | null {
	const s = input.trim().toLowerCase();
	if (!s) return null;
	if (s === "now") return now;
	const rel = s.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|weeks?)\s*(ago)?$/);
	if (rel) {
		const unit = rel[2]![0] === "m" ? 60e3 : rel[2]![0] === "h" ? 3600e3 : rel[2]![0] === "d" ? 86400e3 : 7 * 86400e3;
		return now - Number(rel[1]) * unit;
	}
	const day = s.match(/^(today|yesterday)(?:\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?$/);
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

const rangeLabel = (mins: number) => RANGES.find(([, m]) => m === mins)?.[0] ?? (mins >= 1440 ? `${Math.round(mins / 1440)} day` : mins >= 60 ? `${Math.round(mins / 60)} hour` : `${mins} min`);

const SEARCH_TAGS: [string, string][] = [["@service", "Filter by service"], ["@level", "Filter by severity"], ["@deployment", "Filter by deploy"], ["@replica", "Filter by replica"]];

export function LogsSection() {
	const router = useRouter();
	return <LogExplorer initialQuery={typeof router.query.q === "string" ? router.query.q : ""} />;
}

/** The environment's Log Explorer, or with `scope` the same view limited to one service (its pane's Logs tab). */
export function LogExplorer({ scope, initialQuery = "" }: { scope?: { id: string; name: string }; initialQuery?: string }) {
	const { environmentId, projectId, projectName, services, go } = useProject();
	const [mins, setMins] = useState(15);
	const [until, setUntil] = useState<number | null>(null);
	const [live, setLive] = useState(true);
	const [clock, setClock] = useState(() => Date.now());
	const [fromText, setFromText] = useState("15m ago");
	const [untilText, setUntilText] = useState("");
	const src = api.rw.logSources.useQuery({ environmentId: environmentId ?? "", serviceId: scope?.id }, { enabled: !!environmentId, refetchInterval: 20000 });

	const following = live && until == null;
	useEffect(() => {
		if (!following) return;
		setClock(Date.now());
		const t = setInterval(() => setClock(Date.now()), 5000);
		return () => clearInterval(t);
	}, [following]);

	const depOf = useMemo(() => {
		const m = new Map<string, string | undefined>();
		for (const s of services) m.set(s.id, s.lastDeployment?.deploymentId?.slice(0, 8));
		return m;
	}, [services]);
	const targets = useMemo<DockerTarget[]>(
		() =>
			(src.data ?? []).flatMap((s) =>
				s.containers
					.filter((c) => c.state === "running" || c.state === "restarting")
					.slice(0, s.type === "compose" ? 8 : 4)
					.map((c) => ({
						containerId: c.containerId,
						serverId: s.serverId,
						serviceId: s.id,
						svc: s.name,
						dep: depOf.get(s.id),
						rep: c.name,
						ctr: ctrName(s, c.name),
					})),
			),
		[src.data, depOf],
	);
	const end = until ?? clock;
	const start = end - mins * 60e3;
	// docker only accepts a relative --since; ask for the whole window up to now and cut the tail client side.
	// Derived from the range only, so the 5s clock tick does not reopen the sockets.
	const since = useMemo(() => `${until == null ? mins + 1 : Math.ceil((Date.now() - (until - mins * 60e3)) / 60e3) + 1}m`, [mins, until]);
	const { lines: dockerLines, loading } = useDockerLogs(targets, { tail: 2000, since, paused: !live });
	// Docker only holds what its log files still contain; anything older in the range comes from Skyline's log store.
	const oldest = dockerLines[0]?.t;
	const needOlder = !src.isLoading && !loading && (oldest === undefined || oldest > start + 1000);
	const sources = useMemo<StoredSource[]>(
		() =>
			(src.data ?? []).slice(0, 30).map((s) => ({
				type: s.type,
				id: s.id,
				svc: s.name,
				dep: depOf.get(s.id),
				ctrOf: (short: string) => {
					const name = s.containers.find((c) => c.containerId.startsWith(short))?.name;
					return { rep: name, ctr: name ? ctrName(s, name) : undefined };
				},
			})),
		[src.data, depOf],
	);
	const older = useStoredLogs(sources, {
		from: Math.floor(start / MIN) * MIN,
		to: Math.ceil(Math.min(end, oldest ?? end) / MIN) * MIN,
		limit: 2000,
		enabled: needOlder && sources.length > 0,
	});
	const olderLines = useMemo(() => (needOlder ? older.lines.filter((l) => oldest === undefined || l.t < oldest) : []), [older.lines, oldest, needOlder]);
	const lines = useMemo(() => (olderLines.length ? [...olderLines, ...dockerLines] : dockerLines), [olderLines, dockerLines]);
	const inRange = useMemo(() => lines.filter((l) => l.t >= start && l.t <= end + 1000), [lines, start, end]);
	const lv = useLogView(inRange, { level: true, data: true, attrs: true, json: false, wrap: true, svc: !scope, dep: false, rep: false }, initialQuery);
	useEffect(() => {
		if (initialQuery) lv.setQuery(initialQuery);
	}, [initialQuery, lv.setQuery]);

	const hist = useMemo(() => {
		const b = Array.from({ length: BUCKETS }, () => [0, 0] as [number, number]);
		const span = Math.max(1, end - start);
		for (const l of lv.shown) {
			const k = Math.min(BUCKETS - 1, Math.max(0, Math.floor(((l.t - start) / span) * BUCKETS)));
			b[k]![0]++;
			if (l.level === "error") b[k]![1]++;
		}
		return { b, mx: Math.max(4, ...b.map((x) => x[0])) };
	}, [lv.shown, start, end]);
	const axis = (t: number) => (mins >= 1440 ? fmtTs(t).slice(5, 16) : fmtHm(t));

	const pickRange = (m: number, label: string) => {
		setMins(m);
		setUntil(null);
		setUntilText("");
		setFromText(`${label.replace(/ (min|hour|day)$/, (_, u: string) => ({ min: "m", hour: "h", day: "d" })[u as "min" | "hour" | "day"])} ago`);
		setClock(Date.now());
	};
	const applyCustom = () => {
		const now = Date.now();
		const u = untilText.trim() ? parseWhen(untilText, now) : null;
		const f = parseWhen(fromText, now);
		const e = u ?? now;
		if (f != null && f < e) setMins(Math.max(1, Math.round((e - f) / 60e3)));
		setUntil(u != null && u < now - 30e3 ? u : null);
		setClock(now);
	};
	const meta = (l: { svc?: string }) => {
		const s = src.data?.find((x) => x.name === l.svc);
		return { deploymentId: s ? services.find((c) => c.id === s.id)?.lastDeployment?.deploymentId : undefined, serviceId: s?.id, serviceName: s?.appName, projectId, environmentId };
	};
	const noTargets = !src.isLoading && !targets.length;
	const historyBusy = needOlder && older.loading;
	const tags = scope ? SEARCH_TAGS.filter(([t]) => t !== "@service") : SEARCH_TAGS;
	const emptyText = noTargets
		? scope
			? `This service has no running container and logged nothing in the last ${rangeLabel(mins)}.`
			: "Deploy a service in this environment to see its logs here."
		: `Nothing was logged in the last ${rangeLabel(mins)}.`;

	return (
		<div className="dpl-page">
			<div className="dpl-top">
				<div className="dpl-trow">
					<LogSearch lv={lv} tags={tags} chips={tags.map(([t]) => t)} />
					<LogOptions lv={lv} fileName={`${scope?.name || projectName || "project"}-logs`} />
					{scope && (
						<button
							type="button"
							className="dpl-btn"
							aria-label="Open in Log Explorer"
							title="Open in Log Explorer"
							onClick={() => go("/logs", { q: `@service:${/\s/.test(scope.name) ? `"${scope.name}"` : scope.name}` })}
						>
							<ExternalLink className="lucide" />
						</button>
					)}
					<Menu label="Time range" triggerClassName="dpl-range" className="dpl-rangepop" align="right" width={346} trigger={<><Clock className="lucide" /><span>{until ? `${fmtTs(start).slice(5, 16)} – ${fmtTs(until).slice(5, 16)}` : `Last ${rangeLabel(mins)}`}</span></>}>
						{(close) => (
							<>
								<div className="rl">Quick range</div>
								<div className="rg">
									{RANGES.map(([l, m]) => (
										<button key={m} type="button" className={cx(m === mins && until == null && "on")} onClick={() => { pickRange(m, l); close(); }}>{l}</button>
									))}
								</div>
								<label className="rl2" htmlFor="dpl-from">From</label>
								<div className="rin">
									<input id="dpl-from" value={fromText} placeholder="2 hours ago, yesterday 3pm, Dec 25 2023" onChange={(e) => setFromText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { applyCustom(); close(); } }} />
									<CalendarDays className="lucide" />
								</div>
								<label className="rl2" htmlFor="dpl-until">Until</label>
								<div className="rin">
									<input id="dpl-until" value={untilText} placeholder="1h ago, 2023-12-25, now" onChange={(e) => setUntilText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { applyCustom(); close(); } }} />
									<CalendarDays className="lucide" />
								</div>
							</>
						)}
					</Menu>
					<button
						type="button"
						className={cx("dpl-live", !live && "paused")}
						aria-label={live ? "Pause live updates" : "Resume live updates"}
						title={live ? "Pause live updates" : "Resume live updates"}
						onClick={() => setLive((v) => !v)}
					>
						{live ? <Pause className="lucide" /> : <Play className="lucide" />}
					</button>
				</div>
				<div className="dpl-hist">
					{hist.b.map(([n, e], k) =>
						n ? (
							<span key={k} style={{ height: Math.max(4, Math.round((n / hist.mx) * 31)) }} title={`${n} log${n > 1 ? "s" : ""} · ${fmtTs(start + ((end - start) * k) / BUCKETS)}`}>
								{e > 0 && <i style={{ height: Math.max(3, Math.round((e / hist.mx) * 31)) }} />}
							</span>
						) : (
							<span key={k} className="z" />
						),
					)}
				</div>
				<div className="dpl-axis">
					<span>{axis(start)}</span>
					{olderLines.length > 0 && <span>{olderLines.length} older {olderLines.length === 1 ? "line" : "lines"} from Skyline&apos;s log store</span>}
					{older.error && needOlder && <span>Log store: {older.error}</span>}
					<span>{axis(end)}</span>
				</div>
			</div>
			<LogTable
				lv={lv}
				tagCols={scope ? [["dep", "Deployment"], ["rep", "Replica"]] : [["svc", "Service"], ["dep", "Deployment"], ["rep", "Replica"]]}
				start={start}
				meta={meta}
				loading={src.isLoading || (loading && !noTargets) || historyBusy}
				empty={
					<LogEmpty title={noTargets ? (scope ? "Not running" : "No running services") : "No logs in this range"}>
						<p>{emptyText}</p>
					</LogEmpty>
				}
			/>
		</div>
	);
}
