import {
	Box,
	Check,
	ChevronDown,
	ChevronRight,
	CircleCheck,
	CircleMinus,
	CircleX,
	Cloud,
	Container,
	ExternalLink,
	Ellipsis,
	GitBranch,
	Github,
	Globe,
	LoaderCircle,
	X,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { cx, isDatabase, type ServiceType } from "../lib";
import { Avatar, useMe } from "../shell";
import { Dialog, DialogHead, Menu, Note, Tabs, useCopy } from "../ui";
import { ServiceIcon } from "./canvas";
import { useProject } from "./context";
import { useStopDeployment } from "./deploy-control";
import {
	type DockerTarget,
	ExportMenu,
	exportText,
	fmtMin,
	fmtTs,
	JumpButtons,
	LogEmpty,
	LogOptions,
	LogSearch,
	LogTable,
	tzGmt,
	tzShort,
	useBuildLog,
	useDockerLogs,
	useLogView,
	useStickyScroll,
} from "./log-viewer";
import { useServiceActions, useServiceDetail } from "./service-data";

const TABS = [
	{ key: "details", label: "Details" },
	{ key: "build", label: "Build Logs" },
	{ key: "deploy", label: "Deploy Logs" },
	{ key: "network", label: "Network Logs" },
] as const;
type DTab = (typeof TABS)[number]["key"];

type Dep = {
	deploymentId: string;
	title: string;
	description?: string | null;
	status: string | null;
	logPath: string;
	serverId?: string | null;
	buildServerId?: string | null;
	createdAt: string;
	startedAt?: string | null;
	finishedAt?: string | null;
	errorMessage?: string | null;
	rollback?: { rollbackId: string } | null;
};
type Detail = Record<string, any> | undefined;
type Phase = "active" | "removed" | "failed" | "building" | "queued" | "cancelled";

const BADGE: Record<Phase, [string, string]> = {
	active: ["", "Active"],
	removed: ["removed", "Removed"],
	failed: ["failed", "Failed"],
	building: ["building", "Deploying"],
	queued: ["removed", "Queued"],
	cancelled: ["removed", "Cancelled"],
};

const short = (id: string) => id.slice(0, 8);
const ms = (iso?: string | null) => (iso ? Date.parse(iso) : Number.NaN);
const commitOf = (d?: Dep) => d?.description?.match(/Commit:\s*([0-9a-f]{7,40})/i)?.[1];

function phaseOf(d: Dep | undefined, activeId: string | undefined, dbStatus?: string): Phase {
	if (!d) return dbStatus === "done" ? "active" : dbStatus === "error" ? "failed" : dbStatus === "running" ? "building" : "removed";
	if (d.deploymentId === activeId) return "active";
	if (d.status === "done") return "removed";
	if (d.status === "error") return "failed";
	if (d.status === "running") return "building";
	if (d.status === "cancelled") return "cancelled";
	return "queued";
}

function gitInfo(det: Detail) {
	if (!det) return null;
	const kind = det.sourceType as string | undefined;
	const pick = (k: string) => (det[`${kind}${k}`] as string | undefined) ?? undefined;
	if (kind === "github") return { kind, label: "GitHub", repo: det.owner && det.repository ? `${det.owner}/${det.repository}` : undefined, branch: det.branch as string | undefined };
	if (kind === "gitlab" || kind === "gitea" || kind === "bitbucket")
		return {
			kind,
			label: kind === "gitlab" ? "GitLab" : kind === "gitea" ? "Gitea" : "Bitbucket",
			repo: pick("Owner") && pick("Repository") ? `${pick("Owner")}/${pick("Repository")}` : undefined,
			branch: pick("Branch"),
		};
	if (kind === "git") return { kind, label: "Git", repo: det.customGitUrl as string | undefined, branch: det.customGitBranch as string | undefined };
	return null;
}

const BUILDER: Record<string, string> = {
	dockerfile: "Dockerfile",
	railpack: "Railpack",
	nixpacks: "Nixpacks",
	heroku_buildpacks: "Heroku Buildpacks",
	paketo_buildpacks: "Paketo Buildpacks",
	static: "Static",
};

function envKeys(env?: string | null) {
	return (env ?? "")
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith("#") && l.includes("="))
		.map((l) => l.slice(0, l.indexOf("=")).replace(/^export\s+/, "").trim());
}

type StepState = "done" | "failed" | "running" | "pending" | "skipped";
const STEP_KEYS = ["initialization", "build", "deploy", "post-deploy"];

