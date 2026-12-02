import { Check, CircleCheck, CircleX, Clock, LoaderCircle, Pencil, Play, Plus, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, cx } from "../../../lib";
import { Switch } from "../../../ui";
import { useProject } from "../../context";
import {
	Banner,
	ICO,
	InlineForm,
	isGitSource,
	type SecDef,
	type SetDef,
	SelectMenu,
	type SettingsCtx,
	SwBox,
	useSettings,
	useFocusOnMount,
	ValueSetting,
} from "./kit";

const BUILDERS: { key: string; name: string; desc: string; badge?: string }[] = [
	{ key: "railpack", name: "Railpack", desc: "Zero-config builder", badge: "Default" },
	{ key: "dockerfile", name: "Dockerfile", desc: "Build with the Dockerfile in your repository" },
	{ key: "nixpacks", name: "Nixpacks", desc: "Legacy zero-config builder", badge: "Deprecated" },
	{ key: "heroku_buildpacks", name: "Heroku Buildpacks", desc: "Build with Heroku buildpacks" },
	{ key: "paketo_buildpacks", name: "Paketo Buildpacks", desc: "Build with Cloud Native buildpacks" },
	{ key: "static", name: "Static", desc: "Serve a static folder with Nginx" },
];

export const hasBuild = (x: SettingsCtx) =>
	(x.s.type === "application" && (isGitSource(x.d.sourceType) || x.d.sourceType === "drop")) || (x.s.type === "compose" && isGitSource(x.d.sourceType));

export function buildSection(x: SettingsCtx): SecDef {
	const sets: SetDef[] = [];
	if (x.s.type === "application") {
		const builder = x.draft<string>("Builder", x.d.buildType ?? "nixpacks");
		sets.push({ id: "builder", title: "Builder", desc: "Choose how this service is built.", k: "builder railpack dockerfile nixpacks buildpacks heroku paketo static", body: <Builder /> });
		if (builder === "dockerfile")
			sets.push({ id: "dockerfile", title: "Dockerfile Path", desc: "Path to the Dockerfile, relative to the root directory.", k: "dockerfile path", body: <DockerfilePath /> });
		if (builder === "static")
			sets.push({ id: "publish", title: "Publish Directory", desc: "Folder served by Nginx after the build.", k: "publish directory static dist", body: <PublishDirectory /> });
		if (builder === "railpack" || builder === "nixpacks")
			sets.push({ id: "buildcmd", title: "Custom Build Command", desc: "Override the build command that the builder detects for your app.", k: "build command custom override", body: <BuildCommand /> });
		sets.push({ id: "buildargs", title: "Build Arguments", desc: "Docker build arguments passed to the build (KEY=value per line).", k: "build args arguments arg secrets", body: <BuildArgs /> });
	}
	sets.push({ id: "watch", title: "Watch Paths", desc: "Gitignore-style rules to trigger a new deployment based on what file paths have changed.", k: "watch paths gitignore patterns", body: <WatchPaths /> });
	return { id: "build", title: "Build", icon: ICO.build, sets };
}

