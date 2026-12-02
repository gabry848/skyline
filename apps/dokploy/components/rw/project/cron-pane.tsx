import { Check, ChevronDown, CircleCheckBig, CircleX, Clock, LoaderCircle, Play, SquareTerminal, X } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "@/utils/api";
import { cx, fmtDate, type ServiceType } from "../lib";
import { Menu, Tabs } from "../ui";
import { useProject } from "./context";
import { fmtMin, LogEmpty, LogOptions, LogSearch, LogTable, tzGmt, useBuildLog, useLogView } from "./log-viewer";
import { fmtSeconds, runSeconds, type Sched, type SchedRun, useRunNow } from "./tabs/settings/deploy";

export type CronTab = "details" | "logs";

const TABS: { key: CronTab; label: string }[] = [
	{ key: "details", label: "Details" },
	{ key: "logs", label: "Logs" },
];

const startOf = (d: SchedRun) => Date.parse(d.startedAt ?? d.createdAt);
const dotOf = (d: SchedRun) => (d.status === "error" ? "red" : d.status === "running" ? "blue" : "green");
const BADGE: Record<string, [string, string]> = { error: ["failed", "Failed"], running: ["building", "Running"], done: ["", "Succeeded"] };
const badgeOf = (d: SchedRun) => BADGE[d.status ?? "done"] ?? ["", "Succeeded"];

/* A cron schedule's runs, in the same stacked pane as a deployment: each run is a deployment of the service. */
export function CronRunsPane({ type, id, scheduleId, runId, tab }: { type: ServiceType; id: string; scheduleId: string; runId?: string; tab: CronTab }) {
	const { route, go, findService } = useProject();
	const s = findService(type, id);
	const serviceTab = route.pane.kind === "service" ? route.pane.tab : "settings";
	const back = `/service/${type}/${id}/${serviceTab}`;
	const close = () => go(back);
	const list = api.schedule.list.useQuery(
		{ id, scheduleType: type === "compose" ? "compose" : "application" },
		{ refetchInterval: (q) => ((q.state.data as Sched[] | undefined)?.some((r) => r.deployments?.[0]?.status === "running") ? 2000 : 15000) },
	);
	const r = (list.data as Sched[] | undefined)?.find((x) => x.scheduleId === scheduleId);
	const head = (body: ReactNode) => (
		<div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
			{body}
		</div>
	);
	if (!r)
		return head(
			<>
				<header className="dp-head">
					<span className="dp-ico"><Clock className="lucide" /></span>
					<span className="dp-svc">{s?.name ?? "…"}</span>
					<span className="grow" />
					<button type="button" className="icon-btn" aria-label="Close" onClick={close}><X className="lucide" /></button>
				</header>
				<div className="dp-body">
					{list.isLoading ? <div className="dpd"><div className="skeleton" style={{ height: 44 }} /></div> : <LogEmpty title="Schedule not found"><p>This cron schedule no longer exists.</p></LogEmpty>}
				</div>
			</>,
		);
	const runs = (r.deployments ?? []).slice(0, 20);
	const sel = runs.find((d) => d.deploymentId === runId) ?? runs[0];
	const nav = (q: { run?: string; ctab?: CronTab }) => go(back, { cron: scheduleId, run: q.run ?? runId, ctab: q.ctab ?? tab });
	return head(<Pane r={r} name={s?.name ?? ""} runs={runs} sel={sel} tab={tab} back={back} onClose={close} onPick={(run) => nav({ run })} onTab={(ctab) => nav({ ctab })} />);
}

function Pane({
	r,
	name,
	runs,
	sel,
	tab,
	back,
	onClose,
	onPick,
	onTab,
}: {
	r: Sched;
	name: string;
	runs: SchedRun[];
	sel?: SchedRun;
	tab: CronTab;
	back: string;
	onClose: () => void;
	onPick: (run: string) => void;
	onTab: (t: CronTab) => void;
}) {
	const { href } = useProject();
	const { running, runNow } = useRunNow(r);
	const [cls, label] = sel ? badgeOf(sel) : ["", ""];
	return (
		<>
			<header className="dp-head">
				<span className="dp-ico"><Clock className="lucide rwcr-ico" /></span>
				<a className="dp-svc" href={href(back)} onClick={(e) => { e.preventDefault(); onClose(); }}>{name}</a>
				<span className="dp-slash">/</span>
				<span className="dp-id rwcr-id">{r.cronExpression}</span>
				{sel && <span className={cx("dp-badge", cls)}>{label}</span>}
				<span className="grow" />
				<button type="button" className="btn sm rwcr-run" disabled={running} onClick={() => { onPick(""); runNow(); }}>
					{running ? <LoaderCircle className="lucide rwx-spin" /> : <Play className="lucide" />}
					{running ? "Running…" : "Run now"}
				</button>
				{sel && <span className="dp-time">{fmtMin(startOf(sel))} {tzGmt()}</span>}
				<a className="icon-btn rwcr-close" href={href(back)} aria-label="Close" onClick={(e) => { e.preventDefault(); onClose(); }}>
					<X className="lucide" />
				</a>
			</header>
			<Tabs className="dp-tabs" small items={TABS} value={tab} onChange={onTab} layoutId="rw-cron-tab" />
			<div className="dp-body">
				{tab === "details" ? <Details r={r} sel={sel} name={name} /> : <Logs r={r} runs={runs} sel={sel} name={name} onPick={onPick} />}
			</div>
		</>
	);
}