/** Phases from the ##skyline-step markers; deployments made before they existed show labels only. */
function deploySteps(baseLabels: string[], marks: { step: string; at: string }[], phase: Phase, finishedAt?: string | null) {
	const at = (k: string) => marks.find((m) => m.step === k)?.at;
	if (!marks.length) {
		const state: StepState = phase === "failed" ? "failed" : phase === "building" ? "running" : "done";
		return baseLabels.map((label) => ({ label, state, dur: undefined as string | undefined }));
	}
	// The pre-deploy phase only exists for services with a pre-deploy command.
	const pre = !!at("pre-deploy");
	const keys = pre ? [...STEP_KEYS.slice(0, 2), "pre-deploy", ...STEP_KEYS.slice(2)] : STEP_KEYS;
	const labels = pre ? [...baseLabels.slice(0, 2), "Pre-deploy › Run command", ...baseLabels.slice(2)] : baseLabels;
	const failedAt = at("failed");
	const end = at("done") ?? failedAt ?? (phase === "building" ? undefined : (finishedAt ?? undefined));
	const lastStarted = Math.max(...keys.map((k, i) => (at(k) ? i : -1)));
	return keys.map((k, i) => {
		const start = at(k);
		const next = keys.slice(i + 1).map(at).find(Boolean) ?? end;
		let state: StepState;
		if (!start) state = i < lastStarted ? "skipped" : "pending";
		else if (failedAt && i === lastStarted) state = "failed";
		else if (next) state = "done";
		else state = phase === "building" ? "running" : "done";
		return { label: labels[i]!, state, dur: start ? duration(start, next ?? new Date().toISOString()) : undefined };
	});
}

function duration(a?: string | null, b?: string | null) {
	const d = ms(b) - ms(a);
	if (!Number.isFinite(d) || d < 0) return null;
	const s = Math.round(d / 1000);
	return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function DeploymentPane({ type, id, deploymentId, tab }: { type: ServiceType; id: string; deploymentId: string; tab: string }) {
	const { findService, go, href, route } = useProject();
	const s = findService(type, id);
	const detail = useServiceDetail(type, id);
	const det = detail.data;
	const isDb = isDatabase(type);
	const depsQ = api.deployment.allByType.useQuery(
		{ id, type: type === "compose" ? "compose" : "application" },
		{ enabled: !isDb, refetchInterval: 4000 },
	);
	const deps = useMemo(
		() => [...((depsQ.data ?? []) as unknown as Dep[])].sort((a, b) => ms(b.createdAt) - ms(a.createdAt)),
		[depsQ.data],
	);
	const dep = deps.find((d) => d.deploymentId === deploymentId);
	const activeId = deps.find((d) => d.status === "done")?.deploymentId;
	const phase = phaseOf(isDb ? undefined : dep, activeId, isDb ? s?.status : undefined);
	const dtab: DTab = (TABS.some((t) => t.key === tab) ? tab : "deploy") as DTab;
	const serviceTab = route.pane.kind === "service" ? route.pane.tab : "deployments";
	const back = `/service/${type}/${id}/${serviceTab}`;
	const setTab = (k: DTab) => go(back, { deployment: deploymentId, dtab: k });
	const close = () => go(back);
	const copy = useCopy();
	const createdAt = isDb ? (s?.createdAt ?? det?.createdAt) : dep?.createdAt;
	const shownId = isDb ? id : deploymentId;

	return (
		<div style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}>
			<header className="dp-head">
				<span className="dp-ico">{s && <ServiceIcon s={s} size={24} />}</span>
				<a className="dp-svc" href={href(back)} onClick={(e) => { e.preventDefault(); close(); }}>{s?.name ?? "…"}</a>
				<span className="dp-slash">/</span>
				<button type="button" className="dp-id" title="Copy deployment ID" onClick={() => { void copy(shownId); toast.success("Copied deployment ID"); }}>
					{short(shownId)}
				</button>
				{(dep || isDb) && <span className={cx("dp-badge", BADGE[phase][0])}>{BADGE[phase][1]}</span>}
				<span className="grow" />
				{s && <DeploymentActions type={type} id={id} name={s.name} dep={dep} phase={phase} det={det} />}
				{createdAt && <span className="dp-time">{fmtMin(ms(createdAt))} {tzGmt()}</span>}
				<a className="icon-btn" href={href(back)} aria-label="Close" onClick={(e) => { e.preventDefault(); close(); }}>
					<X className="lucide" />
				</a>
			</header>
			<Tabs className="dp-tabs" small items={[...TABS]} value={dtab} onChange={setTab} layoutId="rw-dp-tab" />
			<div className="dp-body">
				{!s || (!isDb && depsQ.isLoading) ? (
					<div className="dpd"><div className="skeleton" style={{ height: 44 }} /></div>
				) : !isDb && !dep ? (
					<LogEmpty title="Deployment not found"><p>This deployment no longer exists for {s.name}.</p></LogEmpty>
				) : dtab === "details" ? (
					<DetailsTab type={type} det={det} dep={dep} phase={phase} replicas={s.replicas} />
				) : dtab === "build" ? (
					<BuildTab name={s.name} dep={dep} isDb={isDb} />
				) : dtab === "network" ? (
					<NetworkTab type={type} id={id} name={s.name} dep={dep} deps={deps} phase={phase} onSettings={() => go(`/service/${type}/${id}/settings`)} />
				) : (
					<DeployTab type={type} id={id} name={s.name} det={det} dep={dep} deps={deps} phase={phase} onBuild={() => setTab("build")} />
				)}
			</div>
		</div>
	);
}

