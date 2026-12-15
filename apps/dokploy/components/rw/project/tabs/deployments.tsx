import {
	ChevronDown,
	CircleCheck,
	CirclePause,
	CircleStop,
	Container,
	Copy,
	EllipsisVertical,
	EyeOff,
	GitBranch,
	Github,
	Globe,
	History,
	ListX,
	MapPin,
	OctagonX,
	Play,
	RefreshCw,
	RotateCcw,
	ScrollText,
	X,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, canStop, cx, gitProviderLabel, isDatabase } from "../../lib";
import { Avatar, useMe } from "../../shell";
import { Menu } from "../../ui";
import { useProject } from "../context";
import { useStopDeployment } from "../deploy-control";
import { useServiceActions, useServiceDetail } from "../service-data";
import { StoppedNote, useServicePower } from "../service-power";
import type { TabProps } from ".";

type Dep = { deploymentId: string; title: string; description?: string | null; status: string | null; createdAt: string };

const BADGE: Record<string, [string, string]> = {
	done: ["active", "Active"],
	running: ["building", "Deploying"],
	error: ["failed", "Failed"],
	idle: ["removed", "Queued"],
	cancelled: ["removed", "Cancelled"],
};

export function DeploymentsTab({ service: s }: TabProps) {
	const { go, href } = useProject();
	const me = useMe();
	const detail = useServiceDetail(s.type, s.id);
	const actions = useServiceActions(s.type);
	const appDeps = api.deployment.all.useQuery({ applicationId: s.id }, { enabled: s.type === "application", refetchInterval: 4000 });
	const compDeps = api.deployment.allByCompose.useQuery({ composeId: s.id }, { enabled: s.type === "compose", refetchInterval: 4000 });
	const rollback = api.rollback.rollback.useMutation();
	const stop = useStopDeployment();
	const power = useServicePower();
	const stopped = s.status === "stopped";
	const built = s.type === "application" || s.type === "compose";
	const svc = { type: s.type as "application" | "compose", id: s.id };
	const queue = api.rw.deployQueue.useQuery(svc, { enabled: built, refetchInterval: 4000 });
	const removeQueued = api.rw.removeQueuedDeploy.useMutation({ onSettled: () => queue.refetch() });
	const clearQueue = api.rw.clearDeployQueue.useMutation({ onSettled: () => queue.refetch() });
	const queued = queue.data?.waiting ?? [];
	const [expanded, setExpanded] = useState(false);
	const deps = ((s.type === "application" ? appDeps.data : s.type === "compose" ? compDeps.data : []) ?? []) as Dep[];
	const sorted = [...deps].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
	const activeIdx = sorted.findIndex((d) => d.status === "done");
	// newer builds (queued, deploying, failed) stay above the active one
	const topCount = activeIdx >= 0 ? activeIdx + 1 : Math.min(1, sorted.length);
	const dom = s.domains[0];
	const src = s.source as Record<string, string | null | undefined>;
	const gitLabel = gitProviderLabel(src.kind);
	const viaGit = !!gitLabel;
	const srcIcon = src.kind === "github" ? <Github className="lucide" /> : viaGit ? <GitBranch className="lucide" /> : <Container className="lucide" />;

	const act = async (label: string, fn: () => Promise<unknown>) => {
		try {
			await fn();
			toast.success(label);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const openLogs = (d: Dep, dtab = "deploy") => go(`/service/${s.type}/${s.id}/deployments`, { deployment: d.deploymentId, dtab });

	const line1 = (d: Dep) => (viaGit ? d.title.split("\n")[0] : s.type === "compose" ? `${s.name} · docker-compose.yml` : src.image ?? d.title);
	const line2 = (d: Dep) => {
		const commit = d.description?.match(/Commit: ([0-9a-f]{7})/)?.[1];
		return (
			<>
				{ago(d.createdAt)} via {gitLabel ?? (s.type === "compose" ? "Docker Compose" : "Docker")}
				{commit && <> · <span className="mono" style={{ fontSize: 12 }}>{commit}</span></>}
			</>
		);
	};

	const card = (d: Dep, i: number) => {
		const isStopped = stopped && i === activeIdx;
		const isActive = i === activeIdx && !isStopped;
		const [cls, label] = isStopped ? ["neutral", "Stopped"] : isActive ? BADGE.done! : d.status === "done" ? ["removed", "Removed"] : BADGE[d.status ?? "idle"] ?? BADGE.idle!;
		return (
			<div key={d.deploymentId} className={cx("deploy", isActive ? "active" : "removed", isActive && expanded && "expanded")}>
				<div className="deploy-main" style={{ cursor: "pointer" }} onClick={(e) => { if (!(e.target as HTMLElement).closest("a,button")) openLogs(d, isActive ? "deploy" : "details"); }}>
					<span className={cx("badge", cls)}>{label}</span>
					<span className="deploy-avatar">
						<Avatar image={me.image} initial={me.initial} />
						<span className="src">{srcIcon}</span>
					</span>
					<span className="deploy-text"><div className="t1">{line1(d)}</div><div className="t2">{line2(d)}</div></span>
					{isActive && <button type="button" className="btn green-outline" onClick={() => openLogs(d)}>View logs</button>}
					<Menu label="Deployment actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
						<button type="button" className="mi" onClick={() => openLogs(d)}><ScrollText className="lucide" />View logs</button>
						{isActive ? (
							<>
								<button type="button" className="mi" onClick={() => act(`Restarting ${s.name}`, () => actions.call(s.type === "application" ? "reload" : "redeploy", s.id, { appName: detail.data?.appName }))}><RotateCcw className="lucide" />Restart</button>
								<button type="button" className="mi" onClick={() => act(`Redeploying ${s.name}`, () => actions.call("redeploy", s.id))}><RefreshCw className="lucide" />Redeploy</button>
								<button type="button" className="mi" onClick={() => power.askStop(s)}><CirclePause className="lucide" />Stop</button>
							</>
						) : isStopped ? (
							<>
								<button type="button" className="mi" onClick={() => void power.start(s)}><Play className="lucide" />Start</button>
								<button type="button" className="mi" onClick={() => act(`Redeploying ${s.name}`, () => actions.call("redeploy", s.id))}><RefreshCw className="lucide" />Redeploy</button>
							</>
						) : d.status === "running" ? (
							<>
								<button type="button" className="mi" onClick={() => stop(d.deploymentId, "cancel")}><CircleStop className="lucide" />Cancel deployment</button>
								<button type="button" className="mi danger" onClick={() => stop(d.deploymentId, "kill")}><OctagonX className="lucide" />Kill build</button>
							</>
						) : (
							<>
								{s.type === "application" && d.status === "done" && (
									<button type="button" className="mi" onClick={() => act("Rolling back", () => rollback.mutateAsync({ rollbackId: (d as unknown as { rollbackId?: string }).rollbackId ?? d.deploymentId }))}><History className="lucide" />Rollback</button>
								)}
								<button type="button" className="mi" onClick={() => act(`Redeploying ${s.name}`, () => actions.call("redeploy", s.id))}><RefreshCw className="lucide" />Redeploy</button>
							</>
						)}
					</Menu>
				</div>
				{isActive && (
					<>
						<button type="button" className="deploy-status" onClick={() => setExpanded((v) => !v)}>
							<CircleCheck className="lucide" />Deployment successful<ChevronDown className="lucide chev" />
						</button>
						<div className="deploy-steps">
							<div className="deploy-steps-in">
								{["Initialization", "Build", "Deploy", "Post-deploy"].map((x) => (
									<div key={x} className="deploy-step"><CircleCheck className="lucide" /><span>{x}</span></div>
								))}
							</div>
						</div>
					</>
				)}
			</div>
		);
	};

	const loading = (s.type === "application" && appDeps.isLoading) || (s.type === "compose" && compDeps.isLoading);
	return (
		<>
			<StoppedNote s={s} />
			<div className="info-row">
				{dom ? (
					<a className="lit" href={`${dom.https ? "https" : "http"}://${dom.host}`} target="_blank" rel="noreferrer"><Globe className="lucide" />{dom.host}</a>
				) : (
					<a href={href(`/service/${s.type}/${s.id}/settings`)} onClick={(e) => { e.preventDefault(); go(`/service/${s.type}/${s.id}/settings`); }}><EyeOff className="lucide" />Unexposed service</a>
				)}
				<span className="spacer" />
				<span className="row" style={{ gap: 8 }}><MapPin className="lucide" />{detail.data?.server?.name ?? "Skyline server"}</span>
				<span className="row" style={{ gap: 8 }}><Copy className="lucide" />{s.replicas} Replica{s.replicas > 1 ? "s" : ""}</span>
			</div>

			{isDatabase(s.type) && (
				<div className={cx("deploy", s.status === "done" ? "active" : "removed")}>
					<div className="deploy-main">
						<span className={cx("badge", s.status === "done" ? "active" : s.status === "running" ? "building" : s.status === "error" ? "failed" : "removed")}>
							{s.status === "done" ? "Active" : s.status === "running" ? "Deploying" : s.status === "error" ? "Failed" : stopped ? "Stopped" : "Offline"}
						</span>
						<span className="deploy-avatar"><Avatar image={me.image} initial={me.initial} /><span className="src"><Container className="lucide" /></span></span>
						<span className="deploy-text"><div className="t1">{detail.data?.dockerImage ?? s.type}</div><div className="t2">{ago(s.createdAt)} via Docker</div></span>
						<Menu label="Deployment actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
							{stopped ? (
								<button type="button" className="mi" onClick={() => void power.start(s)}><Play className="lucide" />Start</button>
							) : (
								<button type="button" className="mi" onClick={() => act(`Restarting ${s.name}`, () => actions.call("reload", s.id, { appName: detail.data?.appName }))}><RotateCcw className="lucide" />Restart</button>
							)}
							<button type="button" className="mi" onClick={() => act(`Redeploying ${s.name}`, () => actions.call("deploy", s.id))}><RefreshCw className="lucide" />Redeploy</button>
							{canStop(s) && <button type="button" className="mi" onClick={() => power.askStop(s)}><CirclePause className="lucide" />Stop</button>}
						</Menu>
					</div>
				</div>
			)}

			{queued.map((q) => (
				<div key={q.jobId} className="deploy removed">
					<div className="deploy-main">
						<span className="badge removed">Queued</span>
						<span className="deploy-avatar">
							<Avatar image={me.image} initial={me.initial} />
							<span className="src">{srcIcon}</span>
						</span>
						<span className="deploy-text">
							<div className="t1">{q.title}</div>
							<div className="t2">queued {ago(q.queuedAt)} · {q.ahead ? `waiting for ${q.ahead} deploy${q.ahead > 1 ? "s" : ""} ahead` : "starts next"}</div>
						</span>
						<Menu label="Queued deploy actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={220}>
							<button type="button" className="mi danger" onClick={() => act("Removed from the queue", () => removeQueued.mutateAsync({ ...svc, jobId: q.jobId }))}><X className="lucide" />Remove from queue</button>
							{queued.length > 1 && (
								<button type="button" className="mi danger" onClick={() => act(`Cleared ${queued.length} queued deploys`, () => clearQueue.mutateAsync(svc))}><ListX className="lucide" />Clear queue</button>
							)}
						</Menu>
					</div>
				</div>
			))}
			{loading && <div className="skeleton" style={{ height: 126 }} />}
			{!isDatabase(s.type) && !loading && !sorted.length && !queued.length && (
				<div className="empty">
					<p style={{ margin: "0 0 12px" }}>No deployments yet</p>
					<button type="button" className="btn primary" onClick={() => act(`Deploying ${s.name}`, () => actions.call("deploy", s.id))}>Deploy</button>
				</div>
			)}
			{sorted.slice(0, topCount).map((d, i) => card(d, i))}
			{sorted.length > topCount && <div className="history-label">History</div>}
			{sorted.slice(topCount).map((d, i) => card(d, i + topCount))}
		</>
	);
}