export function deploySection(x: SettingsCtx): SecDef {
	const { s } = x;
	const isCompose = s.type === "compose";
	const sets: SetDef[] = [];
	sets.push(
		isCompose
			? { id: "start", title: "Custom Compose Command", desc: "Command that will be run to start new deployments of the stack.", k: "start command compose up command override", body: <StartCommand /> }
			: { id: "start", title: "Custom Start Command", desc: "Command that will be run to start new deployments.", k: "start command entrypoint cmd", body: <StartCommand /> },
	);
	if (s.type === "application")
		sets.push({
			id: "predeploy",
			title: "Pre-deploy Command",
			desc: "Run a command before the new version goes live, such as database migrations. It runs in a container of the new image with this service's variables and private network, without its volumes. If it fails, the deploy stops and the current version keeps running.",
			k: "pre-deploy predeploy command migrations release",
			body: <PreDeployCommand />,
		});
	if (isGitSource(x.d.sourceType) && (s.type === "application" || isCompose))
		sets.push({ id: "autodeploy", title: "Auto Deploy", desc: "Deploy automatically when new commits are pushed to the connected branch.", k: "auto deploy autodeploy push webhook trigger", body: <AutoDeploy /> });
	if (s.type === "application")
		sets.push({
			id: "prenv",
			title: "PR Environments",
			desc: "Deploy each pull request of this service into the development environment, with a URL of its own.",
			k: "pr environments pull request preview deployments development",
			body: <PrDeploys />,
		});
	if (!x.isDb)
		sets.push({
			id: "cron",
			title: "Cron Schedule",
			desc: "Run a command in this service according to the specified cron schedule.",
			k: "cron schedule jobs",
			body: <CronSchedules />,
		});
	if (isCompose) {
		sets.push({ id: "health", title: "Healthcheck Path", desc: "Endpoint to be called before a deploy completes to ensure the new deployment is live.", k: "healthcheck health path", body: <Banner kind="pur"><span>Healthchecks of compose services are defined in docker-compose.yml.</span></Banner> });
	} else {
		sets.push(
			x.isDb
				? { id: "health", title: "Healthcheck Command", desc: "Command run inside the container to decide whether the new deployment is healthy.", k: "healthcheck health command", body: <Healthcheck /> }
				: { id: "health", title: "Healthcheck Path", desc: "Endpoint to be called before a deploy completes to ensure the new deployment is live.", k: "healthcheck health path", body: <Healthcheck /> },
		);
	}
	sets.push({
		id: "restart",
		title: "Restart Policy",
		desc: "Configure what to do when the process exits.",

		k: "restart policy retries on failure always never",
		body: isCompose ? <Banner kind="pur"><span>Restart policies of compose services are defined in docker-compose.yml.</span></Banner> : <RestartPolicy />,
	});
	return { id: "deploy", title: "Deploy", icon: ICO.deploy, sets };
}

function Builder() {
	const x = useSettings();
	const real = (x.d.buildType as string) ?? "nixpacks";
	const cur = x.draft("Builder", real);
	const b = BUILDERS.find((v) => v.key === cur) ?? BUILDERS[0]!;
	const pick = (k: string) => {
		if (k === real) return x.unstage("Builder");
		x.stageSet({ name: "Builder", from: BUILDERS.find((v) => v.key === real)?.name ?? real, to: BUILDERS.find((v) => v.key === k)?.name ?? k, value: k, apply: () => x.update({ buildType: k }) });
	};
	return (
		<SelectMenu
			label="Builder"
			className={cx("rws-select2", x.staged("Builder") && "staged")}
			minWidth={360}
			trigger={
				<span>
					<span className="t">{b.name}</span>
					<span className="s">{b.desc}</span>
				</span>
			}
		>
			{BUILDERS.map((v) => (
				<button key={v.key} type="button" className={cx("mi rws-mi2", v.key === cur && "sel")} onClick={() => pick(v.key)}>
					<span>
						<span className="t">
							{v.name}{" "}
							{v.badge && <span className="badge neutral">{v.badge}</span>}
						</span>
						<span className="s">{v.desc}</span>
					</span>
					{v.key === cur && <Check className="lucide ck" />}
				</button>
			))}
		</SelectMenu>
	);
}

function DockerfilePath() {
	const x = useSettings();
	return <ValueSetting name="Dockerfile Path" real={(x.d.dockerfile as string | null) ?? "Dockerfile"} placeholder="Dockerfile" add="Dockerfile Path" clearable={false} apply={(v) => x.update({ dockerfile: v || "Dockerfile" })} />;
}

function PublishDirectory() {
	const x = useSettings();
	return <ValueSetting name="Publish Directory" real={x.d.publishDirectory as string | null} placeholder="dist" add="Publish Directory" apply={(v) => x.update({ publishDirectory: v })} />;
}

