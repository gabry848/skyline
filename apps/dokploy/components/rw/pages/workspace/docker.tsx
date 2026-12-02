import { CalendarClock, Check, CircleAlert, CircleCheckBig, CircleX, EllipsisVertical, ExternalLink, FolderOpen, HardDrive, Info, Layers, LoaderCircle, OctagonX, Play, RotateCw, Sparkles, Square, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { cx, serviceHref } from "@/components/rw/lib";
import { useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu, Switch } from "@/components/rw/ui";
import { api, type RouterOutputs } from "@/utils/api";
import { LoadingRows, useWorkspaceEnvs } from "./common";
import { ContainerDialog, VolumeFilesDialog } from "./docker-container";

type Ctr = RouterOutputs["rw"]["dockerContainers"][number];
type Tab = "containers" | "images" | "volumes";
type Owner = { kind: "system" | "service" | "compose" | "none"; name: string; where?: string; href?: string };

// Skyline's own containers (panel, its database, Traefik), whatever the current naming.
const SYSTEM = /^(skyline|dokploy)(-(postgres|redis|traefik(-previous|-next)?))?$/;

function useOwners() {
	const { envs } = useWorkspaceEnvs();
	const byApp = useMemo(() => {
		const m = new Map<string, { name: string; where: string; href: string }>();
		for (const e of envs)
			for (const s of e.services)
				if (s.appName) m.set(s.appName, { name: s.name, where: `${e.project.name} · ${e.env.name}`, href: serviceHref(e.project.projectId, s, "deployments", { environmentId: e.env.environmentId }) });
		return m;
	}, [envs]);
	return (c: Ctr): Owner => {
		const svc = (c.swarmService && byApp.get(c.swarmService)) || (c.composeProject && byApp.get(c.composeProject));
		if (svc) return { kind: c.swarmService ? "service" : "compose", ...svc };
		const base = c.swarmService ?? c.name.split(".")[0] ?? c.name;
		if (SYSTEM.test(base)) return { kind: "system", name: "Skyline" };
		return { kind: "none", name: c.composeProject ?? "—" };
	};
}

function Confirm({ title, children, typed, action, busy, onConfirm, onClose }: { title: string; children: ReactNode; typed?: string; action: string; busy: boolean; onConfirm: () => void; onClose: () => void }) {
	const [text, setText] = useState("");
	const ok = !typed || text.trim() === typed;
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={title} onClose={onClose} danger />
			<div className="dialog-body rwdk-confirm">
				{children}
				{typed && (
					<>
						<label className="field-label" htmlFor="rwdk-typed" style={{ marginTop: 20 }}>Type <b className="mono" style={{ color: "var(--fg)" }}>{typed}</b> to confirm</label>
						<input id="rwdk-typed" className="input sm" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} />
					</>
				)}
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn danger" disabled={!ok || busy} onClick={onConfirm}>{busy ? "Working…" : action}</button>
			</div>
		</Dialog>
	);
}

type CleanKind = "containers" | "images" | "volumes" | "builder";

export function DockerPage() {
	const me = useMe();
	const admin = me.role === "owner" || me.role === "admin";
	return (
		<main className="rwws-wsp rwws-root rwws-lg rwdk">
			<div className="rwws-head t32">
				<h1 className="rwws-title">Docker</h1>
				<p className="rwws-desc rwdk-sub">Containers, images and volumes on this machine, including the ones Skyline does not manage.</p>
			</div>
			{me.role && !admin ? (
				<section className="rwws-sec nb"><p className="rwws-desc">Only workspace owners and admins can manage Docker.</p></section>
			) : me.role ? (
				<DockerBody />
			) : null}
		</main>
	);
}

function DockerBody() {
	const utils = api.useUtils();
	const ctrs = api.rw.dockerContainers.useQuery(undefined, { refetchInterval: 10_000 });
	const vols = api.dockerVolume.getVolumes.useQuery({});
	const [tab, setTab] = useState<Tab>("containers");
	const [clean, setClean] = useState<CleanKind | null>(null);
	const [details, setDetails] = useState(false);
	const mounted = useMemo(() => new Set((ctrs.data ?? []).flatMap((c) => c.mounts)), [ctrs.data]);
	const unusedVolumes = (vols.data ?? []).filter((v) => !mounted.has(v.Name)).map((v) => v.Name);
	const refresh = () => Promise.all([utils.rw.dockerContainers.invalidate(), utils.dockerImage.getImages.invalidate(), utils.dockerVolume.invalidate(), utils.dockerDiskUsage.getDiskUsage.invalidate()]);
	return (
		<>
			<DiskUsage onClean={setClean} onDetails={() => setDetails(true)} />
			<section className="rwws-sec nb">
				<div className="rwws-pp-bar rwdk-tabs">
					{(["containers", "images", "volumes"] as const).map((k) => (
						<button key={k} type="button" className={cx("rwws-pp-tab", tab === k && "on")} onClick={() => setTab(k)}>
							{k[0]!.toUpperCase() + k.slice(1)}
							{tab === k && <span className="ind" />}
						</button>
					))}
				</div>
				{tab === "containers" && <Containers ctrs={ctrs.data} loading={ctrs.isLoading} error={ctrs.error?.message} onChanged={refresh} />}
				{tab === "images" && <Images ctrs={ctrs.data ?? []} onChanged={refresh} />}
				{tab === "volumes" && <Volumes ctrs={ctrs.data ?? []} onChanged={refresh} />}
			</section>
			<AutoCleanup />
			{clean && <CleanDialog kind={clean} ctrs={ctrs.data ?? []} unusedVolumes={unusedVolumes} onClose={() => setClean(null)} onDone={refresh} />}
			{details && <DetailsDialog ctrs={ctrs.data ?? []} unusedVolumes={unusedVolumes} onClose={() => setDetails(false)} onDone={refresh} />}
		</>
	);
}