function DeploymentActions({ type, id, name, dep, phase, det }: { type: ServiceType; id: string; name: string; dep?: Dep; phase: Phase; det: Detail }) {
	const actions = useServiceActions(type);
	const rollback = api.rollback.rollback.useMutation();
	const stop = useStopDeployment();
	const [removeOpen, setRemoveOpen] = useState(false);
	const act = async (label: string, fn: () => Promise<unknown>) => {
		try {
			await fn();
			toast.success(label);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const redeploy = () => act(`Redeploying ${name}…`, () => actions.call(isDatabase(type) ? "deploy" : "redeploy", id));
	const shown = dep ? short(dep.deploymentId) : short(id);
	return (
		<>
			<Menu label="Deployment actions" triggerClassName="icon-btn dp-more" className="dp-acts" align="right" width={218} trigger={<Ellipsis className="lucide" />}>
				{phase === "active" ? (
					<>
						<button type="button" className="mi" onClick={() => act(`Restarting ${name}…`, () => actions.call(type === "compose" ? "redeploy" : "reload", id, { appName: det?.appName }))}>Restart</button>
						<button type="button" className="mi" onClick={redeploy}>Redeploy</button>
						<button type="button" className="mi danger" onClick={() => setRemoveOpen(true)}>Remove</button>
					</>
				) : phase === "building" ? (
					<>
						<button type="button" className="mi" onClick={() => dep && stop(dep.deploymentId, "cancel")}>Cancel deployment</button>
						<button type="button" className="mi danger" onClick={() => dep && stop(dep.deploymentId, "kill")}>Kill build</button>
					</>
				) : (
					<>
						{type === "application" && phase === "removed" && (
							dep?.rollback?.rollbackId ? (
								<button type="button" className="mi" onClick={() => act(`Rolling back to ${shown}…`, () => rollback.mutateAsync({ rollbackId: dep.rollback!.rollbackId }))}>Rollback</button>
							) : (
								<button type="button" className="mi" data-keep disabled style={{ opacity: 0.5, cursor: "default" }} title="Enable rollbacks in the service settings to keep an image per deployment">Rollback</button>
							)
						)}
						<button type="button" className="mi" onClick={redeploy}>Redeploy</button>
					</>
				)}
			</Menu>
			<Dialog open={removeOpen} onClose={() => setRemoveOpen(false)}>
				<DialogHead title="Remove deployment" onClose={() => setRemoveOpen(false)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: 0 }}>
						This will stop the active deployment <span className="mono" style={{ color: "var(--fg)" }}>{shown}</span> of{" "}
						<b style={{ color: "var(--fg)", fontWeight: 500 }}>{name}</b>. The service will stay offline until it is redeployed.
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setRemoveOpen(false)}>Cancel</button>
					<button
						type="button"
						className="btn danger"
						onClick={() => {
							setRemoveOpen(false);
							void act(`Removing deployment ${shown}…`, () => actions.call("stop", id));
						}}
					>
						Remove
					</button>
				</div>
			</Dialog>
		</>
	);
}