function BuildArgs() {
	const x = useSettings();
	const real = (x.d.buildArgs as string | null) ?? "";
	const cur = x.draft("Build Arguments", real);
	const [editing, setEditing] = useState(false);
	const [text, setText] = useState(cur);
	const taRef = useFocusOnMount<HTMLTextAreaElement>(editing);
	const n = cur.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#")).length;
	const save = () => {
		setEditing(false);
		if (text === real) return x.unstage("Build Arguments");
		x.stageSet({ name: "Build Arguments", from: real ? "••••" : undefined, to: text ? "••••" : undefined, value: text, apply: () => x.update({ buildArgs: text }) });
	};
	if (editing)
		return (
			<>
				<textarea ref={taRef} className="rws-textarea" spellCheck={false} placeholder={"NODE_ENV=production\nAPI_URL=https://…"} value={text} onChange={(e) => setText(e.target.value)} aria-label="Build arguments" />
				<div className="rws-row">
					<button type="button" className="rws-btn pri" onClick={save}>Save</button>
					<button type="button" className="rws-btn ghost" onClick={() => setEditing(false)}>Cancel</button>
				</div>
			</>
		);
	const open = () => {
		setText(cur);
		setEditing(true);
	};
	if (!n)
		return (
			<button type="button" className="rws-btn" onClick={open}><Plus className="lucide" />Build Arguments</button>
		);
	return (
		<div className={cx("rws-val", x.staged("Build Arguments") && "staged")}>
			<span>{n} build argument{n > 1 ? "s" : ""} · values hidden</span>
			<button type="button" className="rws-ibtn" aria-label="Edit build arguments" onClick={open}><Pencil className="lucide" /></button>
		</div>
	);
}

function WatchPaths() {
	const x = useSettings();
	const real = (x.d.watchPaths as string[] | null) ?? [];
	const cur = x.draft<string[]>("Watch Paths", real);
	const [adding, setAdding] = useState(false);
	const set = (next: string[]) => {
		if (next.join("\n") === real.join("\n")) return x.unstage("Watch Paths");
		x.stageSet({ name: "Watch Paths", from: real.join(", ") || undefined, to: next.join(", ") || undefined, value: next, redeploy: false, apply: () => x.update({ watchPaths: next }) });
	};
	return (
		<>
			{cur.length > 0 && (
				<div className="rws-chips">
					{cur.map((p) => (
						<span key={p} className={cx("rws-wp", !real.includes(p) && "staged")}>
							{p}
							<button type="button" aria-label={`Remove ${p}`} onClick={() => set(cur.filter((v) => v !== p))}><X className="lucide" /></button>
						</span>
					))}
				</div>
			)}
			{adding ? (
				<InlineForm
					placeholder="/src/**"
					onSubmit={(v) => {
						setAdding(false);
						if (!cur.includes(v)) set([...cur, v]);
					}}
					onCancel={() => setAdding(false)}
				/>
			) : (
				<button type="button" className="rws-btn" onClick={() => setAdding(true)}><Plus className="lucide" />Watch Paths</button>
			)}
		</>
	);
}

function useServiceCommands() {
	const x = useSettings();
	const utils = api.useUtils();
	const q = api.rw.serviceCommands.useQuery({ applicationId: x.s.id }, { staleTime: 30_000 });
	const save = async (patch: { buildCommand?: string | null; preDeployCommand?: string | null }) => {
		await x.c.rw.setServiceCommands.mutate({ applicationId: x.s.id, ...patch });
		await utils.rw.serviceCommands.invalidate({ applicationId: x.s.id });
	};
	return { data: q.data, save };
}

function BuildCommand() {
	const { data, save } = useServiceCommands();
	if (!data) return <div className="skeleton" style={{ height: 36, maxWidth: 360 }} />;
	return <ValueSetting name="Build Command" real={data.buildCommand} placeholder="npm run build" add="Build Command" apply={(v) => save({ buildCommand: v })} />;
}

function PreDeployCommand() {
	const { data, save } = useServiceCommands();
	if (!data) return <div className="skeleton" style={{ height: 36, maxWidth: 360 }} />;
	return <ValueSetting name="Pre-deploy Command" real={data.preDeployCommand} placeholder="npm run migrate" add="Pre-deploy Command" apply={(v) => save({ preDeployCommand: v })} />;
}