function RunPicker({ runs, sel, name, onPick }: { runs: SchedRun[]; sel: SchedRun; name: string; onPick: (run: string) => void }) {
	return (
		<Menu
			label="Runs"
			triggerClassName="dpl-range rwcr-pick"
			className="rwcr-runs"
			width={320}
			trigger={
				<>
					<span className={cx("dot", dotOf(sel))} />
					{fmtDate(sel.createdAt)}
					<span className="muted">· {sel.status === "running" ? "running" : fmtSeconds(runSeconds(sel))}</span>
					<ChevronDown className="lucide" />
				</>
			}
		>
			{(close) => (
				<>
					<div className="mlabel">Recent runs</div>
					{runs.map((d) => (
						<button
							key={d.deploymentId}
							type="button"
							className={cx("mi", d.deploymentId === sel.deploymentId && "sel")}
							onClick={() => {
								onPick(d.deploymentId);
								close();
							}}
						>
							<span className={cx("dot", dotOf(d))} />
							{fmtDate(d.createdAt)}
							<span className="right">{d.status === "running" ? "running" : fmtSeconds(runSeconds(d))}</span>
							<Check className="lucide ck" />
						</button>
					))}
					<div className="rwcr-foot">Each run is kept as a deployment of {name}.</div>
				</>
			)}
		</Menu>
	);
}

function Logs({ r, runs, sel, name, onPick }: { r: Sched; runs: SchedRun[]; sel?: SchedRun; name: string; onPick: (run: string) => void }) {
	const start = sel ? startOf(sel) : 0;
	const serverId = r.application?.serverId ?? r.compose?.serverId ?? null;
	const b = useBuildLog(sel?.logPath, serverId, Number.isFinite(start) ? start : 0, { svc: name });
	const lv = useLogView(b.lines, { level: true, data: true, attrs: true, json: false, wrap: true });
	const file = `${name}-cron-${sel ? sel.deploymentId.slice(0, 8) : "none"}`;
	return (
		<>
			<div className="dpl-bar">
				{sel && <RunPicker runs={runs} sel={sel} name={name} onPick={onPick} />}
				<LogSearch lv={lv} placeholder="Search run logs" />
				<LogOptions lv={lv} fileName={file} />
			</div>
			{!sel ? (
				<div className="dpl-wrap" style={{ display: "flex" }}>
					<LogEmpty title="No runs yet"><p>Use Run now, or wait for the schedule to fire.</p></LogEmpty>
				</div>
			) : !b.loading && !b.lines.length ? (
				<div className="dpl-wrap" style={{ display: "flex" }}>
					<LogEmpty title="No output"><p>{sel.errorMessage ?? "This run printed nothing."}</p></LogEmpty>
				</div>
			) : (
				<LogTable lv={lv} start={Number.isFinite(start) ? start : undefined} loading={b.loading} />
			)}
		</>
	);
}

function Details({ r, sel, name }: { r: Sched; sel?: SchedRun; name: string }) {
	const item = (k: string, v: ReactNode) => (
		<div className="it" key={k}>
			<div className="k">{k}</div>
			<div className="v">{v}</div>
		</div>
	);
	const dur = sel ? fmtSeconds(runSeconds(sel)) : "";
	return (
		<div className="dpd">
			{sel ? (
				<div className={cx("dpd-status", sel.status === "error" ? "failed" : sel.status === "running" ? "building" : "")}>
					<div className="rwcr-status">
						{sel.status === "error" ? <CircleX className="lucide" /> : sel.status === "running" ? <LoaderCircle className="lucide rwx-spin" /> : <CircleCheckBig className="lucide" />}
						<span>{sel.status === "error" ? "Run failed" : sel.status === "running" ? "Running" : "Run succeeded"}</span>
						<span className="sub">{dur}</span>
					</div>
					{sel.status === "error" && sel.errorMessage && <div className="dpd-err">{sel.errorMessage}</div>}
				</div>
			) : (
				<div className="dpd-status removed"><div className="rwcr-status"><Clock className="lucide" /><span>Never run</span></div></div>
			)}
			<h3 className="cfg">Configuration</h3>
			<div className="dpd-cfg">
				<div className="dpd-card">
					<div className="ct"><span className="ci"><Clock className="lucide" /></span>Schedule</div>
					{item("Cron", <span className="mono">{r.cronExpression}</span>)}
					{item("Timezone", r.timezone ?? "Server time")}
					{item("Enabled", r.enabled ? "Yes" : "No, it only runs with Run now")}
				</div>
				<div className="dpd-card">
					<div className="ct"><span className="ci"><SquareTerminal className="lucide" /></span>Command</div>
					{item("Runs", <span className="mono">{r.command}</span>)}
					{item("Where", `Inside the running ${r.serviceName ?? name} container, with ${r.shellType}`)}
				</div>
			</div>
		</div>
	);
}