function DetailsTab({ type, det, dep, phase, replicas }: { type: ServiceType; det: Detail; dep?: Dep; phase: Phase; replicas: number }) {
	const me = useMe();
	const [open, setOpen] = useState(false);
	const [varsOpen, setVarsOpen] = useState(false);
	const keys = envKeys(det?.env as string | undefined);
	const git = type === "application" || type === "compose" ? gitInfo(det) : null;
	const commit = commitOf(dep);
	const image = (det?.dockerImage as string | undefined) ?? undefined;
	const viaLabel = git ? git.label : type === "compose" ? "Docker Compose" : "Docker Image";
	const status = {
		active: [CircleCheck, "Deployment successful", ""],
		removed: [CircleMinus, "Deployment removed", "removed"],
		failed: [CircleX, "Deployment failed", "failed"],
		building: [LoaderCircle, "Deployment in progress", "building"],
		queued: [CircleMinus, "Deployment queued", "removed"],
		cancelled: [CircleMinus, "Deployment cancelled", "removed"],
	}[phase] as [typeof CircleCheck, string, string];
	const StatusIcon = status[0];
	const total = duration(dep?.startedAt ?? dep?.createdAt, dep?.finishedAt);
	const steps = type === "compose" ? ["Initialization", "Build › Pull images", "Deploy › Start containers", "Post-deploy"] : image && !git ? ["Initialization", "Build › Pull image", "Deploy › Create container", "Post-deploy"] : ["Initialization", "Build › Build image", "Deploy › Create container", "Post-deploy"];
	const marksQ = api.rw.deploymentSteps.useQuery(
		{ deploymentId: dep?.deploymentId ?? "" },
		{ enabled: !!dep && (type === "application" || type === "compose"), refetchInterval: phase === "building" ? 3000 : false },
	);
	const stepRows = deploySteps(steps, marksQ.data ?? [], phase, dep?.finishedAt);
	const restart = det?.restartPolicySwarm as { Condition?: string; MaxAttempts?: number } | null | undefined;
	const cond = restart?.Condition ?? "any";
	const repoUrl = git?.kind === "github" && git.repo ? `https://github.com/${git.repo}${commit ? `/commit/${commit}` : ""}` : git?.kind === "git" && git.repo?.startsWith("http") ? git.repo : undefined;

	const srcBody = (
		<>
			<span className="deploy-avatar">
				<Avatar image={me.image} initial={me.initial} />
				<span className="src">{git ? <Github className="lucide" /> : <Container className="lucide" />}</span>
			</span>
			<span style={{ minWidth: 0 }}>
				{git ? (
					<>
						<div className="l1">{dep?.title.split("\n")[0] ?? git.repo}</div>
						<div className="l2">
							{git.repo && <span>{git.repo}</span>}
							{git.branch && <span><GitBranch className="lucide" /> {git.branch}</span>}
							{commit && <span>{commit.slice(0, 7)}</span>}
						</div>
					</>
				) : type === "compose" ? (
					<>
						<div className="l1">{String(det?.composePath ?? "./docker-compose.yml").replace(/^\.\//, "")}</div>
						<div className="l2"><span>{det?.appName}</span>{dep && <span>{dep.title}</span>}</div>
					</>
				) : (
					<>
						<div className="l1">{image ?? "…"}</div>
						<div className="l2">
							<span>{image?.includes("/") && image.split("/")[0]!.includes(".") ? image.split("/")[0] : "docker.io"}</span>
							{dep && <span>{dep.title}</span>}
						</div>
					</>
				)}
			</span>
		</>
	);

	const item = (k: string, v: ReactNode, note?: string) => (
		<div className="it" key={k}>
			<div className="k">{k}{note && <> <Note>{note}</Note></>}</div>
			<div className="v">{v}</div>
		</div>
	);

	return (
		<div className="dpd">
			<div className={cx("dpd-status", status[2], open && "open")}>
				<button type="button" onClick={() => setOpen((v) => !v)}>
					<StatusIcon className="lucide" />
					{status[1]}
					<span className="vm">View more<ChevronDown className="lucide" /></span>
				</button>
				{phase === "failed" && dep?.errorMessage && <div className="dpd-err">{dep.errorMessage}</div>}
				<div className="dpd-steps">
					{stepRows.map((r) => (
						<div key={r.label} className={cx("step", r.state)}>
							{r.state === "done" ? <Check className="lucide" /> : r.state === "failed" ? <X className="lucide" /> : r.state === "running" ? <LoaderCircle className="lucide rwx-spin" /> : <CircleMinus className="lucide" />}
							{r.label}
							{r.dur && <span className="dur">{r.dur}</span>}
						</div>
					))}
					{total && <div className="total">Total<span className="dur">{total}</span></div>}
				</div>
			</div>

			<div className={cx("dpd-vars", varsOpen && "open")}>
				<button type="button" onClick={() => setVarsOpen((v) => !v)}>
					<ChevronRight className="lucide" />
					{keys.length} Variable{keys.length === 1 ? "" : "s"}
				</button>
				<div className="vlist">
					{keys.length ? keys.map((k) => (
						<div key={k} className="vrow"><span>{k}</span><span className="v">*******</span></div>
					)) : <div className="muted" style={{ padding: "8px 0" }}>No variables</div>}
				</div>
			</div>

			<h3>Deployed via {viaLabel}</h3>
			{repoUrl ? (
				<a className="dpd-src" href={repoUrl} target="_blank" rel="noreferrer">{srcBody}</a>
			) : (
				<div className="dpd-src">{srcBody}</div>
			)}

			<h3 className="cfg">Configuration</h3>
			<div className="dpd-cfg">
				<div className="dpd-card">
					<div className="ct"><span className="ci"><Box className="lucide" /></span>Build</div>
					{type === "compose"
						? [item("Builder", "Docker Compose"), item("Compose file", String(det?.composePath ?? "./docker-compose.yml")), git?.branch ? item("Branch", git.branch) : null]
						: isDatabase(type)
							? [item("Builder", "Docker image"), item("Image", image ?? "…")]
							: git
								? [item("Builder", BUILDER[det?.buildType as string] ?? det?.buildType ?? "…"), git.branch ? item("Branch", git.branch) : null]
								: [item("Builder", "Docker image"), item("Image", image ?? "…")]}
				</div>
				<div className="dpd-card">
					<div className="ct"><span className="ci"><Cloud className="lucide" /></span>Deploy</div>
					{item("Region", det?.server?.name ?? "Skyline server")}
					{type !== "compose" && item("Number of replicas", String(det?.replicas ?? replicas))}
					{type === "compose"
						? item("Restart policy", "Defined in compose file")
						: [
								item("Restart policy", cond === "on-failure" ? "on failure" : cond === "none" ? "never" : "always"),
								item("Restart policy max retries", restart?.MaxAttempts ? String(restart.MaxAttempts) : "unlimited"),
							]}
				</div>
			</div>
		</div>
	);
}

function BuildTab({ name, dep, isDb }: { name: string; dep?: Dep; isDb: boolean }) {
	const start = ms(dep?.startedAt ?? dep?.createdAt);
	const b = useBuildLog(isDb ? null : dep?.logPath, dep?.buildServerId || dep?.serverId, Number.isFinite(start) ? start : 0, { svc: name, dep: dep ? short(dep.deploymentId) : undefined });
	const lv = useLogView(b.lines, { level: true, data: true, attrs: true, json: false, wrap: true });
	const file = `${name}-${dep ? short(dep.deploymentId) : "db"}-build`;
	if (isDb || (!b.loading && !b.lines.length)) {
		return (
			<>
				<div className="dpl-bar"><LogSearch lv={lv} placeholder="Search build logs" /><LogOptions lv={lv} fileName={file} /></div>
				<div className="dpl-wrap" style={{ display: "flex" }}>
					<LogEmpty title="No build logs">
						<p>{isDb ? "Databases are deployed from an image, there is no build step." : "No build logs were found for this deployment."}</p>
					</LogEmpty>
				</div>
			</>
		);
	}
	return (
		<>
			<div className="dpl-bar"><LogSearch lv={lv} placeholder="Search build logs" /><LogOptions lv={lv} fileName={file} /></div>
			<LogTable lv={lv} start={Number.isFinite(start) ? start : undefined} loading={b.loading} />
		</>
	);
}

function DeployTab({ type, id, name, det, dep, deps, phase, onBuild }: { type: ServiceType; id: string; name: string; det: Detail; dep?: Dep; deps: Dep[]; phase: Phase; onBuild: () => void }) {
	const { projectId, environmentId, go } = useProject();
	const appName = det?.appName as string | undefined;
	const serverId = (det?.serverId as string | null | undefined) ?? undefined;
	const appType = type === "compose" ? (det?.composeType === "stack" ? "stack" : "docker-compose") : undefined;
	const waiting = phase === "failed" || phase === "building" || phase === "queued" || phase === "cancelled";
	const ctrs = api.docker.getContainersByAppNameMatch.useQuery(
		{ appName: appName ?? "", appType, serverId },
		{ enabled: !!appName && !waiting, refetchInterval: 15000 },
	);
	const targets = useMemo<DockerTarget[]>(() => {
		if (!appName || waiting) return [];
		const list = (ctrs.data ?? []).filter((c) => type === "compose" || c.name.startsWith(`${appName}.`));
		return list.slice(0, type === "compose" ? 8 : 4).map((c) => ({
			containerId: c.containerId,
			serverId: serverId ?? null,
			serviceId: id,
			svc: name,
			dep: dep ? short(dep.deploymentId) : undefined,
			rep: c.name,
			ctr: type === "compose" ? c.name.replace(new RegExp(`^${appName}[-_]`), "").replace(/[-.]\d+(\.\w+)?$/, "") : undefined,
		}));
	}, [ctrs.data, appName, serverId, id, name, dep, type, waiting]);
	const { lines, loading } = useDockerLogs(targets, { tail: 2000 });

	// Dokploy keeps no container-to-deployment link: a deployment owns the lines logged from its start until the
	// next successful deployment took over.
	const win = useMemo(() => {
		if (!dep) return { from: 0, to: Number.POSITIVE_INFINITY };
		const idx = deps.findIndex((d) => d.deploymentId === dep.deploymentId);
		let next: Dep | undefined;
		for (let i = idx - 1; i >= 0; i--) if (deps[i]!.status === "done") { next = deps[i]; break; }
		const from = ms(dep.startedAt ?? dep.createdAt) - 2000;
		const to = next ? ms(next.finishedAt ?? next.createdAt) + 5000 : Number.POSITIVE_INFINITY;
		return { from, to };
	}, [dep, deps]);
	const inWin = useMemo(() => lines.filter((l) => l.t >= win.from && l.t <= win.to), [lines, win]);
	const lv = useLogView(inWin, { level: true, data: true, attrs: true, json: false, wrap: true, rep: false });
	const file = `${name}-${dep ? short(dep.deploymentId) : "db"}-deploy`;
	const meta = () => ({ deploymentId: dep?.deploymentId, serviceId: id, serviceName: appName, projectId, environmentId });
	const bar = (
		<div className="dpl-bar">
			<LogSearch lv={lv} tags={[["@level", "Filter by severity"], ["@replica", "Filter by replica"]]} chips={["@level", "@deployment", "@replica"]} />
			<LogOptions lv={lv} fileName={file} />
			<a
				className="dpl-btn"
				href="#"
				aria-label="Open in Log Explorer"
				title="Open in Log Explorer"
				onClick={(e) => { e.preventDefault(); go("/logs", { q: `@service:${name}` }); }}
			>
				<ExternalLink className="lucide" />
			</a>
		</div>
	);
	if (waiting) {
		return (
			<>
				{bar}
				<div className="dpl-wrap" style={{ display: "flex" }}>
					<LogEmpty title="No deploy logs">
						<p>{phase === "failed" ? "This deployment failed before a container started." : phase === "building" ? "Deploy logs will appear once the build finishes." : "This deployment never started a container."}</p>
						{phase !== "queued" && <button type="button" className="btn" onClick={onBuild}>View build logs</button>}
					</LogEmpty>
				</div>
			</>
		);
	}
	const busy = loading || ctrs.isLoading || !appName;
	return (
		<>
			{bar}
			<LogTable
				lv={lv}
				tagCols={[["rep", "Replica"]]}
				start={Number.isFinite(win.from) && win.from > 0 ? win.from + 2000 : undefined}
				meta={meta}
				loading={busy}
				empty={
					<LogEmpty title="No deploy logs">
						<p>{targets.length ? "The containers of this deployment did not log anything yet." : "No container of this deployment is left on the server."}</p>
					</LogEmpty>
				}
			/>
		</>
	);
}

type NetRow = { t: string; method: string; path: string; status: number; durationMs: number; host: string; src: string; size: number };
const NET_COLS = "168px 70px 260px 70px 90px 220px 150px";
const FLOW_COLS = "168px 100px 260px 80px 110px 168px";

function NetworkTab({ type, id, name, dep, deps, phase, onSettings }: { type: ServiceType; id: string; name: string; dep?: Dep; deps: Dep[]; phase: Phase; onSettings: () => void }) {
	const me = useMe();
	const [mode, setMode] = useState<"http" | "flow">("http");
	const [q, setQ] = useState("");
	const web = type === "application" || type === "compose";
	const range = useMemo(() => {
		if (!dep) return { start: undefined, end: undefined };
		const idx = deps.findIndex((d) => d.deploymentId === dep.deploymentId);
		let next: Dep | undefined;
		for (let i = idx - 1; i >= 0; i--) if (deps[i]!.status === "done") { next = deps[i]; break; }
		return { start: dep.startedAt ?? dep.createdAt, end: next ? (next.finishedAt ?? next.createdAt) : undefined };
	}, [dep, deps]);
	const net = api.rw.networkLogs.useQuery(
		{ serviceId: id, type: type === "compose" ? "compose" : "application", start: range.start, end: range.end },
		{ enabled: web && mode === "http", refetchInterval: phase === "active" ? 5000 : false },
	);
	const flowRange = useMemo(() => {
		const to = range.end ? new Date(range.end) : new Date();
		const from = range.start ? new Date(range.start) : new Date(to.getTime() - 864e5);
		return { from, to };
	}, [range.start, range.end]);
	const flowsQ = api.rw.serviceFlows.useQuery(
		{ type, id, ...flowRange },
		{ enabled: mode === "flow", refetchInterval: phase === "active" ? 30_000 : false },
	);
	const flowRowsOf = () => (flowsQ.data ?? []).filter((f) =>
		toks.every((raw) => {
			const neg = raw.startsWith("-") && raw.length > 1;
			const tk = neg ? raw.slice(1) : raw;
			const m = tk.match(/^@(\w+):"?([^"]*)"?$/);
			const hay = m
				? String(({ peer: f.peer.name, port: f.port, direction: f.direction, address: f.address } as Record<string, unknown>)[m[1]!] ?? "").toLowerCase()
				: `${f.peer.name} ${f.port} ${f.direction} ${f.address ?? ""}`.toLowerCase();
			const ok = hay.includes(m ? m[2]! : tk);
			return neg ? !ok : ok;
		}),
	);
	const toggle = api.settings.toggleRequests.useMutation();
	const reload = api.settings.reloadTraefik.useMutation();
	const rows = (net.data?.rows ?? []) as NetRow[];
	const toks = q.toLowerCase().match(/-?@\w+:"[^"]*"|\S+/g) ?? [];
	const shown = rows.filter((r) =>
		toks.every((raw) => {
			const neg = raw.startsWith("-") && raw.length > 1;
			const tk = neg ? raw.slice(1) : raw;
			const m = tk.match(/^@(\w+):"?([^"]*)"?$/);
			const hay = m
				? String(({ method: r.method, status: r.status, path: r.path, host: r.host, source: r.src, src: r.src } as Record<string, unknown>)[m[1]!] ?? "").toLowerCase()
				: `${r.method} ${r.path} ${r.status} ${r.host} ${r.src}`.toLowerCase();
			const ok = hay.includes(m ? m[2]! : tk);
			return neg ? !ok : ok;
		}),
	);
	const flowRows = flowRowsOf();
	const scroll = useStickyScroll(`${mode}:${mode === "flow" ? flowRows.length : shown.length}`);
	const admin = me.role === "owner" || me.role === "admin";
	const enable = async () => {
		try {
			await toggle.mutateAsync({ enable: true });
			await reload.mutateAsync({});
			toast.success("Access logs enabled, Traefik is reloading");
			void net.refetch();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const runExport = (act: "download" | "copy", fmt: "txt" | "json" | "csv") => {
		const out = shown.map((r) => ({ timestamp: r.t, method: r.method, path: r.path, status: r.status, durationMs: r.durationMs, host: r.host, source: r.src }));
		const txt = exportText(out, fmt, ["timestamp", "method", "path", "status", "durationMs", "host", "source"], (r) => `${fmtTs(Date.parse(String(r.timestamp)))} ${r.method} ${r.path} ${r.status} ${r.durationMs}ms ${r.host}`);
		if (act === "copy") {
			void navigator.clipboard?.writeText(txt).catch(() => {});
			toast.success(`Copied ${out.length} requests`);
			return;
		}
		const a = document.createElement("a");
		a.href = URL.createObjectURL(new Blob([txt], { type: "text/plain" }));
		a.download = `${name}-${dep ? short(dep.deploymentId) : "service"}-http.${fmt === "txt" ? "log" : fmt}`;
		a.click();
	};

	const placeholder = mode === "http" ? "Filter e.g. @method:POST @status:500 @path:/api" : 'Filter e.g. @peer:"My Service" @port:5432 @direction:out';
	let body: ReactNode;
	if (mode === "flow") {
		if (flowsQ.isLoading) body = <div className="dpl-loading" style={{ margin: "auto" }}>Loading connections…</div>;
		else if (!flowRows.length)
			body = (
				<LogEmpty title="No connections recorded">
					<p>Skyline samples the open TCP connections of {name} every minute. None were seen in this time range.</p>
				</LogEmpty>
			);
	} else if (!web) {
		body = <LogEmpty title="No HTTP logs"><p>Databases are not exposed through Traefik, so there are no HTTP requests to show.</p></LogEmpty>;
	} else if (net.isLoading) {
		body = <div className="dpl-loading" style={{ margin: "auto" }}>Loading requests…</div>;
	} else if (net.data && !net.data.enabled) {
		body = (
			<LogEmpty title="Access logs are disabled">
				<p>Skyline reads HTTP requests from the Traefik access log. Turn it on to see the requests for {name}.</p>
				{admin ? (
					<button type="button" className="btn primary" disabled={toggle.isPending || reload.isPending} onClick={enable}>Enable access logs</button>
				) : (
					<p style={{ marginTop: 8 }}>Ask an admin of the workspace to enable request logs.</p>
				)}
			</LogEmpty>
		);
	} else if (net.data?.remote) {
		body = (
			<LogEmpty title="No HTTP logs">
				<p>{name} runs on a remote server; Skyline only reads the access log of the Traefik next to the dashboard.</p>
			</LogEmpty>
		);
	} else if (net.data && !net.data.hosts.length) {
		body = (
			<LogEmpty title="No public domain">
				<p>Add a domain to {name} to route HTTP traffic through Traefik.</p>
				<button type="button" className="btn" onClick={onSettings}><Globe className="lucide" />Open settings</button>
			</LogEmpty>
		);
	} else if (!rows.length) {
		body = (
			<LogEmpty title="No requests yet">
				<p>Requests to {net.data?.hosts.join(", ")} during this deployment will show up here.</p>
			</LogEmpty>
		);
	}

	return (
		<>
			<div className="dpl-bar">
				<div className="dpn-seg">
					{([["http", "HTTP"], ["flow", "Network Flow"]] as const).map(([k, l]) => (
						<button key={k} type="button" className={cx(mode === k && "on")} onClick={() => setMode(k)}>{l}</button>
					))}
				</div>
				<LogSearch lv={{ query: q, setQuery: setQ }} placeholder={placeholder} />
				{mode === "http" && rows.length > 0 && <ExportMenu run={runExport} />}
			</div>
			{body ? (
				<div className="dpn-wrap center">{body}</div>
			) : (
				<div className="dpn-wrap">
					<div className="dpn-scroll" ref={scroll.ref} onScroll={scroll.sync}>
						<div className="dpn-table" style={{ "--ncols": mode === "flow" ? FLOW_COLS : NET_COLS } as CSSProperties}>
							{mode === "flow" ? (
								<>
									<div className="dpn-head">
										{[`Last seen (${tzShort()})`, "Direction", "Peer", "Port", "Connections", "First seen"].map((h) => <div key={h}>{h}</div>)}
									</div>
									{flowRows.map((f) => (
										<div key={`${f.direction}-${f.peer.name}-${f.port}`} className="dpn-row">
											<div>{fmtTs(Date.parse(f.lastSeen))}</div>
											<div>{f.direction === "out" ? "Outgoing" : "Incoming"}</div>
											<div title={f.address ?? f.peer.name}>{f.peer.name}</div>
											<div>{f.port}</div>
											<div>{f.peak}</div>
											<div>{fmtTs(Date.parse(f.firstSeen))}</div>
										</div>
									))}
								</>
							) : null}
							{mode === "http" && (
							<div className="dpn-head">
								{[`Time (${tzShort()})`, "Method", "Path", "Status", "Duration", "Host", "Source"].map((h) => <div key={h}>{h}</div>)}
							</div>
							)}
							{mode === "http" && shown.map((r, i) => (
								<div key={`${r.t}-${i}`} className="dpn-row">
									<div>{fmtTs(Date.parse(r.t))}</div>
									<div>{r.method}</div>
									<div title={r.path}>{r.path}</div>
									<div><span className={r.status >= 500 ? "bad" : r.status >= 400 ? "mid" : "ok"}>{r.status}</span></div>
									<div className="r">{r.durationMs}ms</div>
									<div>{r.host}</div>
									<div>{r.src}</div>
								</div>
							))}
							{!shown.length && <div className="dpl-nores">No requests match <span className="mono">{q}</span></div>}
						</div>
					</div>
					<JumpButtons s={scroll} />
				</div>
			)}
		</>
	);
}