function StartCommand() {
	const x = useSettings();
	const isCompose = x.s.type === "compose";
	const def = api.compose.getDefaultCommand.useQuery({ composeId: x.s.id }, { enabled: isCompose, staleTime: 300_000 });
	return (
		<ValueSetting
			name="Start Command"
			real={x.d.command as string | null}
			placeholder={isCompose ? ((def.data as string | undefined) ?? "docker compose up -d") : x.isDb ? "postgres -c max_connections=200" : "npm run start"}
			add={isCompose ? "Compose Command" : "Start Command"}
			apply={(v) => x.update({ command: v ?? (isCompose ? "" : null) })}
		/>
	);
}

function PrDeploys() {
	const x = useSettings();
	const { projectId, environmentId, href, go } = useProject();
	const utils = api.useUtils();
	const q = api.rw.prEnvironments.useQuery({ projectId }, { staleTime: 10_000 });
	const d = q.data;
	if (!d) return <div className="skeleton" style={{ height: 44, maxWidth: 598 }} />;
	const svc = d.services.find((v) => v.key === x.key || v.devKey === x.key);
	const settingsLink = (
		<a
			className="rwps-link"
			href={href("/settings/environments")}
			onClick={(e) => {
				e.preventDefault();
				go("/settings/environments");
			}}
		>
			Project Settings › Environments
		</a>
	);
	const reason = !d.development || !d.enabled ? (
		<>PR Environments are off for this project. Turn them on in {settingsLink}.</>
	) : !svc ? (
		environmentId === d.development.environmentId ? (
			<>Only the copies of production services deploy pull requests.</>
		) : (
			<>This service has no copy in {d.development.name} yet: copy it from {settingsLink}.</>
		)
	) : !svc.eligible ? (
		<>Only services deployed from a GitHub repository can deploy pull requests.</>
	) : !svc.devKey ? (
		<>This service has no copy in {d.development.name} yet: copy it from {settingsLink}.</>
	) : null;
	if (reason)
		return (
			<div className="rws-pr-off">
				<div className="rws-pr-dim">
					<SwBox label="Deploy pull requests" on={false} disabled />
				</div>
				<p className="rws-d" style={{ marginTop: 8 }}>{reason}</p>
			</div>
		);
	const real = svc!.enabled;
	const on = x.draft<boolean>("PR Environments", real);
	const set = (v: boolean) => {
		if (v === real) return x.unstage("PR Environments");
		x.stageSet({
			name: "PR Environments",
			from: real ? "on" : "off",
			to: v ? "on" : "off",
			value: v,
			redeploy: false,
			apply: async () => {
				await x.c.rw.prSetService.mutate({ projectId, serviceKey: x.key, enabled: v });
				await utils.rw.prEnvironments.invalidate({ projectId });
			},
		});
	};
	return (
		<>
			<SwBox label="Deploy pull requests" on={on} onChange={set} />
			<p className="rws-d" style={{ marginTop: 8 }}>
				{x.key === svc!.devKey ? "Pull requests build this service" : `Pull requests build the copy of this service in ${d.development!.name}`}, with the variables and databases of {d.development!.name}.
			</p>
		</>
	);
}

function AutoDeploy() {
	const x = useSettings();
	const real = x.d.autoDeploy !== false;
	const on = x.draft<boolean>("Auto Deploy", real);
	const set = (v: boolean) => {
		if (v === real) return x.unstage("Auto Deploy");
		x.stageSet({ name: "Auto Deploy", from: real ? "on" : "off", to: v ? "on" : "off", value: v, redeploy: false, apply: () => x.update({ autoDeploy: v }) });
	};
	return <SwBox label="Deploy on push" on={on} onChange={set} />;
}

export type SchedRun = { deploymentId: string; status: "running" | "done" | "error" | "idle" | "cancelled" | null; createdAt: string; startedAt: string | null; finishedAt: string | null; logPath: string; errorMessage: string | null };
export type Sched = {
	scheduleId: string;
	name: string;
	cronExpression: string;
	command: string;
	enabled: boolean;
	serviceName: string | null;
	shellType: "bash" | "sh";
	timezone: string | null;
	deployments?: SchedRun[];
	application?: { serverId: string | null } | null;
	compose?: { serverId: string | null } | null;
};

