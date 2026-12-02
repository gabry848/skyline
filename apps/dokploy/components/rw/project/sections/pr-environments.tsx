import { Camera, EllipsisVertical, ExternalLink, GitPullRequest, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, cx, fmtDate } from "../../lib";
import { Dialog, DialogHead, Menu, Switch } from "../../ui";
import { useProject } from "../context";
import { fmtBytes } from "./observability";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Snapshot = {
	id: string;
	environmentId: string;
	label: string | null;
	status: string;
	error: string | null;
	createdAt: string | Date;
	items: { key: string; type: string; name: string; bytes: number | null; error: string | null; file: string | null }[];
};

const snapBytes = (s: Snapshot) => s.items.reduce((n, i) => n + (i.bytes ?? 0), 0);
const snapName = (s: Snapshot) => s.label || `Snapshot ${fmtDate(s.createdAt)}`;

/* Pull requests deploy into one persistent development environment, a copy of production
   with its own services and databases; production never receives them. */
export function PrEnvironments({ onEnvironmentsChanged }: { onEnvironmentsChanged: () => Promise<unknown> }) {
	const { projectId } = useProject();
	const utils = api.useUtils();
	const q = api.rw.prEnvironments.useQuery(
		{ projectId },
		{ refetchInterval: (query) => (query.state.data?.lastReset?.status === "running" ? 4000 : false) },
	);
	const snaps = api.rw.prSnapshots.useQuery(
		{ projectId },
		{ refetchInterval: (query) => ((query.state.data as Snapshot[] | undefined)?.some((s) => s.status === "creating") ? 3000 : false) },
	);
	const setEnabled = api.rw.prSetEnabled.useMutation();
	const update = api.rw.prUpdate.useMutation();
	const sync = api.rw.prSync.useMutation();
	const reset = api.rw.prResetDatabases.useMutation();
	const [createOpen, setCreateOpen] = useState(false);
	const [branchOpen, setBranchOpen] = useState(false);
	const [dbOpen, setDbOpen] = useState(false);
	const [confirmReset, setConfirmReset] = useState(false);
	const [resetTyped, setResetTyped] = useState("");
	const [report, setReport] = useState<{ copied: number; skipped: string[] } | null>(null);
	const refresh = () => Promise.all([utils.rw.prEnvironments.invalidate({ projectId }), utils.rw.prSnapshots.invalidate({ projectId })]);

	const d = q.data;
	const snapshots = (snaps.data ?? []) as Snapshot[];
	const chosen = snapshots.find((s) => s.id === d?.snapshotId) ?? null;
	const missing = d?.services.filter((s) => !s.devKey) ?? [];
	const prServices = d?.services.filter((s) => s.devKey && s.eligible) ?? [];

	return (
		<section className="rwps-sec line">
			<h2>PR Environments</h2>
			<p className="rwps-desc">
				Pull requests are deployed into a <b>development</b> environment: a copy of production with its own services and databases. Each open pull request gets a URL of its own, and production never receives pull requests.
			</p>
			{!d ? (
				<div className="skeleton" style={{ height: 61, maxWidth: 768 }} />
			) : !d.development ? (
				<button type="button" className="btn" onClick={() => setCreateOpen(true)}>
					Enable PR Environments
				</button>
			) : (
				<div className="rwps-pr">
					<div className="rwps-tk-list">
						<div className="rwps-tk-row">
							<GitPullRequest className="lucide tk-ico" />
							<div className="rwps-pr-txt">
								<div className="t">Deploy pull requests</div>
								<div className="s">
									{d.enabled
										? `On for ${prServices.filter((s) => s.enabled).length} of ${prServices.length} GitHub service${prServices.length === 1 ? "" : "s"}`
										: "Off: new pull requests are not deployed. The development environment is kept."}
								</div>
							</div>
							<Switch
								label="Deploy pull requests"
								on={d.enabled}
								onChange={async (v) => {
									try {
										await setEnabled.mutateAsync({ projectId, enabled: v });
										toast.success(v ? "PR Environments on" : "PR Environments off");
										await refresh();
									} catch (e) {
										toast.error(errMsg(e));
									}
								}}
							/>
						</div>
						<div className="rwps-tk-row">
							<span className="rwps-pr-k">Environment</span>
							<div className="rwps-pr-txt">
								<Link className="rwps-link" href={`/project/${projectId}?environmentId=${d.development.environmentId}`}>
									{d.development.name}
								</Link>
								<div className="s">Copy of {d.production?.name ?? "production"}</div>
							</div>
							{missing.length > 0 && (
								<button
									type="button"
									className="btn sm"
									disabled={sync.isPending}
									title={missing.map((m) => m.name).join(", ")}
									onClick={async () => {
										try {
											const r = await sync.mutateAsync({ projectId });
											setReport({ copied: r.copied.length, skipped: r.skipped });
											await Promise.all([refresh(), onEnvironmentsChanged()]);
										} catch (e) {
											toast.error(errMsg(e));
										}
									}}
								>
									<Plus className="lucide" />
									Copy {missing.length} new service{missing.length === 1 ? "" : "s"}
								</button>
							)}
						</div>
						<div className="rwps-tk-row">
							<span className="rwps-pr-k">Branch</span>
							<div className="rwps-pr-txt">
								{d.branch ? <span className="mono">{d.branch}</span> : <span>Same branch as production</span>}
								<div className="s">Pull requests that target this branch or the production branch are deployed.</div>
							</div>
							<button type="button" className="btn sm" onClick={() => setBranchOpen(true)}>
								Change
							</button>
						</div>
						<div className="rwps-tk-row">
							<span className="rwps-pr-k">Databases</span>
							<div className="rwps-pr-txt">
								{d.databases === "snapshot" ? (
									chosen ? (
										<span>
											From <b>{snapName(chosen)}</b> <span className="muted">· {fmtBytes(snapBytes(chosen))}</span>
										</span>
									) : (
										<span style={{ color: "var(--red-text)" }}>The chosen snapshot no longer exists</span>
									)
								) : (
									<span>Start empty</span>
								)}
								<div className="s">
									{d.lastReset
										? d.lastReset.status === "running"
											? "Resetting now…"
											: `Last reset ${ago(d.lastReset.finishedAt)} (${d.lastReset.reason}): ${d.lastReset.results.filter((r) => r.ok).length} of ${d.lastReset.results.length} ok${d.lastReset.results.some((r) => !r.ok) ? ` · failed: ${d.lastReset.results.filter((r) => !r.ok).map((r) => r.name).join(", ")}` : ""}`
										: "Not reset yet"}
								</div>
							</div>
							<button type="button" className="btn sm" onClick={() => setDbOpen(true)}>
								Change
							</button>
							<button type="button" className="btn sm" disabled={reset.isPending || d.lastReset?.status === "running"} onClick={() => { setResetTyped(""); setConfirmReset(true); }}>
								<RotateCcw className="lucide" />
								Reset now
							</button>
						</div>
						<div className="rwps-tk-row">
							<span className="rwps-pr-k">On new PR</span>
							<div className="rwps-pr-txt">
								<span>Reset the databases when a pull request is opened</span>
								<div className="s">They go back to {d.databases === "snapshot" ? "the snapshot" : "empty"} before the pull request is deployed.</div>
							</div>
							<Switch
								label="Reset the databases when a pull request is opened"
								on={d.resetOnPullRequest}
								onChange={async (v) => {
									try {
										await update.mutateAsync({ projectId, resetOnPullRequest: v });
										await refresh();
									} catch (e) {
										toast.error(errMsg(e));
									}
								}}
							/>
						</div>
					</div>
					{d.lastReset?.results.some((r) => !r.ok) && d.lastReset.status === "done" && (
						<div className="rwps-pr-err">
							{d.lastReset.results
								.filter((r) => !r.ok)
								.map((r) => (
									<div key={r.key}>
										<b>{r.name}</b>: <span className="mono">{r.message}</span>
									</div>
								))}
						</div>
					)}
					<PullRequests previews={d.previews} wildcard={d.wildcard} onChange={refresh} />
				</div>
			)}
			<Snapshots
				snapshots={snapshots}
				loading={snaps.isLoading}
				production={d?.production ?? null}
				development={d?.development ?? null}
				inUse={d?.databases === "snapshot" ? d.snapshotId : null}
				onChange={refresh}
			/>
			{d && (
				<CreateDialog
					open={createOpen}
					onClose={() => setCreateOpen(false)}
					snapshots={snapshots.filter((s) => s.status === "ready")}
					onCreated={async (r) => {
						setCreateOpen(false);
						setReport({ copied: r.copied.length, skipped: r.skipped });
						await Promise.all([refresh(), onEnvironmentsChanged()]);
					}}
				/>
			)}
			{d?.development && (
				<>
					<BranchDialog open={branchOpen} onClose={() => setBranchOpen(false)} branch={d.branch} onSaved={refresh} />
					<DatabasesDialog
						open={dbOpen}
						onClose={() => setDbOpen(false)}
						mode={d.databases}
						snapshotId={d.snapshotId}
						snapshots={snapshots.filter((s) => s.status === "ready")}
						onSaved={refresh}
					/>
				</>
			)}
			<Dialog open={confirmReset} onClose={() => setConfirmReset(false)}>
				<DialogHead title="Reset development databases" danger onClose={() => setConfirmReset(false)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: 0 }}>
						Every database in <b style={{ color: "var(--fg)" }}>{d?.development?.name}</b> is re-created with a new, empty volume
						{d?.databases === "snapshot" && chosen ? <> and then filled from <b style={{ color: "var(--fg)" }}>{snapName(chosen)}</b></> : null}. Data written in development is lost. Production is not touched.
					</p>
					<label className="rwx-field" style={{ margin: "16px 0 0" }}>
						<span className="field-label">Type <b className="mono" style={{ color: "var(--fg)" }}>{d?.development?.name}</b> to confirm</span>
						<input className="input sm" autoComplete="off" autoFocus placeholder={d?.development?.name ?? ""} value={resetTyped} onChange={(e) => setResetTyped(e.target.value)} />
					</label>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setConfirmReset(false)}>
						Cancel
					</button>
					<button
						type="button"
						className="btn danger"
						disabled={!d?.development?.name || resetTyped !== d.development.name}
						onClick={async () => {
							try {
								await reset.mutateAsync({ projectId });
								setConfirmReset(false);
								toast.success("Resetting development databases");
								setTimeout(() => void refresh(), 800);
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						Reset databases
					</button>
				</div>
			</Dialog>
			<Dialog open={!!report} onClose={() => setReport(null)}>
				<DialogHead title="Development environment" onClose={() => setReport(null)} />
				<div className="dialog-body">
					<p style={{ margin: "0 0 12px" }}>
						{report?.copied ?? 0} service{report?.copied === 1 ? "" : "s"} copied from production. Nothing was deployed yet: open the environment and press <b>Deploy</b> to start it.
					</p>
					{!!report?.skipped.length && (
						<>
							<p className="muted" style={{ margin: "0 0 8px" }}>Not copied:</p>
							<ul className="rwps-pr-skipped">
								{report.skipped.map((s) => (
									<li key={s}>{s}</li>
								))}
							</ul>
						</>
					)}
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn primary" onClick={() => setReport(null)}>
						OK
					</button>
				</div>
			</Dialog>
		</section>
	);
}

type Preview = {
	previewDeploymentId: string;
	serviceName: string;
	pullRequestNumber: string;
	pullRequestTitle: string;
	pullRequestURL: string;
	branch: string;
	status: string | null;
	url: string | null;
	createdAt: string;
};

const PREVIEW_BADGE: Record<string, [string, string]> = {
	done: ["active", "Online"],
	running: ["building", "Building"],
	error: ["failed", "Failed"],
	idle: ["neutral", "Queued"],
};

function PullRequests({ previews, wildcard, onChange }: { previews: Preview[]; wildcard: string | null; onChange: () => Promise<unknown> }) {
	const redeploy = api.previewDeployment.redeploy.useMutation();
	const remove = api.previewDeployment.delete.useMutation();
	return (
		<div style={{ marginTop: 32 }}>
			<h3 className="rwps-pr-h3">Open pull requests</h3>
			{previews.length === 0 ? (
				<p className="muted" style={{ margin: 0 }}>
					No pull request deployed yet. Open one on GitHub against a service of this project.
					{!wildcard && " Preview URLs use sslip.io because no wildcard domain is configured."}
				</p>
			) : (
				<div className="rwps-tk-list">
					{previews.map((p) => {
						const [cls, label] = PREVIEW_BADGE[p.status ?? "idle"] ?? PREVIEW_BADGE.idle!;
						return (
							<div key={p.previewDeploymentId} className="rwps-tk-row">
								<GitPullRequest className="lucide tk-ico" />
								<div className="rwps-pr-txt">
									<div className="t">
										<a className="rwps-link" href={p.pullRequestURL} target="_blank" rel="noreferrer">
											#{p.pullRequestNumber} {p.pullRequestTitle}
										</a>
									</div>
									<div className="s">
										{p.serviceName} · <span className="mono">{p.branch}</span> · {ago(p.createdAt)}
										{p.url && (
											<>
												{" · "}
												<a className="rwps-link" href={p.url} target="_blank" rel="noreferrer">
													{p.url.replace(/^https?:\/\//, "")}
													<ExternalLink className="lucide" />
												</a>
											</>
										)}
									</div>
								</div>
								<span className={cx("badge", cls)}>{label}</span>
								<Menu label="Pull request actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
									<button
										type="button"
										className="mi"
										onClick={async () => {
											try {
												await redeploy.mutateAsync({ previewDeploymentId: p.previewDeploymentId });
												toast.success(`Redeploying #${p.pullRequestNumber}`);
												await onChange();
											} catch (e) {
												toast.error(errMsg(e));
											}
										}}
									>
										<RefreshCw className="lucide" />
										Redeploy
									</button>
									<div className="msep" />
									<button
										type="button"
										className="mi danger"
										onClick={async () => {
											try {
												await remove.mutateAsync({ previewDeploymentId: p.previewDeploymentId });
												toast.success(`Removed #${p.pullRequestNumber}`);
												await onChange();
											} catch (e) {
												toast.error(errMsg(e));
											}
										}}
									>
										<Trash2 className="lucide" />
										Remove deployment
									</button>
								</Menu>
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

function Snapshots({
	snapshots,
	loading,
	production,
	development,
	inUse,
	onChange,
}: {
	snapshots: Snapshot[];
	loading: boolean;
	production: { environmentId: string; name: string } | null;
	development: { environmentId: string; name: string } | null;
	inUse: string | null;
	onChange: () => Promise<unknown>;
}) {
	const { projectId } = useProject();
	const create = api.rw.prCreateSnapshot.useMutation();
	const remove = api.rw.prDeleteSnapshot.useMutation();
	const [open, setOpen] = useState(false);
	const [label, setLabel] = useState("");
	const [from, setFrom] = useState<string | null>(null);
	const envs = [production, development].filter((e): e is { environmentId: string; name: string } => !!e);
	const source = from ?? production?.environmentId ?? null;
	const envName = (id: string) => envs.find((e) => e.environmentId === id)?.name ?? "deleted environment";
	return (
		<div style={{ marginTop: 32 }}>
			<h3 className="rwps-pr-h3">Database snapshots</h3>
			<p className="rwps-desc" style={{ marginBottom: 16 }}>
				A snapshot is a dump of the Postgres, MySQL, MariaDB and MongoDB databases of an environment, kept on the server. The development databases can start from one, every time they are reset. Redis and libSQL always start empty.
			</p>
			{loading ? null : snapshots.length > 0 && (
				<div className="rwps-tk-list" style={{ marginBottom: 16 }}>
					{snapshots.map((s) => (
						<div key={s.id} className="rwps-tk-row">
							<Camera className="lucide tk-ico" />
							<div className="rwps-pr-txt">
								<div className="t">
									{snapName(s)}
									{s.id === inUse && <span className="muted" style={{ fontSize: 13, marginLeft: 8 }}>used by development</span>}
								</div>
								<div className="s">
									{s.status === "creating"
										? "Dumping…"
										: `${envName(s.environmentId)} · ${fmtDate(s.createdAt)} · ${s.items.filter((i) => i.file).length} of ${s.items.length} database${s.items.length === 1 ? "" : "s"} · ${fmtBytes(snapBytes(s))}`}
								</div>
								{s.items
									.filter((i) => i.error)
									.map((i) => (
										<div key={i.key} className="s" style={{ color: "var(--red-text)" }}>
											{i.name}: {i.error}
										</div>
									))}
							</div>
							<span className={cx("badge", s.status === "ready" ? "active" : s.status === "creating" ? "building" : "failed")}>
								{s.status === "ready" ? "Ready" : s.status === "creating" ? "Creating" : "Failed"}
							</span>
							<Menu label="Snapshot actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
								<button
									type="button"
									className="mi danger"
									onClick={async () => {
										try {
											await remove.mutateAsync({ projectId, snapshotId: s.id });
											toast.success("Snapshot deleted");
											await onChange();
										} catch (e) {
											toast.error(errMsg(e));
										}
									}}
								>
									<Trash2 className="lucide" />
									Delete snapshot
								</button>
							</Menu>
						</div>
					))}
				</div>
			)}
			<button type="button" className="btn" disabled={!envs.length} onClick={() => setOpen(true)}>
				<Camera className="lucide" />
				Take snapshot
			</button>
			<Dialog open={open} onClose={() => setOpen(false)}>
				<DialogHead title="Take snapshot" onClose={() => setOpen(false)} />
				<div className="dialog-body">
					<span className="field-label">Databases of</span>
					<div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 16 }}>
						{envs.map((e) => (
							<button key={e.environmentId} type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setFrom(e.environmentId)}>
								<span className={cx("radio", source === e.environmentId && "on")} />
								{e.name}
							</button>
						))}
					</div>
					<span className="field-label">Name (optional)</span>
					<input className="input sm" placeholder="before migration 42" value={label} onChange={(e) => setLabel(e.target.value)} />
					<p className="muted" style={{ margin: "12px 0 0", fontSize: 13 }}>
						The databases keep running while they are dumped.
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setOpen(false)}>
						Cancel
					</button>
					<button
						type="button"
						className="btn primary"
						disabled={!source || create.isPending}
						onClick={async () => {
							if (!source) return;
							try {
								await create.mutateAsync({ projectId, environmentId: source, label: label.trim() || null });
								toast.success("Taking snapshot");
								setOpen(false);
								setLabel("");
								await onChange();
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						Take snapshot
					</button>
				</div>
			</Dialog>
		</div>
	);
}

function SnapshotChoice({
	mode,
	setMode,
	snapshotId,
	setSnapshotId,
	snapshots,
}: {
	mode: "empty" | "snapshot";
	setMode: (m: "empty" | "snapshot") => void;
	snapshotId: string | null;
	setSnapshotId: (id: string) => void;
	snapshots: Snapshot[];
}) {
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
			<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setMode("empty")}>
				<span className={cx("radio", mode === "empty" && "on")} />
				Start empty
			</button>
			<button
				type="button"
				className="row rwps-plain"
				style={{ cursor: snapshots.length ? "pointer" : "not-allowed", opacity: snapshots.length ? 1 : 0.5 }}
				onClick={() => snapshots.length && setMode("snapshot")}
				title={snapshots.length ? undefined : "Take a snapshot first"}
			>
				<span className={cx("radio", mode === "snapshot" && "on")} />
				Restore a snapshot{!snapshots.length && <span className="muted"> (take one first)</span>}
			</button>
			{mode === "snapshot" && (
				<div style={{ display: "flex", flexDirection: "column", gap: 8, paddingLeft: 28 }}>
					{snapshots.map((s) => (
						<button key={s.id} type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setSnapshotId(s.id)}>
							<span className={cx("radio", snapshotId === s.id && "on")} />
							<span>
								{snapName(s)} <span className="muted">· {fmtBytes(snapBytes(s))}</span>
							</span>
						</button>
					))}
				</div>
			)}
		</div>
	);
}

function CreateDialog({
	open,
	onClose,
	snapshots,
	onCreated,
}: {
	open: boolean;
	onClose: () => void;
	snapshots: Snapshot[];
	onCreated: (r: { copied: unknown[]; skipped: string[] }) => Promise<void>;
}) {
	const { projectId } = useProject();
	const create = api.rw.prCreate.useMutation();
	const [name, setName] = useState("development");
	const [track, setTrack] = useState(false);
	const [branch, setBranch] = useState("dev");
	const [mode, setMode] = useState<"empty" | "snapshot">("empty");
	const [snapshotId, setSnapshotId] = useState<string | null>(null);
	const [resetOnPr, setResetOnPr] = useState(true);
	const submit = async () => {
		if (mode === "snapshot" && !snapshotId) return toast.error("Choose a snapshot");
		try {
			const r = await create.mutateAsync({
				projectId,
				name: name.trim(),
				branch: track ? branch.trim() : null,
				databases: mode,
				snapshotId: mode === "snapshot" ? snapshotId : null,
				resetOnPullRequest: resetOnPr,
			});
			await onCreated(r);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<DialogHead title="Enable PR Environments" onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: "0 0 20px" }}>
					Production services are copied into a new environment with their own databases, volumes and generated domains. Custom domains, published ports and bind mounts are not copied. Nothing is deployed until you deploy the new environment.
				</p>
				<span className="field-label">Environment name</span>
				<input className="input sm" value={name} onChange={(e) => setName(e.target.value)} style={{ marginBottom: 20 }} />
				<span className="field-label">Branch</span>
				<div style={{ display: "flex", flexDirection: "column", gap: 12, marginBottom: 20 }}>
					<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setTrack(false)}>
						<span className={cx("radio", !track && "on")} />
						Same branch as production
					</button>
					<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setTrack(true)}>
						<span className={cx("radio", track && "on")} />
						Track a branch
					</button>
					{track && <input className="input sm mono" style={{ marginLeft: 28, width: "calc(100% - 28px)" }} placeholder="dev" value={branch} onChange={(e) => setBranch(e.target.value)} />}
				</div>
				<span className="field-label">Databases</span>
				<SnapshotChoice mode={mode} setMode={setMode} snapshotId={snapshotId} setSnapshotId={setSnapshotId} snapshots={snapshots} />
				<label className="rws-check" style={{ marginTop: 20 }}>
					<input type="checkbox" checked={resetOnPr} onChange={(e) => setResetOnPr(e.target.checked)} />
					Reset the databases each time a pull request is opened
				</label>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button type="button" className="btn primary" disabled={create.isPending || !name.trim() || (track && !branch.trim())} onClick={submit}>
					{create.isPending ? "Copying services…" : "Create development environment"}
				</button>
			</div>
		</Dialog>
	);
}

function BranchDialog({ open, onClose, branch, onSaved }: { open: boolean; onClose: () => void; branch: string | null; onSaved: () => Promise<unknown> }) {
	const { projectId } = useProject();
	const save = api.rw.prSetBranch.useMutation();
	const [track, setTrack] = useState(!!branch);
	const [value, setValue] = useState(branch ?? "dev");
	useEffect(() => {
		if (!open) return;
		setTrack(!!branch);
		setValue(branch ?? "dev");
	}, [open, branch]);
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="Development branch" onClose={onClose} />
			<div className="dialog-body">
				<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
					<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setTrack(false)}>
						<span className={cx("radio", !track && "on")} />
						Same branch as production
					</button>
					<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setTrack(true)}>
						<span className={cx("radio", track && "on")} />
						Track a branch
					</button>
					{track && <input className="input sm mono" style={{ marginLeft: 28, width: "calc(100% - 28px)" }} value={value} onChange={(e) => setValue(e.target.value)} />}
				</div>
				<p className="muted" style={{ margin: "16px 0 0", fontSize: 13 }}>
					The git services of the development environment switch branch; a deploy of each is staged.
				</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn primary"
					disabled={save.isPending || (track && !value.trim())}
					onClick={async () => {
						try {
							const n = await save.mutateAsync({ projectId, branch: track ? value.trim() : null });
							if (n) toast.success(`Branch changed on ${n} service${n === 1 ? "" : "s"}`, { description: "Deploy the development environment to build it." });
							else toast.success("Branch saved");
							onClose();
							await onSaved();
						} catch (e) {
							toast.error(errMsg(e));
						}
					}}
				>
					Save
				</button>
			</div>
		</Dialog>
	);
}

function DatabasesDialog({
	open,
	onClose,
	mode: initialMode,
	snapshotId: initialSnapshot,
	snapshots,
	onSaved,
}: {
	open: boolean;
	onClose: () => void;
	mode: "empty" | "snapshot";
	snapshotId: string | null;
	snapshots: Snapshot[];
	onSaved: () => Promise<unknown>;
}) {
	const { projectId } = useProject();
	const update = api.rw.prUpdate.useMutation();
	const [mode, setMode] = useState(initialMode);
	const [snapshotId, setSnapshotId] = useState<string | null>(initialSnapshot);
	useEffect(() => {
		if (!open) return;
		setMode(initialMode);
		setSnapshotId(initialSnapshot);
	}, [open, initialMode, initialSnapshot]);
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="Development databases" onClose={onClose} />
			<div className="dialog-body">
				<SnapshotChoice mode={mode} setMode={setMode} snapshotId={snapshotId} setSnapshotId={setSnapshotId} snapshots={snapshots} />
				<p className="muted" style={{ margin: "16px 0 0", fontSize: 13 }}>
					Applies from the next reset. Use <b>Reset now</b> to apply it right away.
				</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn primary"
					disabled={update.isPending || (mode === "snapshot" && !snapshotId)}
					onClick={async () => {
						try {
							await update.mutateAsync({ projectId, databases: mode, snapshotId: mode === "snapshot" ? snapshotId : null });
							onClose();
							await onSaved();
						} catch (e) {
							toast.error(errMsg(e));
						}
					}}
				>
					Save
				</button>
			</div>
		</Dialog>
	);
}