const DF: Record<string, [string, string]> = { Images: ["Images", "in use"], Containers: ["Containers", "running"], "Local Volumes": ["Volumes", "in use"], "Build Cache": ["Build cache", "in use"] };

const UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
/* docker system df prints decimal units, e.g. "4.323GB (26%)". */
const bytesOf = (s?: string) => {
	const m = s?.match(/([\d.]+)\s*([kKMGT]?B)/);
	return m ? Number(m[1]) * (UNITS[m[2]!] ?? 1) : 0;
};
const fmtSize = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} kB` : `${n} B`);
const CLEAN_OF: Record<string, CleanKind> = { Images: "images", Containers: "containers", "Local Volumes": "volumes", "Build Cache": "builder" };

function DiskUsage({ onClean, onDetails }: { onClean: (k: CleanKind) => void; onDetails: () => void }) {
	const du = api.dockerDiskUsage.getDiskUsage.useQuery({}, { refetchInterval: 60_000 });
	return (
		<section className="rwws-sec">
			<div className="rwdk-head">
				<div>
					<h2 className="rwws-h2 sm">Disk usage</h2>
					<p className="rwws-desc">What Docker takes on this machine. Details shows what a cleanup can free.</p>
				</div>
				<button type="button" className="btn" onClick={onDetails}><Info className="lucide" />Details</button>
			</div>
			{du.isLoading ? (
				<div style={{ marginTop: 20 }}><LoadingRows n={1} h={120} /></div>
			) : du.error ? (
				<p className="rwws-err">{du.error.message}</p>
			) : (
				<div className="rwsv-tiles rwdk-tiles">
					{(du.data ?? []).map((d) => {
						const [label] = DF[d.type] ?? [d.type];
						const kind = CLEAN_OF[d.type];
						return (
							<div key={d.type} className="rwsv-tile">
								<div className="l">{label}</div>
								<div className="v">{d.size}</div>
								{kind && (
									<button type="button" className={cx("btn sm", kind === "volumes" && "danger-outline")} onClick={() => onClean(kind)}>
										Clean up{kind === "volumes" ? "…" : ""}
									</button>
								)}
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}

function CleanDialog({ kind, ctrs, unusedVolumes, onClose, onDone }: { kind: CleanKind; ctrs: Ctr[]; unusedVolumes: string[]; onClose: () => void; onDone: () => Promise<unknown> }) {
	const m = {
		containers: api.settings.cleanStoppedContainers.useMutation(),
		images: api.settings.cleanUnusedImages.useMutation(),
		volumes: api.settings.cleanUnusedVolumes.useMutation(),
		builder: api.settings.cleanDockerBuilder.useMutation(),
	}[kind];
	const stopped = ctrs.filter((c) => c.state !== "running");
	const run = async () => {
		try {
			await m.mutateAsync({});
			toast.success("Cleanup done");
			await onDone();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const list = (items: string[], note: string) =>
		items.length ? (
			<ul className="rwdk-list">
				{items.map((n) => <li key={n}><b>{n}</b><span>{note}</span></li>)}
			</ul>
		) : null;
	const body: Record<CleanKind, [string, ReactNode, string, string?]> = {
		containers: [
			"Remove stopped containers?",
			<>
				<p className="rwdk-p">Runs <code>docker container prune</code>. {stopped.length ? `These ${stopped.length} would be removed:` : "No container is stopped right now."}</p>
				{list(stopped.map((c) => c.name), "stopped")}
			</>,
			"Remove Containers",
		],
		images: ["Remove unused images?", <p key="p" className="rwdk-p">Runs <code>docker image prune --all</code> on images unused for 72 h. Rolling back to an old deployment needs a new build afterwards.</p>, "Remove Images"],
		builder: ["Clear the build cache?", <p key="p" className="rwdk-p">Removes build cache older than 72 h. The next builds start from scratch and take longer.</p>, "Clear Cache"],
		volumes: [
			"Delete unused volumes?",
			<>
				<p className="rwdk-p">Runs <code>docker volume prune --all</code>: every volume that no container uses is deleted, named ones included, and its data is gone. {unusedVolumes.length ? `These ${unusedVolumes.length} would be deleted:` : "No volume is unused right now."}</p>
				{list(unusedVolumes, "no container")}
				<div className="rwsv-note"><TriangleAlert className="lucide" /><span>Once the daily cleanup has removed a stopped service&apos;s container, that service&apos;s data volume counts as unused too. Check the names above.</span></div>
			</>,
			unusedVolumes.length === 1 ? "Delete 1 Volume" : `Delete ${unusedVolumes.length} Volumes`,
			unusedVolumes.length ? `delete ${unusedVolumes.length} volume${unusedVolumes.length === 1 ? "" : "s"}` : undefined,
		],
	};
	const [title, content, action, typed] = body[kind];
	return <Confirm title={title} typed={typed} action={action} busy={m.isPending} onConfirm={() => void run()} onClose={onClose}>{content}</Confirm>;
}

type AutoDraft = RouterOutputs["rw"]["dockerCleanup"]["settings"] & { enabled: boolean };
const WEEK: [number, string][] = [[1, "Mon"], [2, "Tue"], [3, "Wed"], [4, "Thu"], [5, "Fri"], [6, "Sat"], [0, "Sun"]];
const AUTO_KINDS: { k: "containers" | "images" | "builder" | "volumes"; title: string; desc: string }[] = [
	{ k: "containers", title: "Stopped containers", desc: "A stopped service loses its old container." },
	{ k: "images", title: "Unused images", desc: "Only images unused for the hours below." },
	{ k: "builder", title: "Build cache", desc: "Only cache unused for the hours below." },
	{ k: "volumes", title: "Unused volumes", desc: "Named ones included: their data is gone for good." },
];
const fmtUtc = (iso: string) => `${new Date(iso).toLocaleString("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} UTC`;
const daysText = (days: number[]) =>
	days.length === 7 ? "Every day" : days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d)) ? "Weekdays" : WEEK.filter(([d]) => days.includes(d)).map(([, l]) => l).join(", ");