export const runSeconds = (d: SchedRun) => {
	const end = d.finishedAt ? Date.parse(d.finishedAt) : Date.now();
	const s = (end - Date.parse(d.startedAt ?? d.createdAt)) / 1000;
	return Number.isFinite(s) && s >= 0 ? s : null;
};
export const fmtSeconds = (s: number | null) => (s === null ? "" : s < 10 ? `${s.toFixed(1)} s` : s < 90 ? `${Math.round(s)} s` : `${Math.round(s / 60)} min`);

function CronSchedules() {
	const x = useSettings();
	const { s } = x;
	const isCompose = s.type === "compose";
	const list = api.schedule.list.useQuery(
		{ id: s.id, scheduleType: isCompose ? "compose" : "application" },
		{
			enabled: !x.isDb,
			refetchInterval: (q) => ((q.state.data as Sched[] | undefined)?.some((r) => r.deployments?.[0]?.status === "running") ? 2000 : false),
		},
	);
	const services = api.compose.loadServices.useQuery({ composeId: s.id, type: "cache" }, { enabled: isCompose, retry: false, staleTime: 60_000 });
	const svcNames = (services.data as string[] | undefined) ?? [];
	const [adding, setAdding] = useState(false);
	const [cron, setCron] = useState("");
	const [cmd, setCmd] = useState("");
	const [svc, setSvc] = useState("");
	const cronRef = useFocusOnMount<HTMLInputElement>(adding);
	useEffect(() => {
		if (!svc && svcNames[0]) setSvc(svcNames[0]);
	}, [svc, svcNames]);
	const added = x.stagedNames("Cron:new:");
	// Deploy applies staged schedules without touching this query: reload it when they leave the stage
	const stagedCrons = x.stagedNames("Cron:").length;
	const { refetch } = list;
	const isDb = x.isDb;
	useEffect(() => {
		if (!isDb) void refetch();
	}, [stagedCrons, isDb, refetch]);
	if (x.isDb)
		return (
			<button type="button" className="rws-btn" disabled><Plus className="lucide" />Add Schedule</button>
		);
	const submit = () => {
		const expr = cron.trim();
		if (expr.split(/\s+/).length < 5 || !cmd.trim()) return;
		if (isCompose && !svc) return;
		setAdding(false);
		setCron("");
		setCmd("");
		const command = cmd.trim();
		x.stageSet({
			name: `Cron:new:${expr}:${command}`,
			label: "Cron Schedule",
			to: `${expr} · ${command}`,
			value: { expr, command, svc },
			redeploy: false,
			apply: () =>
				x.c.schedule.create.mutate({
					name: `${s.name} · ${expr}`,
					cronExpression: expr,
					command,
					shellType: "sh",
					scheduleType: isCompose ? "compose" : "application",
					enabled: true,
					...(isCompose ? { composeId: s.id, serviceName: svc } : { applicationId: s.id }),
				}),
		});
	};
	const rows = (list.data as Sched[] | undefined) ?? [];
	return (
		<>
			{(rows.length > 0 || added.length > 0) && (
				<div className="rws-doms">
					{rows.map((r) => <CronRow key={r.scheduleId} r={r} />)}
					{added.map((n) => {
						const v = x.draft<{ expr: string; command: string; svc: string } | null>(n, null);
						if (!v) return null;
						return (
							<div key={n} className="rws-box rws-sched staged">
								<span className="lead"><Clock className="lucide" /></span>
								<span className="main"><span className="l1">{v.expr}</span><span className="l2">{v.command}{isCompose && v.svc ? ` · ${v.svc}` : ""} · will be created</span></span>
								<button type="button" className="rws-ibtn" aria-label="Remove" onClick={() => x.unstage(n)}><Trash2 className="lucide" /></button>
							</div>
						);
					})}
				</div>
			)}
			{adding ? (
				<div className="rws-form">
					<input ref={cronRef} className="rws-input mono" placeholder="*/5 * * * *" value={cron} onChange={(e) => setCron(e.target.value)} aria-label="Cron expression" style={{ flex: "none", width: 150 }} onKeyDown={(e) => e.key === "Enter" && submit()} />
					<input className="rws-input mono" placeholder="Command, e.g. node jobs/cleanup.js" value={cmd} onChange={(e) => setCmd(e.target.value)} aria-label="Command" onKeyDown={(e) => e.key === "Enter" && submit()} />
					{isCompose && (
						<select className="rws-input mono path" value={svc} onChange={(e) => setSvc(e.target.value)} aria-label="Compose service">
							{!svcNames.length && <option value="">No services</option>}
							{svcNames.map((n) => <option key={n} value={n}>{n}</option>)}
						</select>
					)}
					<button type="button" className="rws-btn" aria-label="Save" onClick={submit}><Check className="lucide" /></button>
					<button type="button" className="rws-btn ghost" aria-label="Cancel" onClick={() => setAdding(false)}><X className="lucide" /></button>
				</div>
			) : (
				<button type="button" className="rws-btn" onClick={() => setAdding(true)}><Plus className="lucide" />Add Schedule</button>
			)}
		</>
	);
}

