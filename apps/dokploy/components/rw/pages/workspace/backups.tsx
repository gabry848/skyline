import {
	Archive,
	CirclePause,
	CirclePlay,
	Clock,
	Cloud,
	DatabaseBackup,
	Download,
	EllipsisVertical,
	FileText,
	Info,
	LoaderCircle,
	Pencil,
	Plus,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ago, cx } from "@/components/rw/lib";
import { fmtBytes } from "@/components/rw/project/metric-history";
import { useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { S3_PROVIDERS } from "@/lib/s3-providers";
import { api } from "@/utils/api";
import { WsHead } from "./common";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function BackupsPage() {
	const me = useMe();
	const admin = me.role === "owner" || me.role === "admin";
	const [setupOpen, setSetupOpen] = useState(false);
	return (
		<main className="rwws-wsp rwws-root rwws-lg bkw">
			<WsHead title="Backups" />
			{me.role && !admin ? (
				<section className="rwws-sec nb">
					<p className="rwws-desc">Only workspace owners and admins can manage backup storage.</p>
				</section>
			) : me.role ? (
				<>
					<Overview onSetup={() => setSetupOpen(true)} />
					<section className="rwws-sec nb">
						<h2 className="bkw-h">Settings</h2>
						<div className="mch-list bkw-list">
							<PanelBackup />
							<SkylineStorage open={setupOpen} setOpen={setSetupOpen} />
							<ExternalDestinations />
						</div>
					</section>
				</>
			) : null}
		</main>
	);
}

const SLICE = ["#3987e5", "#d95926", "#199e70"];
const OTHER = "#5b5b60";
const LABEL: Record<string, string> = { "daily/": "Daily", "weekly/": "Weekly", "monthly/": "Monthly", "manual/": "Manual" };
const runLabel = (prefix: string) => {
	const t = prefix.trim().replace(/^\/+|\/+$/g, "");
	return LABEL[`${t}/`] ?? (t || "Custom");
};

function Overview({ onSetup }: { onSetup: () => void }) {
	const q = api.rw.backupOverview.useQuery(undefined, { retry: false, refetchInterval: 60_000 });
	const d = q.data;
	return (
		<section className="rwws-sec bkw-top">
			<div className="bkw-recent">
				<h2 className="bkw-h">Recent backups</h2>
				{q.isLoading ? (
					<div className="skeleton" style={{ height: 180 }} />
				) : q.error ? (
					<p className="rwws-err">{q.error.message}</p>
				) : !d?.runs.length ? (
					<div className="bkw-empty">
						<b>No backups yet</b>
						<p>Turn on a schedule in a database's Backups tab.</p>
					</div>
				) : (
					<div className="bkw-runs">
						{d.runs.map((r) => {
							const st = r.status === "error" ? "bad" : r.status === "running" ? "run" : "ok";
							return (
								<div key={r.id} className="bkw-run" title={r.error ?? undefined}>
									<span className={cx("bkw-dot", st)} aria-label={st === "bad" ? "Failed" : st === "run" ? "Running" : "Done"} />
									<span className="bkw-svc">{r.service}</span>
									{r.kind !== "panel" && <span className="bkw-tag">{r.kind === "volume" ? "Volume" : runLabel(r.prefix)}</span>}
									{st === "bad" && <span className="bkw-fail">Failed</span>}
									<span className="bkw-when">{ago(r.createdAt)}</span>
								</div>
							);
						})}
					</div>
				)}
			</div>
			<div className="bkw-usage">
				<h2 className="bkw-h">Storage</h2>
				{q.isLoading ? (
					<div className="skeleton" style={{ height: 180 }} />
				) : !d?.storageConfigured ? (
					<div className="bkw-pie-wrap">
						<Donut parts={[]} center="—" sub="not set up" />
						<button type="button" className="btn sm" onClick={onSetup}>Set up Skyline storage</button>
					</div>
				) : !d.storage ? (
					<div className="bkw-pie-wrap">
						<Donut parts={[]} center="—" sub="unavailable" />
						<p className="bkw-note">Could not read the Skyline storage.</p>
					</div>
				) : (
					<StorageChart storage={d.storage} />
				)}
			</div>
		</section>
	);
}

type Part = { name: string; bytes: number; files: number; color: string };

function StorageChart({ storage }: { storage: { folders: { name: string; bytes: number; files: number }[] } }) {
	const top = storage.folders.slice(0, SLICE.length).map((f, i) => ({ ...f, color: SLICE[i]! }));
	const rest = storage.folders.slice(SLICE.length);
	const parts: Part[] = rest.length
		? [...top, { name: `Other (${rest.length})`, bytes: rest.reduce((a, f) => a + f.bytes, 0), files: rest.reduce((a, f) => a + f.files, 0), color: OTHER }]
		: top;
	const total = parts.reduce((a, p) => a + p.bytes, 0);
	const files = parts.reduce((a, p) => a + p.files, 0);
	return (
		<div className="bkw-pie-wrap">
			<Donut parts={parts} center={fmtBytes(total)} sub={`${files} file${files === 1 ? "" : "s"}`} />
			{parts.length > 0 && (
				<ul className="bkw-legend">
					{parts.map((p) => (
						<li key={p.name}>
							<span className="sw" style={{ background: p.color }} />
							<span className="n">{p.name}</span>
							<span className="v">{fmtBytes(p.bytes)}</span>
							<span className="pc">{total ? Math.round((p.bytes / total) * 100) : 0}%</span>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function Donut({ parts, center, sub }: { parts: Part[]; center: string; sub: string }) {
	const r = 54;
	const c = 2 * Math.PI * r;
	const total = parts.reduce((a, p) => a + p.bytes, 0);
	const gap = parts.length > 1 ? 2 : 0;
	let off = 0;
	return (
		<svg className="bkw-donut" viewBox="0 0 140 140" role="img" aria-label={`Backup storage: ${center}`}>
			<circle cx="70" cy="70" r={r} fill="none" stroke="var(--gray-100)" strokeWidth="14" />
			{total > 0 &&
				parts.map((p) => {
					const len = (p.bytes / total) * c;
					const el = (
						<circle
							key={p.name}
							cx="70"
							cy="70"
							r={r}
							fill="none"
							stroke={p.color}
							strokeWidth="14"
							strokeDasharray={`${Math.max(len - gap, 0.5)} ${c}`}
							strokeDashoffset={-off}
							transform="rotate(-90 70 70)"
						>
							<title>{`${p.name}: ${fmtBytes(p.bytes)} · ${p.files} files`}</title>
						</circle>
					);
					off += len;
					return el;
				})}
			<text x="70" y="68" textAnchor="middle" className="c1">{center}</text>
			<text x="70" y="86" textAnchor="middle" className="c2">{sub}</text>
		</svg>
	);
}

function SkylineStorage({ open, setOpen }: { open: boolean; setOpen: (v: boolean) => void }) {
	const utils = api.useUtils();
	const status = api.rw.backupStorage.useQuery(undefined, { retry: false, refetchInterval: 30_000 });
	const regions = api.rw.regions.useQuery(undefined, { retry: false });
	const setup = api.rw.setupBackupStorage.useMutation();
	const servers = (regions.data ?? []).filter((r) => r.serverType !== "build");
	const [serverId, setServerId] = useState("local");
	const [publicHost, setPublicHost] = useState("");
	const remoteChosen = serverId !== "local";
	const otherMachines = servers.length > 1;
	const s = status.data;
	const serverName = (id: string) => (id === "local" ? "This VM" : (regions.data?.find((r) => r.serverId === id)?.name ?? id));

	const run = async () => {
		const id = toast.loading("Starting Skyline backup storage…");
		try {
			await setup.mutateAsync({ serverId, publicHost: publicHost.trim() || null });
			toast.success("Backup storage is ready", { id });
			setOpen(false);
			await Promise.all([utils.rw.backupStorage.invalidate(), utils.destination.all.invalidate(), utils.rw.backupOverview.invalidate()]);
		} catch (e) {
			toast.error(errMsg(e), { id });
		}
	};

	if (status.isLoading) return <div className="skeleton" style={{ height: 64 }} />;
	return (
		<>
			<div className="mch-row">
				<span className="mch-ico"><Archive className="lucide" /></span>
				<span className="mch-main">
					<span className="n">Skyline storage<span className="mch-role">Default</span></span>
					{(status.error || s?.configured) && (
						<span className="d">
							{status.error ? status.error.message : s?.configured ? `On ${serverName(s.serverId)} · ${s.bucket} · since ${new Date(s.createdAt).toLocaleDateString("en-US")}` : null}
						</span>
					)}
				</span>
				{s?.configured ? (
					<span className={cx("mch-status", s.running ? "on" : "off")}>
						<span className="dot" />
						{s.running ? "Running" : `Not running (${s.state})`}
					</span>
				) : (
					!open && (
						<button type="button" className="btn sm" onClick={() => setOpen(true)}>
							Set up
						</button>
					)
				)}
			</div>
			{s?.configured && (
				<p className="bk-warn bkw-warn">
					<TriangleAlert className="lucide" />
					It lives on {serverName(s.serverId)}: it covers mistakes such as a dropped table, not losing that machine. Add an external destination for a copy elsewhere.
				</p>
			)}
			{!s?.configured && open && (
				<div className="bkw-setup">
					<div className="bkw-setup-row">
						<label className="rwx-field">
							<span className="field-label">Machine</span>
							<select className="input sm" value={serverId} onChange={(e) => setServerId(e.target.value)} disabled={servers.length < 2}>
								{servers.map((r) => (
									<option key={r.serverId} value={r.serverId}>{r.serverId === "local" ? "This VM" : r.name}</option>
								))}
							</select>
						</label>
						{(remoteChosen || otherMachines) && (
							<label className="rwx-field">
								<span className="field-label">Public host {remoteChosen ? "" : "(optional)"}</span>
								<input className="input sm mono" placeholder="backups.example.com" value={publicHost} onChange={(e) => setPublicHost(e.target.value)} />
							</label>
						)}
						<button type="button" className="btn sm" onClick={() => setOpen(false)}>Cancel</button>
						<button type="button" className="btn sm primary" disabled={setup.isPending || (remoteChosen && !publicHost.trim())} onClick={() => void run()}>
							{setup.isPending ? "Starting…" : "Set up"}
						</button>
					</div>
					<p className="bkw-note">
						{remoteChosen
							? "This VM and the other machines reach the storage over HTTPS: point the host's DNS to that machine first."
							: otherMachines
								? "Services on this VM reach the storage on the internal network. Give it a public host (DNS pointing to this VM) so the other machines can send their backups too."
								: "Runs on this VM, reachable only on the internal Docker network. Credentials are generated and kept by Skyline."}
					</p>
				</div>
			)}
		</>
	);
}

/** "m h * * *" reads as a daily time; anything else is shown as the cron expression itself. */
const scheduleLabel = (cron: string) => {
	const m = cron.trim().match(/^(\d{1,2}) (\d{1,2}) \* \* \*$/);
	return m ? `Daily · ${m[2]!.padStart(2, "0")}:${m[1]!.padStart(2, "0")}` : cron;
};

/* Skyline's own backup: its database and /etc/dokploy. Restoring stays out of the UI on purpose,
   since it replaces the database the panel is running on. */
function PanelBackup() {
	const utils = api.useUtils();
	const q = api.rw.panelBackup.useQuery(undefined, { retry: false, refetchInterval: (query) => (query.state.data?.backup?.runs[0]?.status === "running" ? 3000 : 60_000) });
	const b = q.data?.backup ?? null;
	const files = api.backup.listBackupFilesByBackupId.useQuery({ backupId: b?.backupId ?? "" }, { enabled: !!b, retry: false, refetchOnWindowFocus: false });
	const backUp = api.backup.manualBackupWebServer.useMutation();
	const update = api.backup.update.useMutation();
	const setup = api.rw.setupPanelBackup.useMutation();
	const download = api.backup.getDownloadUrl.useMutation();
	const [showFiles, setShowFiles] = useState(false);
	const [editing, setEditing] = useState(false);

	const refresh = () =>
		Promise.all([utils.rw.panelBackup.invalidate(), utils.rw.backupOverview.invalidate(), utils.backup.listBackupFilesByBackupId.invalidate()]);
	const last = b?.runs[0];
	const running = backUp.isPending || last?.status === "running";
	const latest = files.data?.[0];

	const runNow = async () => {
		if (!b || running) return;
		const t = setTimeout(() => void refresh(), 1000);
		const id = toast.loading("Backing up the Skyline panel…");
		try {
			await backUp.mutateAsync({ backupId: b.backupId });
			toast.success("Skyline panel backed up", { id });
		} catch (e) {
			toast.error(errMsg(e), { id });
		} finally {
			clearTimeout(t);
			await refresh();
		}
	};
	const save = async (patch: { enabled?: boolean; schedule?: string; keepLatestCount?: number }) => {
		if (!b) return;
		const { backupId, schedule, enabled, prefix, destinationId, database, keepLatestCount, serviceName, metadata, databaseType, includeEncryptionKey } = b;
		await update.mutateAsync({ backupId, schedule, enabled, prefix, destinationId, database, keepLatestCount, serviceName, metadata, databaseType, includeEncryptionKey, ...patch });
		await refresh();
	};
	const getFile = async (name: string) => {
		if (!b) return;
		try {
			const { url } = await download.mutateAsync({ backupId: b.backupId, fileName: name });
			window.open(url, "_blank", "noopener");
		} catch (e) {
			toast.error(errMsg(e));
		}
	};

	if (q.isLoading) return <div className="skeleton" style={{ height: 64 }} />;
	if (!b)
		return (
			<div className="mch-row">
				<span className="mch-ico"><DatabaseBackup className="lucide" /></span>
				<span className="mch-main">
					<span className="n">Skyline panel</span>
					<span className="d">
						{q.error
							? q.error.message
							: q.data?.storageConfigured
								? "Not backed up. Turn it on to back up Skyline's database and /etc/dokploy every day at 03:00, keeping the last 14."
								: "Not backed up. It needs the Skyline storage: set that up first."}
					</span>
				</span>
				{q.data?.storageConfigured && (
					<button
						type="button"
						className="btn sm"
						disabled={setup.isPending}
						onClick={async () => {
							try {
								await setup.mutateAsync();
								toast.success("Daily panel backup turned on");
								await refresh();
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						Turn on
					</button>
				)}
			</div>
		);

	return (
		<>
			<div className="mch-row">
				<span className="mch-ico"><DatabaseBackup className="lucide" /></span>
				<span className="mch-main">
					<span className="n">Skyline panel<span className="mch-role">{b.enabled ? scheduleLabel(b.schedule) : "Paused"}</span></span>
					<span className="d">
						Skyline's database and /etc/dokploy{b.includeEncryptionKey ? " (encryption key included)" : ""}
						{b.keepLatestCount ? ` · keeps the last ${b.keepLatestCount}` : ""} · to {b.destination}
					</span>
				</span>
				<span className="bkw-pnl-right">
					<span className={cx("bkw-pnl-last", last?.status === "error" && !running && "bad")}>
						{running
							? `Started ${ago(last?.status === "running" ? last.createdAt : new Date())}`
							: last?.status === "error"
								? `Last backup failed ${ago(last.createdAt)}`
								: latest
									? `${fmtBytes(latest.Size)} · ${ago(latest.ModTime)}`
									: last
										? `Last backup ${ago(last.createdAt)}`
										: "No backup yet"}
					</span>
					<button type="button" className="btn sm" disabled={running} onClick={() => void runNow()}>
						{running ? <LoaderCircle className="lucide rwx-spin" /> : <DatabaseBackup className="lucide" />}
						{running ? "Backing up…" : "Back up now"}
					</button>
					<Menu label="Skyline panel backup actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={210}>
						<button type="button" className="mi" onClick={() => setShowFiles((v) => !v)}>
							<FileText className="lucide" />{showFiles ? "Hide files" : "Show files"}
						</button>
						<button type="button" className="mi" disabled={!latest} onClick={() => latest && void getFile(latest.Name)}>
							<Download className="lucide" />Download latest
						</button>
						<button type="button" className="mi" onClick={() => setEditing(true)}>
							<Clock className="lucide" />Change schedule…
						</button>
						<div className="msep" />
						<button
							type="button"
							className="mi"
							onClick={async () => {
								try {
									await save({ enabled: !b.enabled });
									toast.success(b.enabled ? "Panel backup paused" : "Panel backup resumed");
								} catch (e) {
									toast.error(errMsg(e));
								}
							}}
						>
							{b.enabled ? <CirclePause className="lucide" /> : <CirclePlay className="lucide" />}
							{b.enabled ? "Pause scheduled backup" : "Resume scheduled backup"}
						</button>
					</Menu>
				</span>
			</div>
			{showFiles && (
				<div className="bkw-pnl-files">
					{files.isLoading ? (
						<div className="skeleton" style={{ height: 36 }} />
					) : files.error ? (
						<p className="rwws-err">{files.error.message}</p>
					) : !files.data?.length ? (
						<p className="bkw-pnl-note">No backup files yet.</p>
					) : (
						files.data.map((f) => (
							<div key={f.Path} className="bkw-pnl-file">
								<span className="bkw-dot" />
								<span className="fn">{f.Name}</span>
								<span className="sz">{fmtBytes(f.Size)}</span>
								<button type="button" className="icon-btn" aria-label={`Download ${f.Name}`} onClick={() => void getFile(f.Name)}>
									<Download className="lucide" />
								</button>
							</div>
						))
					)}
					<p className="bkw-pnl-note">
						<Info className="lucide" />
						Restoring is not in the UI: it replaces the database the panel is running on, so it is done on the VM.
					</p>
				</div>
			)}
			{editing && <PanelScheduleDialog schedule={b.schedule} keep={b.keepLatestCount ?? 14} onSave={save} onClose={() => setEditing(false)} />}
		</>
	);
}

function PanelScheduleDialog({
	schedule,
	keep,
	onSave,
	onClose,
}: {
	schedule: string;
	keep: number;
	onSave: (patch: { schedule: string; keepLatestCount: number }) => Promise<void>;
	onClose: () => void;
}) {
	const [cron, setCron] = useState(schedule);
	const [count, setCount] = useState(String(keep));
	const [busy, setBusy] = useState(false);
	const n = Number(count);
	const valid = cron.trim().split(/\s+/).length === 5 && Number.isInteger(n) && n >= 1;
	const submit = async () => {
		if (!valid || busy) return;
		setBusy(true);
		try {
			await onSave({ schedule: cron.trim(), keepLatestCount: n });
			toast.success("Panel backup schedule saved");
			onClose();
		} catch (e) {
			toast.error(errMsg(e));
		} finally {
			setBusy(false);
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title="Panel backup schedule" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<div className="mch-grid">
					<label className="rwx-field">
						<span className="field-label">Schedule (cron, server time)</span>
						<input className="input sm mono" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 3 * * *" autoFocus />
					</label>
					<label className="rwx-field">
						<span className="field-label">Keep the last</span>
						<input className="input sm" type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} />
					</label>
				</div>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!valid || busy} onClick={() => void submit()}>Save</button>
			</div>
		</Dialog>
	);
}

type DestForm = { destinationId?: string; name: string; provider: string; endpoint: string; region: string; bucket: string; accessKey: string; secretAccessKey: string };
const EMPTY: DestForm = { name: "", provider: "AWS", endpoint: "", region: "us-east-1", bucket: "", accessKey: "", secretAccessKey: "" };

function ExternalDestinations() {
	const utils = api.useUtils();
	const status = api.rw.backupStorage.useQuery(undefined, { retry: false });
	const all = api.destination.all.useQuery(undefined, { retry: false });
	const remove = api.destination.remove.useMutation();
	const [editing, setEditing] = useState<DestForm | null>(null);
	const internalId = status.data?.configured ? status.data.destinationId : null;
	const list = (all.data ?? []).filter((d) => d.destinationId !== internalId);

	return (
		<>
			{list.map((d) => (
				<div key={d.destinationId} className="mch-row">
					<span className="mch-ico"><Cloud className="lucide" /></span>
					<span className="mch-main">
						<span className="n">{d.name}<span className="mch-role">{d.provider ?? "S3"}</span></span>
						<span className="d mono">{d.bucket} · {d.endpoint}</span>
					</span>
					<Menu label={`${d.name} actions`} triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={180}>
						<button type="button" className="mi" onClick={() => setEditing({ destinationId: d.destinationId, name: d.name, provider: d.provider ?? "", endpoint: d.endpoint, region: d.region, bucket: d.bucket, accessKey: d.accessKey, secretAccessKey: d.secretAccessKey })}>
							<Pencil className="lucide" />Edit
						</button>
						<button
							type="button"
							className="mi danger"
							onClick={async () => {
								try {
									await remove.mutateAsync({ destinationId: d.destinationId });
									toast.success(`${d.name} deleted`);
									await utils.destination.all.invalidate();
								} catch (e) {
									toast.error(errMsg(e));
								}
							}}
						>
							<Trash2 className="lucide" />Delete
						</button>
					</Menu>
				</div>
			))}
			<button type="button" className="bkw-add" onClick={() => setEditing({ ...EMPTY })}>
				<Plus className="lucide" />Add external destination
			</button>
			{editing && <DestinationDialog initial={editing} onClose={() => setEditing(null)} />}
		</>
	);
}

function DestinationDialog({ initial, onClose }: { initial: DestForm; onClose: () => void }) {
	const utils = api.useUtils();
	const create = api.destination.create.useMutation();
	const update = api.destination.update.useMutation();
	const test = api.destination.testConnection.useMutation();
	const [f, setF] = useState(initial);
	const set = (k: keyof DestForm) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
	const valid = !!(f.name.trim() && f.endpoint.trim() && f.region.trim() && f.bucket.trim() && f.accessKey.trim() && f.secretAccessKey.trim());
	const body = { name: f.name.trim(), provider: f.provider, endpoint: f.endpoint.trim(), region: f.region.trim(), bucket: f.bucket.trim(), accessKey: f.accessKey.trim(), secretAccessKey: f.secretAccessKey.trim(), additionalFlags: [] as string[] };

	const save = async () => {
		try {
			if (f.destinationId) await update.mutateAsync({ ...body, destinationId: f.destinationId });
			else await create.mutateAsync(body);
			toast.success(`${body.name} saved`);
			await utils.destination.all.invalidate();
			onClose();
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	const check = async () => {
		const id = toast.loading("Testing the connection…");
		try {
			await test.mutateAsync(body);
			toast.success("Connection works", { id });
		} catch (e) {
			toast.error(errMsg(e), { id });
		}
	};

	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={f.destinationId ? "Edit destination" : "Add destination"} onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); if (valid) void save(); }}>
				<div className="mch-grid">
					<label className="rwx-field"><span className="field-label">Name</span><input className="input sm" value={f.name} onChange={set("name")} placeholder="e.g. R2 offsite" /></label>
					<label className="rwx-field">
						<span className="field-label">Provider</span>
						<select className="input sm" value={f.provider} onChange={set("provider")}>
							{S3_PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
						</select>
					</label>
					<label className="rwx-field wide"><span className="field-label">Endpoint</span><input className="input sm mono" value={f.endpoint} onChange={set("endpoint")} placeholder="https://<account>.r2.cloudflarestorage.com" /></label>
					<label className="rwx-field"><span className="field-label">Region</span><input className="input sm mono" value={f.region} onChange={set("region")} /></label>
					<label className="rwx-field"><span className="field-label">Bucket</span><input className="input sm mono" value={f.bucket} onChange={set("bucket")} /></label>
					<label className="rwx-field"><span className="field-label">Access key</span><input className="input sm mono" value={f.accessKey} onChange={set("accessKey")} autoComplete="off" /></label>
					<label className="rwx-field"><span className="field-label">Secret key</span><input className="input sm mono" type="password" value={f.secretAccessKey} onChange={set("secretAccessKey")} autoComplete="new-password" /></label>
				</div>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" disabled={!valid || test.isPending} onClick={() => void check()}>Test connection</button>
				<span className="grow" />
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!valid || create.isPending || update.isPending} onClick={() => void save()}>Save</button>
			</div>
		</Dialog>
	);
}