function AutoCleanup() {
	const utils = api.useUtils();
	const q = api.rw.dockerCleanup.useQuery(undefined, { retry: false });
	const save = api.rw.setDockerCleanup.useMutation();
	const [draft, setDraft] = useState<AutoDraft | null>(null);
	const real = q.data ? { enabled: q.data.enabled, ...q.data.settings } : null;
	useEffect(() => {
		if (q.data) setDraft({ enabled: q.data.enabled, ...q.data.settings });
	}, [q.data]);
	if (q.error) return <section className="rwws-sec nb"><p className="rwws-err">{q.error.message}</p></section>;
	if (!draft || !real) return <section className="rwws-sec nb"><LoadingRows n={1} h={220} /></section>;
	const set = (patch: Partial<AutoDraft>) => setDraft((d) => (d ? { ...d, ...patch } : d));
	const dirty = JSON.stringify(draft) !== JSON.stringify(real);
	const kinds = AUTO_KINDS.filter((x) => draft[x.k]).length;
	const hoursOk = Number.isInteger(draft.olderThanHours) && draft.olderThanHours >= 1 && draft.olderThanHours <= 720;
	const ok = /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time) && draft.days.length > 0 && hoursOk && (!draft.enabled || kinds > 0);
	const submit = async () => {
		try {
			const next = await save.mutateAsync(draft);
			utils.rw.dockerCleanup.setData(undefined, next);
			toast.success(draft.enabled ? "Automatic cleanup saved" : "Automatic cleanup off");
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const last = q.data?.lastRun;
	return (
		<section className="rwws-sec nb rwdk-auto">
			<div className="rwdk-head">
				<div>
					<h2 className="rwws-h2 sm">Automatic cleanup</h2>
					<p className="rwws-desc">Cleans Docker on this machine on a schedule, with the same commands as the cleanup in Details.</p>
				</div>
				<span className="rwws-chk"><Switch on={draft.enabled} label="Automatic cleanup" onChange={(v) => set({ enabled: v })} />{draft.enabled ? "On" : "Off"}</span>
			</div>
			<div className={cx("rwdk-auto-panel", !draft.enabled && "off")}>
				<div className="rwdk-auto-grid">
					<div>
						<label className="rwws-label" htmlFor="rwdk-auto-time">Time (UTC)</label>
						<input id="rwdk-auto-time" className="input" type="time" value={draft.time} onChange={(e) => set({ time: e.target.value })} />
					</div>
					<div>
						<span className="rwws-label">Days</span>
						<div className="rwdk-days">
							{WEEK.map(([d, l]) => (
								<button
									key={d}
									type="button"
									aria-pressed={draft.days.includes(d)}
									className={cx(draft.days.includes(d) && "on")}
									onClick={() => set({ days: draft.days.includes(d) ? draft.days.filter((x) => x !== d) : [...draft.days, d].sort() })}
								>
									{l}
								</button>
							))}
						</div>
						<p className="rwdk-auto-help">{draft.days.length ? `${daysText(draft.days)} at ${draft.time} UTC` : "Pick at least one day."}</p>
					</div>
				</div>
				<span className="rwws-label" style={{ marginTop: 22 }}>Removes</span>
				<div className="rwdk-auto-kinds">
					{AUTO_KINDS.map((x) => (
						<button key={x.k} type="button" aria-pressed={draft[x.k]} className={cx("rwdk-auto-kind", draft[x.k] && "on", x.k === "volumes" && "danger")} onClick={() => set({ [x.k]: !draft[x.k] })}>
							<span className={cx("checkbox", draft[x.k] && "on")}>{draft[x.k] && <Check className="lucide" />}</span>
							<span className="t"><b>{x.title}</b><small>{x.desc}</small></span>
						</button>
					))}
				</div>
				{draft.volumes && (
					<div className="rwsv-note"><TriangleAlert className="lucide" /><span>Every run deletes the volumes no container uses at that moment, data included. A service you stopped and whose container was removed loses its data.</span></div>
				)}
				{draft.enabled && kinds === 0 && <p className="rwws-err">Pick at least one thing to remove.</p>}
				<div className="rwdk-auto-age">
					<label className="rwws-label" htmlFor="rwdk-auto-hours">Keep images and build cache used in the last</label>
					<div className="row" style={{ gap: 10 }}>
						<input id="rwdk-auto-hours" className="input" type="number" min={1} max={720} value={Number.isFinite(draft.olderThanHours) ? draft.olderThanHours : ""} onChange={(e) => set({ olderThanHours: Number.parseInt(e.target.value, 10) })} />
						<span className="muted">hours</span>
					</div>
					{!hoursOk && <p className="rwws-err">Between 1 and 720 hours.</p>}
				</div>
				<div className="rwdk-auto-foot">
					<span className="rwdk-auto-runs">
						<span><CalendarClock className="lucide" />Next run: {draft.enabled && q.data?.nextRun ? fmtUtc(q.data.nextRun) : "—"}</span>
						<span>
							{last ? (
								last.failed.length ? <><CircleX className="lucide bad" />Last run {fmtUtc(last.at)}: {last.failed.join(", ")} failed</> : <><CircleCheckBig className="lucide ok" />Last run {fmtUtc(last.at)}</>
							) : (
								"Not run yet with these settings"
							)}
						</span>
					</span>
					{dirty && <button type="button" className="btn" onClick={() => setDraft(real)}>Discard</button>}
					<button type="button" className="btn primary" disabled={!dirty || !ok || save.isPending} onClick={() => void submit()}>{save.isPending ? "Saving…" : "Save"}</button>
				</div>
			</div>
		</section>
	);
}

type Step = "containers" | "images" | "builder" | "volumes";
type StepState = "run" | "done" | "error";

/* Same commands as the daily cleanup, one per kind, run in this order so freed containers free their images too. */
const STEPS: { k: Step; title: string; cmd: string; df: string; desc: string }[] = [
	{ k: "containers", title: "Stopped containers", cmd: "docker container prune", df: "Containers", desc: "Containers that are not running. A stopped service loses its old container." },
	{ k: "images", title: "Unused images", cmd: "docker image prune --all --filter until=72h", df: "Images", desc: "Images no container uses, unused for 72 h. Going back to an old deployment then needs a new build." },
	{ k: "builder", title: "Build cache", cmd: "docker builder prune --all --filter until=72h", df: "Build Cache", desc: "Cache older than 72 h. The next builds start from scratch and take longer." },
	{ k: "volumes", title: "Unused volumes", cmd: "docker volume prune --all", df: "Local Volumes", desc: "Volumes no container uses, named ones included. Their data is gone for good." },
];

function DetailsDialog({ ctrs, unusedVolumes, onClose, onDone }: { ctrs: Ctr[]; unusedVolumes: string[]; onClose: () => void; onDone: () => Promise<unknown> }) {
	const du = api.dockerDiskUsage.getDiskUsage.useQuery({});
	const cache = api.dockerDiskUsage.getBuildCache.useQuery({});
	const imgs = api.dockerImage.getImages.useQuery({});
	const m: Record<Step, { mutateAsync: (i: object) => Promise<unknown> }> = {
		containers: api.settings.cleanStoppedContainers.useMutation(),
		images: api.settings.cleanUnusedImages.useMutation(),
		builder: api.settings.cleanDockerBuilder.useMutation(),
		volumes: api.settings.cleanUnusedVolumes.useMutation(),
	};
	const [pick, setPick] = useState<Record<Step, boolean>>({ containers: true, images: true, builder: true, volumes: false });
	const [state, setState] = useState<Partial<Record<Step, StepState>>>({});
	const [typed, setTyped] = useState("");
	const row = (df: string) => du.data?.find((d) => d.type === df);
	const stopped = ctrs.filter((c) => c.state !== "running");
	const untagged = (imgs.data ?? []).filter((i) => i.Repository === "<none>").length;
	const cacheRows = cache.data ?? [];
	const running = Object.values(state).includes("run");
	const finished = Object.keys(state).length > 0 && !running;
	const volWord = `delete ${unusedVolumes.length} volume${unusedVolumes.length === 1 ? "" : "s"}`;
	const picked = STEPS.filter((st) => pick[st.k]);
	const volOk = !pick.volumes || !unusedVolumes.length || typed.trim() === volWord;
	const upTo = picked.reduce((n, st) => n + bytesOf(row(st.df)?.reclaimable), 0);
	const extra: Record<Step, string> = {
		containers: `${stopped.length} stopped`,
		images: imgs.data ? `${untagged} untagged` : "",
		builder: cache.data ? `${cacheRows.length} entries · ${cacheRows.filter((c) => c.inUse).length} in use · ${cacheRows.filter((c) => c.shared).length} shared` : "",
		volumes: `${unusedVolumes.length} unused`,
	};
	const run = async () => {
		setState({});
		let failed = false;
		for (const st of picked) {
			setState((p) => ({ ...p, [st.k]: "run" }));
			try {
				await m[st.k].mutateAsync({});
				setState((p) => ({ ...p, [st.k]: "done" }));
			} catch (e) {
				failed = true;
				setState((p) => ({ ...p, [st.k]: "error" }));
				toast.error(`${st.title}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		await Promise.all([onDone(), du.refetch(), cache.refetch(), imgs.refetch()]);
		setTyped("");
		if (!failed) toast.success("Cleanup done");
	};
	return (
		<Dialog open onClose={onClose} size="wide">
			<DialogHead title="Docker disk usage" onClose={onClose} />
			<div className="dialog-body rwdk-det">
				{du.isLoading ? (
					<div className="skeleton" style={{ height: 180 }} />
				) : du.error ? (
					<p className="rwws-err">{du.error.message}</p>
				) : (
					<div className="rwdk-du">
						<div className="rwdk-du-r h"><span>Kind</span><span>Size</span><span>Items</span><span>In use</span><span>Reclaimable</span></div>
						{STEPS.map((st) => {
							const d = row(st.df);
							if (!d) return null;
							const [label] = DF[st.df] ?? [st.df];
							return (
								<div key={st.k} className="rwdk-du-r">
									<span className="k"><b>{label}</b><small>{extra[st.k]}</small></span>
									<span>{d.size}</span>
									<span>{st.k === "builder" ? cacheRows.length || "—" : d.totalCount}</span>
									<span>{d.active}</span>
									<span className="rec">{d.reclaimable}</span>
								</div>
							);
						})}
					</div>
				)}
				<p className="rwdk-det-note">From <span className="mono">docker system df</span>. Reclaimable counts everything unused; the image and build cache cleanups only take what has been unused for 72 h, so they can free less.</p>
				<h3 className="rwdk-det-h">Clean up</h3>
				<div className="rwdk-opts">
					{STEPS.map((st) => {
						const on = pick[st.k];
						const s2 = state[st.k];
						const d = row(st.df);
						return (
							<div key={st.k} className={cx("rwdk-opt", on && "on", st.k === "volumes" && on && "danger")}>
								<button type="button" className="rwdk-opt-main" aria-pressed={on} disabled={running} onClick={() => setPick((p) => ({ ...p, [st.k]: !p[st.k] }))}>
									<span className={cx("checkbox", on && "on")}>{on && <Check className="lucide" />}</span>
									<span className="t">
										<b>{st.title}</b>
										<small>{st.desc}</small>
										<code>{st.cmd}</code>
									</span>
									<span className="st">
										{s2 === "run" ? <LoaderCircle className="lucide rwx-spin" /> : s2 === "done" ? <CircleCheckBig className="lucide ok" /> : s2 === "error" ? <CircleX className="lucide bad" /> : d ? <>up to <b>{d.reclaimable.split(" ")[0]}</b></> : null}
									</span>
								</button>
								{st.k === "volumes" && on && (
									<div className="rwdk-opt-more">
										{unusedVolumes.length ? (
											<>
												<ul className="rwdk-list">
													{unusedVolumes.map((n) => <li key={n}><b>{n}</b><span>no container</span></li>)}
												</ul>
												<div className="rwsv-note"><TriangleAlert className="lucide" /><span>Once the daily cleanup has removed a stopped service&apos;s container, that service&apos;s data volume counts as unused too. Check the names above.</span></div>
												<label className="field-label" htmlFor="rwdk-det-typed" style={{ marginTop: 14 }}>Type <b className="mono" style={{ color: "var(--fg)" }}>{volWord}</b> to include them</label>
												<input id="rwdk-det-typed" className="input sm" value={typed} autoComplete="off" disabled={running} onChange={(e) => setTyped(e.target.value)} />
											</>
										) : (
											<p className="rwdk-p" style={{ fontSize: 13 }}>No volume is unused right now.</p>
										)}
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
			<div className="dialog-foot">
				<span className="muted grow" style={{ fontSize: 14 }}>{picked.length ? `Frees up to ${fmtSize(upTo)}` : "Pick what to clean"}</span>
				<button type="button" className="btn" onClick={onClose}>{finished ? "Close" : "Cancel"}</button>
				<button type="button" className="btn danger" disabled={!picked.length || !volOk || running} onClick={() => void run()}>
					{running ? "Cleaning…" : <><Sparkles className="lucide" />Clean Up</>}
				</button>
			</div>
		</Dialog>
	);
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
	return (
		<div className="rwws-seg2 rwdk-seg">
			{options.map(([k, l]) => <button key={k} type="button" className={cx(value === k && "on")} onClick={() => onChange(k)}>{l}</button>)}
		</div>
	);
}

function Table({ head, children, empty }: { head: [string, string, string]; children: ReactNode; empty?: ReactNode }) {
	return empty ? (
		<div className="rwdk-empty rwws-tk-empty">{empty}</div>
	) : (
		<div className="rwdk-t">
			<div className="rwdk-r h"><span>{head[0]}</span><span>{head[1]}</span><span>{head[2]}</span><span /></div>
			{children}
		</div>
	);
}

function Containers({ ctrs, loading, error, onChanged }: { ctrs: Ctr[] | undefined; loading: boolean; error?: string; onChanged: () => Promise<unknown> }) {
	const owner = useOwners();
	const [filter, setFilter] = useState<"all" | "running" | "stopped">("all");
	const [q, setQ] = useState("");
	const [open, setOpen] = useState<{ c: Ctr; tab: "overview" | "files" } | null>(null);
	const [confirm, setConfirm] = useState<{ c: Ctr; act: "restart" | "remove" | "kill" } | null>(null);
	const restart = api.docker.restartContainer.useMutation();
	const start = api.docker.startContainer.useMutation();
	const stop = api.docker.stopContainer.useMutation();
	const kill = api.docker.killContainer.useMutation();
	const remove = api.docker.removeContainer.useMutation();
	const act = async (c: Ctr, a: "restart" | "start" | "stop" | "kill" | "remove") => {
		const m = { restart, start, stop, kill, remove }[a];
		try {
			await m.mutateAsync({ containerId: c.containerId });
			toast.success(`${c.name}: ${a === "stop" ? "stopped" : a === "kill" ? "killed" : a === "remove" ? "removed" : a === "start" ? "started" : "restarted"}`);
			setConfirm(null);
			await onChanged();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	if (error) return <p className="rwws-err">{error}</p>;
	const term = q.trim().toLowerCase();
	const rows = (ctrs ?? [])
		.filter((c) => (filter === "all" ? true : filter === "running" ? c.state === "running" : c.state !== "running"))
		.filter((c) => !term || `${c.name} ${c.image}`.toLowerCase().includes(term))
		.sort((a, b) => Number(b.state === "running") - Number(a.state === "running") || a.name.localeCompare(b.name));
	return (
		<>
			<div className="rwdk-tools">
				<Seg value={filter} onChange={setFilter} options={[["all", "All"], ["running", "Running"], ["stopped", "Stopped"]]} />
				<input className="input" placeholder="Filter by name or image" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter containers" />
			</div>
			{loading ? (
				<div style={{ marginTop: 12 }}><LoadingRows n={4} h={56} /></div>
			) : (
				<Table head={["Container", "Belongs to", "Status"]} empty={!rows.length ? <><Info className="lucide" /><h3>No containers</h3><p>{filter === "stopped" ? "No container is stopped." : "Nothing matches the filter."}</p></> : undefined}>
					{rows.map((c) => {
						const o = owner(c);
						const running = c.state === "running";
						return (
							<div key={c.containerId} className="rwdk-r">
								<span className="rwdk-n">
									<span className={cx("dot", running ? "green" : "gray")} />
									<span>
										<button type="button" className="b" onClick={() => setOpen({ c, tab: "files" })}>{c.name}</button>
										<small>{c.image}{c.ports ? ` · ${c.ports}` : ""}</small>
									</span>
								</span>
								<span className="rwdk-o">
									{o.kind === "system" ? (
										<><span className="mch-role">Skyline</span>{c.state === "running" ? "system" : "old task"}</>
									) : o.href ? (
										<><Link href={o.href}>{o.name}</Link> · {o.kind === "compose" ? "compose" : o.where}</>
									) : (
										<span className="muted">{o.name}</span>
									)}
								</span>
								<span className="rwdk-s">{c.status}</span>
								<Menu label={`${c.name} actions`} triggerClassName="icon-btn" align="right" width={260} trigger={<EllipsisVertical className="lucide" />}>
									{running && o.kind !== "system" && <button type="button" className="mi" onClick={() => void act(c, "restart")}><RotateCw className="lucide" />Restart</button>}
									{running && o.kind === "system" && <button type="button" className="mi" onClick={() => setConfirm({ c, act: "restart" })}><RotateCw className="lucide" />Restart…</button>}
									{!running && o.kind !== "system" && <button type="button" className="mi" onClick={() => void act(c, "start")}><Play className="lucide" />Start</button>}
									{running && (o.kind === "compose" || o.kind === "none") && <button type="button" className="mi" onClick={() => void act(c, "stop")}><Square className="lucide" />Stop</button>}
									{running && (o.kind === "compose" || o.kind === "none") && <button type="button" className="mi" onClick={() => setConfirm({ c, act: "kill" })}><OctagonX className="lucide" />Kill…</button>}
									{o.href && <Link className="mi" href={o.href}><ExternalLink className="lucide" />Open service</Link>}
									<div className="msep" />
									<button type="button" className="mi" onClick={() => setOpen({ c, tab: "overview" })}><Info className="lucide" />Inspect</button>
									<button type="button" className="mi" onClick={() => setOpen({ c, tab: "files" })}><FolderOpen className="lucide" />Files</button>
									{(o.kind !== "system" || !running) && (o.kind !== "service" || !running) && (
										<>
											<div className="msep" />
											<button type="button" className="mi danger" onClick={() => setConfirm({ c, act: "remove" })}><Trash2 className="lucide" />Remove…</button>
										</>
									)}
									{o.kind === "service" && running && <div className="rwdk-hint">Stop it from the service: Swarm would start this container again.</div>}
									{o.kind === "system" && running && <div className="rwdk-hint">Skyline&apos;s own container: stop and remove are not offered here.</div>}
								</Menu>
							</div>
						);
					})}
				</Table>
			)}
			{open && <ContainerDialog c={open.c} tab={open.tab} onClose={() => setOpen(null)} />}
			{confirm && (
				<Confirm
					title={confirm.act === "restart" ? `Restart ${confirm.c.name}?` : confirm.act === "kill" ? `Kill ${confirm.c.name}?` : `Remove ${confirm.c.name}?`}
					action={confirm.act === "restart" ? "Restart" : confirm.act === "kill" ? "Kill" : "Remove"}
					busy={restart.isPending || kill.isPending || remove.isPending}
					onConfirm={() => void act(confirm.c, confirm.act)}
					onClose={() => setConfirm(null)}
				>
					<p className="rwdk-p">
						{confirm.act === "restart"
							? "This is one of Skyline's own containers: the panel, its database or Traefik can be unreachable for a few seconds."
							: confirm.act === "kill"
								? "Sends SIGKILL: the process stops at once, without a chance to save its work."
								: "Runs docker rm -f: the container goes, its volumes stay. Anything written outside a volume is lost."}
					</p>
				</Confirm>
			)}
		</>
	);
}

type Img = RouterOutputs["dockerImage"]["getImages"][number];
const imgRef = (i: Img) => (i.Repository === "<none>" ? i.ID : `${i.Repository}:${i.Tag}`);
const usesImage = (c: Ctr, i: Img) => {
	const id = i.ID.replace(/^sha256:/, "");
	return c.image === `${i.Repository}:${i.Tag}` || (i.Tag === "latest" && c.image === i.Repository) || c.image.replace(/^sha256:/, "").startsWith(id);
};

function Images({ ctrs, onChanged }: { ctrs: Ctr[]; onChanged: () => Promise<unknown> }) {
	const imgs = api.dockerImage.getImages.useQuery({});
	const removeImage = api.dockerImage.removeImage.useMutation();
	const [filter, setFilter] = useState<"all" | "used" | "unused">("all");
	const [q, setQ] = useState("");
	const [failed, setFailed] = useState<{ img: Img; message: string } | null>(null);
	const rm = async (i: Img, force = false) => {
		try {
			await removeImage.mutateAsync({ repository: i.Repository, tag: i.Tag, id: i.ID, force });
			toast.success(`${imgRef(i)} removed`);
			setFailed(null);
			await Promise.all([imgs.refetch(), onChanged()]);
		} catch (e) {
			setFailed({ img: i, message: e instanceof Error ? e.message : String(e) });
		}
	};
	const term = q.trim().toLowerCase();
	const rows = (imgs.data ?? [])
		.map((i) => ({ i, users: ctrs.filter((c) => usesImage(c, i)) }))
		.filter(({ users }) => (filter === "all" ? true : filter === "used" ? users.length > 0 : users.length === 0))
		.filter(({ i }) => !term || imgRef(i).toLowerCase().includes(term));
	return (
		<>
			<div className="rwdk-tools">
				<Seg value={filter} onChange={setFilter} options={[["all", "All"], ["used", "In use"], ["unused", "Unused"]]} />
				<input className="input" placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter images" />
			</div>
			{failed && (
				<div className="rwws-ban-red rwdk-ban">
					<div className="top"><CircleAlert className="lucide" /><b>Couldn&apos;t remove {imgRef(failed.img)}</b></div>
					<p className="msg">{failed.message}</p>
					<div className="acts">
						<button type="button" className="btn danger-outline" disabled={removeImage.isPending} onClick={() => void rm(failed.img, true)}>Force remove</button>
						<button type="button" className="btn ghost" onClick={() => setFailed(null)}>Dismiss</button>
					</div>
				</div>
			)}
			{imgs.isLoading ? (
				<div style={{ marginTop: 12 }}><LoadingRows n={4} h={56} /></div>
			) : imgs.error ? (
				<p className="rwws-err">{imgs.error.message}</p>
			) : (
				<Table head={["Image", "Used by", "Size"]} empty={!rows.length ? <><Sparkles className="lucide" /><h3>{filter === "unused" ? "No unused images" : "No images"}</h3><p>{filter === "unused" ? "Every image belongs to a container. Nothing to clean." : "Nothing matches the filter."}</p></> : undefined}>
					{rows.map(({ i, users }) => (
						<div key={`${i.ID}-${i.Repository}-${i.Tag}`} className={cx("rwdk-r", failed?.img.ID === i.ID && "hot")}>
							<span className="rwdk-n">
								<span className="rwdk-ic"><Layers className="lucide" /></span>
								<span><b>{i.Repository === "<none>" ? "untagged image" : `${i.Repository}:${i.Tag}`}</b><small>{i.ID.replace(/^sha256:/, "").slice(0, 12)} · {i.CreatedSince}</small></span>
							</span>
							<span className="rwdk-o">
								{users.length ? users.map((u) => u.name).join(", ") : <span className="un">Unused</span>}
								{users.length > 0 && users.every((u) => u.state !== "running") && <span className="un"> (stopped)</span>}
							</span>
							<span className="rwdk-s">{i.Size}</span>
							<Menu label={`${imgRef(i)} actions`} triggerClassName="icon-btn" align="right" width={200} trigger={<EllipsisVertical className="lucide" />}>
								<button type="button" className="mi danger" onClick={() => void rm(i)}><Trash2 className="lucide" />Remove</button>
								<button type="button" className="mi danger" onClick={() => void rm(i, true)}><Trash2 className="lucide" />Force remove</button>
							</Menu>
						</div>
					))}
				</Table>
			)}
		</>
	);
}

function Volumes({ ctrs, onChanged }: { ctrs: Ctr[]; onChanged: () => Promise<unknown> }) {
	const owner = useOwners();
	const vols = api.dockerVolume.getVolumes.useQuery({});
	const sizes = api.dockerVolume.getVolumesSize.useQuery({}, { staleTime: 120_000 });
	const removeVolume = api.dockerVolume.removeVolume.useMutation();
	const [filter, setFilter] = useState<"all" | "used" | "unused">("all");
	const [q, setQ] = useState("");
	const [browse, setBrowse] = useState<string | null>(null);
	const [del, setDel] = useState<string | null>(null);
	const size = new Map((sizes.data ?? []).map((s) => [s.name, s.size]));
	const term = q.trim().toLowerCase();
	const rows = (vols.data ?? [])
		.map((v) => ({ v, users: ctrs.filter((c) => c.mounts.includes(v.Name)) }))
		.filter(({ users }) => (filter === "all" ? true : filter === "used" ? users.length > 0 : users.length === 0))
		.filter(({ v }) => !term || v.Name.toLowerCase().includes(term));
	const rm = async (name: string) => {
		try {
			await removeVolume.mutateAsync({ volumeName: name });
			toast.success(`${name} deleted`);
			setDel(null);
			await Promise.all([vols.refetch(), onChanged()]);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<>
			<div className="rwdk-tools">
				<Seg value={filter} onChange={setFilter} options={[["all", "All"], ["used", "In use"], ["unused", "Unused"]]} />
				<input className="input" placeholder="Filter by name" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter volumes" />
			</div>
			{vols.isLoading ? (
				<div style={{ marginTop: 12 }}><LoadingRows n={4} h={56} /></div>
			) : vols.error ? (
				<p className="rwws-err">{vols.error.message}</p>
			) : (
				<Table head={["Volume", "Used by", "Size"]} empty={!rows.length ? <><HardDrive className="lucide" /><h3>{filter === "unused" ? "No unused volumes" : "No volumes"}</h3><p>{filter === "unused" ? "Every volume is mounted by a container." : "Nothing matches the filter."}</p></> : undefined}>
					{rows.map(({ v, users }) => {
						const o = users[0] ? owner(users[0]) : null;
						return (
							<div key={v.Name} className="rwdk-r">
								<span className="rwdk-n">
									<span className="rwdk-ic"><HardDrive className="lucide" /></span>
									<span><b>{v.Name}</b><small>{v.Driver}{users.length ? ` · ${users.length} container${users.length === 1 ? "" : "s"}` : ""}</small></span>
								</span>
								<span className="rwdk-o">
									{!users.length ? (
										<span className="un">Unused</span>
									) : o?.kind === "system" ? (
										<><span className="mch-role">Skyline</span>{users.map((u) => u.name).join(", ")}</>
									) : o?.href ? (
										<><Link href={o.href}>{o.name}</Link>{users.every((u) => u.state !== "running") && <span className="un"> · container stopped</span>}</>
									) : (
										users.map((u) => u.name).join(", ")
									)}
								</span>
								<span className="rwdk-s">{size.get(v.Name) ?? (sizes.isLoading ? "…" : "—")}</span>
								<Menu label={`${v.Name} actions`} triggerClassName="icon-btn" align="right" width={230} trigger={<EllipsisVertical className="lucide" />}>
									<button type="button" className="mi" onClick={() => setBrowse(v.Name)}><FolderOpen className="lucide" />Browse files (read-only)</button>
									{!users.length && (
										<>
											<div className="msep" />
											<button type="button" className="mi danger" onClick={() => setDel(v.Name)}><Trash2 className="lucide" />Delete…</button>
										</>
									)}
									{users.length > 0 && <div className="rwdk-hint">Mounted by a container: remove that first to delete it.</div>}
								</Menu>
							</div>
						);
					})}
				</Table>
			)}
			{browse && <VolumeFilesDialog volumeName={browse} onClose={() => setBrowse(null)} />}
			{del && (
				<Confirm title={`Delete ${del}?`} typed={del} action="Delete Volume" busy={removeVolume.isPending} onConfirm={() => void rm(del)} onClose={() => setDel(null)}>
					<p className="rwdk-p">No container uses it, and its data is gone for good once deleted.</p>
				</Confirm>
			)}
		</>
	);
}