function CronRow({ r }: { r: Sched }) {
	const x = useSettings();
	const name = `Cron:${r.scheduleId}`;
	const v = x.draft<{ enabled?: boolean; deleted?: boolean }>(name, { enabled: r.enabled });
	const staged = x.staged(name);
	const toggle = (on: boolean) => {
		if (on === r.enabled) return x.unstage(name);
		x.stageSet({
			name,
			label: `Cron ${r.cronExpression}`,
			from: r.enabled ? "enabled" : "disabled",
			to: on ? "enabled" : "disabled",
			value: { enabled: on },
			redeploy: false,
			apply: () => x.c.schedule.update.mutate({ ...(r as never as Record<string, never>), scheduleId: r.scheduleId, name: r.name, cronExpression: r.cronExpression, command: r.command, scheduleType: x.s.type === "compose" ? "compose" : "application", enabled: on }),
		});
	};
	const del = () => {
		if (staged && v.deleted) return x.unstage(name);
		x.stageSet({ name, label: `Cron ${r.cronExpression}`, from: r.cronExpression, to: "deleted", value: { deleted: true }, redeploy: false, apply: () => x.c.schedule.delete.mutate({ scheduleId: r.scheduleId }) });
	};
	const on = v.enabled ?? r.enabled;
	const { running, runNow } = useRunNow(r);
	const { go } = useProject();
	const openRuns = () => go(`/service/${x.s.type}/${x.s.id}/settings`, { cron: r.scheduleId });
	const last = r.deployments?.[0];
	return (
		<div className={cx("rws-box rws-sched", !on && "off", staged && (v.deleted ? "removed" : "staged"))}>
			<span className="lead"><Clock className="lucide" /></span>
			<span className="main">
				<span className="l1">{r.cronExpression}</span>
				<span className="l2">{r.command}{r.serviceName ? ` · ${r.serviceName}` : ""}{r.timezone ? ` · ${r.timezone}` : ""}</span>
				<span className="rws-run-last">
					{!last ? (
						<span>Never run</span>
					) : (
						<>
							{last.status === "running" ? (
								<span className="run"><LoaderCircle className="lucide rwx-spin" />Running · {fmtSeconds(runSeconds(last))}</span>
							) : last.status === "error" ? (
								<span className="bad"><CircleX className="lucide" />Failed {ago(last.createdAt)} · {fmtSeconds(runSeconds(last))}</span>
							) : (
								<span><CircleCheck className="lucide ok" />Last run {ago(last.createdAt)} · {fmtSeconds(runSeconds(last))}</span>
							)}
							<span>·</span>
							<button type="button" onClick={openRuns}>View logs</button>
						</>
					)}
				</span>
			</span>
			{!v.deleted && (
				<button type="button" className="rws-btn" disabled={running} onClick={runNow}>
					{running ? <LoaderCircle className="lucide rwx-spin" /> : <Play className="lucide" />}
					{running ? "Running…" : "Run now"}
				</button>
			)}
			{!v.deleted && <Switch on={on} label="Enabled" onChange={toggle} />}
			<button type="button" className="rws-ibtn" aria-label={v.deleted ? "Undo delete" : "Delete schedule"} onClick={del}>
				{v.deleted ? <Undo2 className="lucide" /> : <Trash2 className="lucide" />}
			</button>
		</div>
	);
}

/* Run now executes the command right away instead of staging it: it changes no configuration. The
   mutation returns only when the command ends, so the list is refreshed meanwhile to show the run. */
export function useRunNow(r: Sched) {
	const utils = api.useUtils();
	const run = api.schedule.runManually.useMutation();
	const running = run.isPending || r.deployments?.[0]?.status === "running";
	const runNow = () => {
		if (running) return;
		const t = setTimeout(() => void utils.schedule.list.invalidate(), 800);
		run.mutate(
			{ scheduleId: r.scheduleId },
			{
				onSuccess: (d) => {
					if (d.status === "error") toast.error(`${r.cronExpression}: the command failed`);
					else toast.success(`${r.cronExpression}: the command ran`);
				},
				onError: (e) => toast.error(`${r.cronExpression}: ${e.message}`),
				onSettled: () => {
					clearTimeout(t);
					void utils.schedule.list.invalidate();
				},
			},
		);
	};
	return { running, runNow };
}

type Hc = { Test?: string[]; Interval?: number; Timeout?: number; StartPeriod?: number; Retries?: number } | null;
const SEC = 1e9;
const pathOf = (hc: Hc) => {
	const t = hc?.Test?.[1] ?? "";
	const m = t.match(/http:\/\/localhost:(\d+)(\/\S*)/);
	return m ? { port: m[1]!, path: m[2]! } : null;
};

function Healthcheck() {
	const x = useSettings();
	const real = (x.d.healthCheckSwarm as Hc) ?? null;
	const cur = x.draft<Hc>("Healthcheck", real);
	const staged = x.staged("Healthcheck");
	const [editing, setEditing] = useState(false);
	const firstPort = String(((x.d.domains as { port: number | null }[] | undefined) ?? [])[0]?.port ?? 3000);
	const [port, setPort] = useState(pathOf(cur)?.port ?? firstPort);
	const commit = (next: Hc) => {
		setEditing(false);
		if (JSON.stringify(next) === JSON.stringify(real)) return x.unstage("Healthcheck");
		const desc = (h: Hc) => (h?.Test ? (pathOf(h)?.path ?? h.Test.slice(1).join(" ")) : undefined);
		x.stageSet({ name: "Healthcheck", from: desc(real), to: desc(next) ?? "none", value: next, apply: () => x.update({ healthCheckSwarm: next }) });
	};
	const timing = { Interval: real?.Interval ?? 10 * SEC, Timeout: real?.Timeout ?? 5 * SEC, StartPeriod: real?.StartPeriod ?? 30 * SEC, Retries: real?.Retries ?? 3 };
	const fromPath = (path: string) => {
		const p = Number.parseInt(port, 10) || 3000;
		const url = `http://localhost:${p}${path.startsWith("/") ? path : `/${path}`}`;
		commit({ Test: ["CMD-SHELL", `curl -fsS ${url} > /dev/null || wget -qO- ${url} > /dev/null || exit 1`], ...timing });
	};
	const fromCmd = (cmd: string) => commit({ Test: ["CMD-SHELL", cmd], ...timing });
	const parsed = pathOf(cur);
	if (editing)
		return x.isDb ? (
			<InlineForm initial={cur?.Test?.[1] ?? ""} placeholder="pg_isready -U postgres" onSubmit={fromCmd} onCancel={() => setEditing(false)} />
		) : (
			<InlineForm
				initial={parsed?.path ?? ""}
				placeholder="/health"
				onSubmit={fromPath}
				onCancel={() => setEditing(false)}
				extra={<input className="rws-input port" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} aria-label="Healthcheck port" placeholder="Port" inputMode="numeric" />}
			/>
		);
	if (!cur?.Test?.length)
		return (
			<button type="button" className={cx("rws-btn", staged && "pur")} onClick={() => setEditing(true)}>
				<Plus className="lucide" />{x.isDb ? "Healthcheck Command" : "Healthcheck Path"}
			</button>
		);
	return (
		<div className={cx("rws-val", staged && "staged")}>
			<span title={cur.Test.join(" ")}>{parsed ? `${parsed.path} · port ${parsed.port}` : cur.Test.slice(1).join(" ")}</span>
			<button type="button" className="rws-ibtn" aria-label="Edit healthcheck" onClick={() => setEditing(true)}><Pencil className="lucide" /></button>
			<button type="button" className="rws-ibtn" aria-label="Remove healthcheck" onClick={() => commit(null)}><X className="lucide" /></button>
		</div>
	);
}

const RESTART = [
	{ key: "any", name: "Always", desc: "Restart the container whenever it exits." },
	{ key: "on-failure", name: "On Failure", desc: "Restart the container if it exits with a non-zero exit code." },
	{ key: "none", name: "Never", desc: "Never restart the container." },
];

type Rp = { Condition?: string; Delay?: number; MaxAttempts?: number; Window?: number } | null;

function RestartPolicy() {
	const x = useSettings();
	const real = (x.d.restartPolicySwarm as Rp) ?? null;
	const cur = x.draft<Rp>("Restart Policy", real);
	const cond = cur?.Condition ?? "any";
	const r = RESTART.find((v) => v.key === cond) ?? RESTART[0]!;
	const [retries, setRetries] = useState(String(cur?.MaxAttempts ?? 10));
	useEffect(() => setRetries(String(cur?.MaxAttempts ?? 10)), [cur?.MaxAttempts]);
	const commit = (next: Rp) => {
		const same = (next?.Condition ?? "any") === (real?.Condition ?? "any") && (next?.MaxAttempts ?? null) === (real?.MaxAttempts ?? null);
		if (same) return x.unstage("Restart Policy");
		const label = (p: Rp) => `${RESTART.find((v) => v.key === (p?.Condition ?? "any"))?.name}${p?.Condition === "on-failure" && p.MaxAttempts ? ` · ${p.MaxAttempts} retries` : ""}`;
		x.stageSet({ name: "Restart Policy", from: label(real), to: label(next), value: next, apply: () => x.update({ restartPolicySwarm: next }) });
	};
	const pick = (k: string) => {
		const base = { ...(real ?? {}), Condition: k };
		if (k === "on-failure") base.MaxAttempts = Number.parseInt(retries, 10) || 10;
		else delete base.MaxAttempts;
		commit(base);
	};
	return (
		<>
			<SelectMenu
				label="Restart Policy"
				className={cx("rws-select2", x.staged("Restart Policy") && "staged")}
				minWidth={360}
				trigger={
					<span>
						<span className="t">{r.name}</span>
						<span className="s">{r.desc}</span>
					</span>
				}
			>
				{RESTART.map((v) => (
					<button key={v.key} type="button" className={cx("mi rws-mi2", v.key === cond && "sel")} onClick={() => pick(v.key)}>
						<span>
							<span className="t">{v.name}</span>
							<span className="s">{v.desc}</span>
						</span>
						{v.key === cond && <Check className="lucide ck" />}
					</button>
				))}
			</SelectMenu>
			{cond === "on-failure" && (
				<>
					<p className="rws-d" style={{ marginTop: 4 }}>Number of times to try and restart the service if it stopped due to an error.</p>
					<input
						className="rws-input"
						type="number"
						min={0}
						max={100}
						value={retries}
						aria-label="Max restart retries"
						onChange={(e) => setRetries(e.target.value)}
						onBlur={() => commit({ ...(cur ?? {}), Condition: "on-failure", MaxAttempts: Number.parseInt(retries, 10) || 0 })}
						onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
					/>
				</>
			)}
		</>
	);
}

