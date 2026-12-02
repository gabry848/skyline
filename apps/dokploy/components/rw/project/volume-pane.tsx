import {
	Bell,
	Clock,
	Disc,
	Eraser,
	Globe,
	HardDrive,
	Pause,
	Play,
	Trash2,
	Unplug,
	X,
} from "lucide-react";
import { motion } from "motion/react";
import Link from "next/link";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { type CanvasService, cx, EASE, isDatabase } from "../lib";
import { Dialog, DialogHead, Menu, Switch, Tabs } from "../ui";
import { useProject } from "./context";
import {
	fmtWhen,
	gapFor,
	NO_DATA,
	QUICK_RANGES,
	toPts,
	useHistoryRange,
} from "./metric-history";
import { useServiceActions, useServiceDetail } from "./service-data";
import { useStaged } from "./staged";
import { fmtBytes, VolumeBackups } from "./tabs/backups";

const TABS = [
	{ key: "metrics", label: "Metrics" },
	{ key: "backups", label: "Backups" },
	{ key: "settings", label: "Settings" },
];

export function VolumePane({ mountId, tab }: { mountId: string; tab: string }) {
	const { services, go, href } = useProject();
	const owner = services.find((s) =>
		s.volumes.some((v) => v.mountId === mountId),
	);
	const vol = owner?.volumes.find((v) => v.mountId === mountId);
	const mount = api.mounts.one.useQuery({ mountId }, { retry: false });
	const name =
		vol?.volumeName ??
		mount.data?.volumeName ??
		(mount.isLoading ? "…" : "Volume");
	const t = TABS.some((x) => x.key === tab) ? tab : "metrics";
	return (
		<motion.div
			key={mountId}
			style={{
				display: "flex",
				flexDirection: "column",
				minHeight: 0,
				flex: 1,
			}}
			initial={{ opacity: 0, y: 4 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.18, ease: EASE.out }}
		>
			<div className="svc-panel-head">
				<div className="svc-panel-title">
					<span className="rwvol-head-ico">
						<HardDrive className="lucide" />
					</span>
					<h1>{name}</h1>
					<Link
						className="icon-btn"
						href={href("")}
						shallow
						aria-label="Close"
						onClick={(e) => {
							e.preventDefault();
							go("");
						}}
					>
						<X className="lucide" />
					</Link>
				</div>
				<Tabs
					items={TABS}
					value={t}
					layoutId="rw-vol-tab"
					renderLink={(k, p) => (
						<Link
							href={href(`/volume/${mountId}/${k}`)}
							shallow
							scroll={false}
							className={p.className}
							style={{ position: "relative" }}
						>
							{p.children}
						</Link>
					)}
				/>
			</div>
			<div className="svc-panel-body" id="svc-panel-body">
				{mount.isError && !owner ? (
					<div className="empty" style={{ marginTop: 24 }}>
						{mount.error.message}
					</div>
				) : !owner || !vol ? (
					<div className="skeleton" style={{ height: 200, marginTop: 24 }} />
				) : !vol.volumeName ? (
					<div className="empty" style={{ marginTop: 24 }}>
						This mount is not a named volume.
					</div>
				) : t === "backups" ? (
					<VolumeBackups
						service={owner}
						volumeName={vol.volumeName}
						subject="volume"
					/>
				) : t === "settings" ? (
					<VolumeSettings
						mountId={mountId}
						owner={owner}
						volumeName={vol.volumeName}
						mountPath={mount.data?.mountPath ?? vol.mountPath}
					/>
				) : (
					<VolumeMetrics mountId={mountId} />
				)}
			</div>
		</motion.div>
	);
}

const POLL = 30_000;
const VOLUME_SAMPLE_MS = 10 * 60_000;

const niceMax = (v: number) => {
	if (v <= 0) return 1024 * 1024;
	// Within a 1024 unit the value runs from 1 to 1023, so the round step needs its own power of ten.
	const unit = 1024 ** Math.floor(Math.log(v) / Math.log(1024));
	const n = (v * 1.15) / unit;
	const mag = 10 ** Math.floor(Math.log10(n));
	const step = [1, 2, 2.5, 5, 10].find((x) => x * mag * 1.0001 >= n) ?? 10;
	return step * mag * unit;
};
const pad = (n: number) => String(n).padStart(2, "0");

function VolumeMetrics({ mountId }: { mountId: string }) {
	const r = useHistoryRange(1440);
	const usage = api.rw.volumeUsage.useQuery(
		{ mountId },
		{
			refetchInterval: r.following ? POLL : false,
			retry: false,
			refetchOnWindowFocus: false,
		},
	);
	// Pad the query by one sample interval so the value at the left edge is known.
	const hist = api.rw.volumeMetrics.useQuery(
		{
			mountId,
			from: new Date(r.start - VOLUME_SAMPLE_MS),
			to: new Date(r.end),
		},
		{
			placeholderData: (prev) => prev,
			retry: false,
			refetchOnWindowFocus: false,
		},
	);

	const start = r.start;
	const end = r.end;
	const range = (end - start) / 60_000;
	const gap = gapFor(hist.data?.step, (VOLUME_SAMPLE_MS * 2.5) / 1000);
	const hold = Math.max(VOLUME_SAMPLE_MS, (hist.data?.step ?? 0) * 1000);
	const samples = useMemo(
		() =>
			toPts(hist.data?.points)
				.filter((p) => p.diskUsed !== null)
				.map((p) => ({ t: p.t, v: p.diskUsed as number })),
		[hist.data],
	);
	// Each sample holds until the next one (or one sample interval), so the line is a step chart with real gaps.
	const segments = useMemo(() => {
		const out: { t: number; v: number }[][] = [];
		let cur: { t: number; v: number }[] = [];
		samples.forEach((p, i) => {
			const next = samples[i + 1];
			const until = Math.min(
				end,
				next && next.t - p.t <= gap ? next.t : p.t + hold,
			);
			const from = Math.max(start, p.t);
			if (until <= start) return;
			if (!cur.length || cur[cur.length - 1]!.t < from) {
				if (cur.length) out.push(cur);
				cur = [];
			}
			cur.push({ t: from, v: p.v }, { t: until, v: p.v });
		});
		if (cur.length) out.push(cur);
		return out;
	}, [samples, start, end, gap, hold]);
	const shown = segments.flat();
	const last = samples[samples.length - 1];
	const max = niceMax(Math.max(0, ...shown.map((x) => x.v)));
	const X = (t: number) => ((t - start) / (end - start)) * 100;
	const Y = (v: number) => 100 - (v / max) * 100;
	const lineOf = (seg: { t: number; v: number }[]) =>
		seg.map((p) => `${X(p.t).toFixed(3)},${Y(p.v).toFixed(3)}`).join(" ");
	const tickEvery =
		range <= 60
			? 15
			: range <= 360
				? 60
				: range <= 1440
					? 360
					: range <= 10080
						? 1440
						: 10080;
	const ticks = useMemo(() => {
		const out: number[] = [];
		const step = tickEvery * 60_000;
		const off = new Date().getTimezoneOffset() * 60_000;
		for (
			let t = Math.ceil((start + 60_000 - off) / step) * step + off;
			t < end - 30_000;
			t += step
		)
			out.push(t);
		return out;
	}, [start, end, tickEvery]);
	const label = (t: number) => {
		const d = new Date(t);
		return range > 1440
			? `${d.getMonth() + 1}/${d.getDate()}`
			: `${pad(d.getHours())}:${pad(d.getMinutes())}`;
	};
	const firstShown = shown[0]?.t;
	const note =
		firstShown !== undefined && firstShown - start > VOLUME_SAMPLE_MS * 2
			? `Recorded since ${fmtWhen(firstShown)}`
			: null;

	return (
		<>
			<div className="rwvol-bar">
				<Menu
					label="Time range"
					triggerClassName="btn rwvol-range"
					align="right"
					width={300}
					className="rwvol-menu"
					trigger={
						<>
							<Clock className="lucide" />
							{r.win.label}
						</>
					}
				>
					<div className="mlabel">Quick range</div>
					<div className="rwvol-quick">
						{QUICK_RANGES.map(([l, m]) => (
							<button
								key={l}
								type="button"
								className={cx("mi", m === r.win.quick && "on")}
								onClick={() => r.pick(m)}
							>
								{l}
							</button>
						))}
					</div>
				</Menu>
				<button
					type="button"
					className={cx("rwvol-pause", !r.following && "paused")}
					disabled={!r.canFollow}
					title={
						r.canFollow
							? undefined
							: "Auto-refresh runs for ranges up to 24 hours"
					}
					aria-label={
						r.following ? "Pause live updates" : "Resume live updates"
					}
					onClick={r.togglePause}
				>
					{r.following ? (
						<Pause className="lucide" />
					) : (
						<Play className="lucide" />
					)}
				</button>
			</div>
			<div className="rwvol-card">
				<h3>
					Volume Usage
					<span className="grow" />
					{usage.data?.exists && usage.data.usedBytes !== null && (
						<span className="rwvol-now">
							{fmtBytes(usage.data.usedBytes)} used
						</span>
					)}
				</h3>
				{usage.isError ? (
					<div className="rwvol-msg">{usage.error.message}</div>
				) : usage.data && !usage.data.exists ? (
					<div className="rwvol-msg">
						Docker volume <span className="mono">{usage.data.volumeName}</span>{" "}
						was not found on the server.
					</div>
				) : (
					<div className="rwvol-chart">
						{Array.from({ length: 6 }, (_, i) => {
							const v = (max * (5 - i)) / 5;
							const top = 8 + (i * (466 - 31)) / 5;
							return (
								<div key={i}>
									<div
										className={cx("rwvol-grid", i === 5 && "axis")}
										style={{ top }}
									/>
									<div className="rwvol-y" style={{ top: top - 8 }}>
										{i === 5 ? "0 B" : fmtBytes(v)}
									</div>
								</div>
							);
						})}
						<div className="rwvol-plot">
							{shown.length > 0 && (
								<svg
									viewBox="0 0 100 100"
									preserveAspectRatio="none"
									aria-hidden="true"
								>
									{last && (
										<line
											className="rwvol-ref"
											x1={0}
											x2={100}
											y1={Y(last.v)}
											y2={Y(last.v)}
											vectorEffect="non-scaling-stroke"
										/>
									)}
									{segments.map((seg) => (
										<polygon
											key={`a${seg[0]!.t}`}
											points={`${X(seg[0]!.t).toFixed(3)},100 ${lineOf(seg)} ${X(seg[seg.length - 1]!.t).toFixed(3)},100`}
											fill="rgba(10,94,215,.14)"
										/>
									))}
									{segments.map((seg) => (
										<polyline
											key={`l${seg[0]!.t}`}
											points={lineOf(seg)}
											fill="none"
											stroke="#0a5ed7"
											strokeWidth={2}
											vectorEffect="non-scaling-stroke"
										/>
									))}
								</svg>
							)}
							{!shown.length && (
								<div className="rwvol-wait">
									{hist.isLoading
										? "Loading usage history…"
										: hist.isError
											? hist.error.message
											: NO_DATA}
								</div>
							)}
						</div>
						{ticks.map((t) => (
							<div
								key={t}
								className="rwvol-x"
								style={{
									left: `calc(56px + (100% - 56px) * ${((t - start) / (end - start)).toFixed(4)})`,
								}}
							>
								{label(t)}
							</div>
						))}
					</div>
				)}
				<div className="rwvol-foot">
					<span>
						{note ? `${note} · ` : ""}Sampled every 10 minutes by Skyline
					</span>
					{usage.data?.diskTotalBytes ? (
						<span>
							Host disk: {fmtBytes(usage.data.diskFreeBytes)} free of{" "}
							{fmtBytes(usage.data.diskTotalBytes)}
						</span>
					) : null}
				</div>
			</div>
		</>
	);
}

function Sec({
	icon,
	title,
	children,
}: {
	icon: ReactNode;
	title: string;
	children: ReactNode;
}) {
	return (
		<section className="rwvol-sec">
			<span className="ico">{icon}</span>
			<h1>{title}</h1>
			{children}
		</section>
	);
}

type AlertDraft = { enabled: boolean; maxGb: string; diskPercent: string };

function VolumeAlerts({ mountId }: { mountId: string }) {
	const utils = api.useUtils();
	const q = api.rw.volumeAlert.useQuery({ mountId }, { staleTime: 30_000 });
	const set = api.rw.setVolumeAlert.useMutation();
	const fromServer = (a: typeof q.data): AlertDraft => ({
		enabled: !!a?.enabled,
		maxGb: a?.maxGb ? String(a.maxGb) : "",
		diskPercent: a ? (a.diskPercent ? String(a.diskPercent) : "") : "90",
	});
	const [draft, setDraft] = useState<AlertDraft>(fromServer(q.data));
	useEffect(() => setDraft(fromServer(q.data)), [q.data]);

	const save = async (next: AlertDraft) => {
		const maxGb = next.maxGb.trim() ? Number(next.maxGb) : null;
		const diskPercent = next.diskPercent.trim() ? Math.round(Number(next.diskPercent)) : null;
		if ((maxGb !== null && !(maxGb > 0)) || (diskPercent !== null && !(diskPercent >= 1 && diskPercent <= 99))) {
			toast.error("Enter a size above 0 GB and a disk percentage between 1 and 99");
			setDraft(fromServer(q.data));
			return;
		}
		if (next.enabled && maxGb === null && diskPercent === null) {
			toast.error("Set a volume size or a disk percentage");
			return;
		}
		try {
			await set.mutateAsync({ mountId, alert: next.enabled || maxGb !== null || diskPercent !== null ? { enabled: next.enabled, maxGb, diskPercent } : null });
			await utils.rw.volumeAlert.invalidate({ mountId });
			toast.success(next.enabled ? "Volume alert saved" : "Volume alert turned off");
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const field = (k: "maxGb" | "diskPercent", label: string, unit: string, placeholder: string) => (
		<label className="rwvol-th">
			<span>{label}</span>
			<input
				className="input sm"
				inputMode="decimal"
				aria-label={`${label} (${unit})`}
				placeholder={placeholder}
				value={draft[k]}
				disabled={!draft.enabled || set.isPending}
				onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value.replace(/[^\d.]/g, "") }))}
				onBlur={() => draft[k] !== fromServer(q.data)[k] && save(draft)}
				onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
			/>
			<span className="muted">{unit}</span>
		</label>
	);

	return (
		<div className="rwvol-item">
			<h4>Usage Alert</h4>
			<p className="d">
				Notify the workspace channels that have <b>Server & Volume Alerts</b> on when this volume grows past a size or its disk is almost
				full. Checked every 10 minutes, once per crossing.{" "}
				<Link className="link" href="/account/notifications">Notification channels</Link>
			</p>
			{q.isLoading ? (
				<div className="skeleton" style={{ height: 24, maxWidth: 200 }} />
			) : (
				<>
					<div className="rwvol-alert">
						<Switch
							on={draft.enabled}
							label="Enable alerts"
							disabled={set.isPending}
							onChange={(v) => {
								const next = { ...draft, enabled: v, diskPercent: v && !draft.maxGb && !draft.diskPercent ? "90" : draft.diskPercent };
								setDraft(next);
								void save(next);
							}}
						/>
						<span>Enable alerts</span>
					</div>
					<div className={cx("rwvol-ths", !draft.enabled && "off")}>
						{field("maxGb", "Volume larger than", "GB", "10")}
						{field("diskPercent", "Disk fuller than", "%", "90")}
					</div>
				</>
			)}
		</div>
	);
}

function VolumeSettings({
	mountId,
	owner,
	volumeName,
	mountPath,
}: {
	mountId: string;
	owner: CanvasService;
	volumeName: string;
	mountPath: string;
}) {
	const { stage, discard, pendingFor } = useStaged();
	const { go } = useProject();
	const detail = useServiceDetail(owner.type, owner.id);
	const actions = useServiceActions(owner.type);
	const utils = api.useUtils();
	const update = api.mounts.update.useMutation();
	const remove = api.mounts.remove.useMutation();
	const wipe = api.rw.volumeWipe.useMutation();
	const usage = api.rw.volumeUsage.useQuery(
		{ mountId },
		{ retry: false, refetchOnWindowFocus: false, staleTime: 60_000 },
	);
	const serviceKey = `${owner.type}:${owner.id}`;
	const pathId = `vol-path:${mountId}`;
	const delId = `vol-del:${mountId}`;
	const pending = pendingFor(serviceKey);
	const stagedPath = pending.find((c) => c.id === pathId)?.to;
	const delStaged = pending.some((c) => c.id === delId);
	const [path, setPath] = useState(stagedPath ?? mountPath);
	const [wiping, setWiping] = useState(false);
	const [confirm, setConfirm] = useState("");
	const needsVolume = isDatabase(owner.type);
	const redeploy = () =>
		actions.call(
			owner.type === "application" ? "redeploy" : "deploy",
			owner.id,
		);
	const server =
		(detail.data?.server as
			| { name?: string; ipAddress?: string }
			| null
			| undefined) ?? null;

	useEffect(() => setPath(stagedPath ?? mountPath), [mountPath, stagedPath]);

	const commitPath = () => {
		const v = path.trim();
		if (!v || v === mountPath) {
			discard(pathId);
			setPath(mountPath);
			return;
		}
		if (!v.startsWith("/")) {
			toast.error("The mount path must be absolute");
			return;
		}
		stage({
			id: pathId,
			serviceKey,
			serviceName: owner.name,
			label: `${volumeName} mount path`,
			from: mountPath,
			to: v,
			apply: async () => {
				await update.mutateAsync({ mountId, mountPath: v });
				await utils.mounts.one.invalidate({ mountId });
			},
			redeploy,
		});
	};

	const doWipe = async () => {
		const id = toast.loading(`Wiping ${volumeName}…`);
		try {
			await wipe.mutateAsync({ mountId, confirm });
			toast.success(`${volumeName} wiped`, {
				id,
				description: `Redeploying ${owner.name}`,
			});
			setWiping(false);
			setConfirm("");
			void utils.rw.volumeUsage.invalidate({ mountId });
			await redeploy().catch((e) =>
				toast.error(e instanceof Error ? e.message : String(e)),
			);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e), { id });
		}
	};

	return (
		<div className="rwvol-set">
			<Sec icon={<Unplug className="lucide" />} title="Connection">
				<div className="rwvol-item">
					<h4>Mount Path</h4>
					<p className="d">
						Directory that this volume is mounted to in <b>{owner.name}</b>
					</p>
					<input
						className={cx("input", stagedPath && "rwvol-staged")}
						aria-label="Mount path"
						value={path}
						onChange={(e) => setPath(e.target.value)}
						onBlur={commitPath}
						onKeyDown={(e) => {
							if (e.key === "Enter") (e.target as HTMLInputElement).blur();
							if (e.key === "Escape") {
								setPath(stagedPath ?? mountPath);
								(e.target as HTMLInputElement).blur();
							}
						}}
					/>
				</div>
			</Sec>
			<Sec icon={<Disc className="lucide" />} title="Size">
				<div className="rwvol-item">
					<h4>
						Volume Size
					</h4>
					<p className="d">
						The maximum size of the volume. Docker volumes grow until the host
						disk is full.
					</p>
					<div className="rwvol-box">
						{usage.data?.exists && usage.data.usedBytes !== null
							? `${fmtBytes(usage.data.usedBytes)} used`
							: "Host disk"}
						<span className="muted">
							{usage.data?.diskTotalBytes
								? `· ${fmtBytes(usage.data.diskFreeBytes)} free of ${fmtBytes(usage.data.diskTotalBytes)} on ${server?.name ?? "the Skyline server"}`
								: `· ${server?.name ?? "Skyline server"}`}
						</span>
					</div>
				</div>
			</Sec>
			<Sec icon={<Globe className="lucide" />} title="Region">
				<div className="rwvol-item">
					<h4>Volume Region</h4>
					<p className="d">The region where the volume is stored.</p>
					<div className="rwvol-box">
						{server?.name ?? "Skyline server"}
						<span className="muted">
							· Volumes follow their associated service regions.
						</span>
					</div>
				</div>
			</Sec>
			<Sec icon={<Bell className="lucide" />} title="Alerts">
				<VolumeAlerts mountId={mountId} />
			</Sec>
			<Sec icon={<Trash2 className="lucide" />} title="Danger">
				<div className="rwvol-item">
					<h4>Wipe Volume</h4>
					<p className="d">
						Wiping the volume will delete <b>all data</b> of the volume and
						redeploy <b>{owner.name}</b>. Backups in the destination are kept.
					</p>
					<button
						type="button"
						className="btn danger-outline"
						onClick={() => setWiping(true)}
					>
						<Eraser className="lucide" />
						Wipe volume
					</button>
				</div>
				<div className="rwvol-item">
					<h4>Delete Volume</h4>
					{!needsVolume && (
						<p className="d">
							Deleting the volume will <b>detach</b> it from {owner.name} on the
							next deploy. The Docker volume and its data stay on the server.
						</p>
					)}
					{needsVolume ? (
						<>
							<p className="d">
								The service this volume is connected to requires a volume. In
								order to remove this volume, you will have to delete the service
								first.
							</p>
							<button
								type="button"
								className="btn danger"
								disabled
								style={{ opacity: 0.5, cursor: "not-allowed" }}
							>
								<Trash2 className="lucide" />
								Delete Volume
							</button>
						</>
					) : (
						<button
							type="button"
							className="btn danger"
							disabled={delStaged}
							onClick={() => {
								stage({
									id: delId,
									serviceKey,
									serviceName: owner.name,
									label: `Delete volume ${volumeName}`,
									from: mountPath,
									to: undefined,
									record: () => remove.mutateAsync({ mountId }),
									apply: async () => {
										await remove.mutateAsync({ mountId });
										go("");
									},
									redeploy,
								});
								toast(`${volumeName} will be removed on deploy`);
							}}
						>
							<Trash2 className="lucide" />
							{delStaged ? "Deletion staged" : "Delete Volume"}
						</button>
					)}
				</div>
			</Sec>
			<Dialog open={wiping} onClose={() => setWiping(false)}>
				<DialogHead
					title={`Wipe ${volumeName}`}
					danger
					onClose={() => setWiping(false)}
				/>
				<div className="dialog-body rwvol-confirm">
					<p>
						This permanently deletes every file in{" "}
						<b className="mono">{volumeName}</b> and redeploys{" "}
						<b>{owner.name}</b>. This cannot be undone.
					</p>
					<label>
						<span>
							Type <b className="mono">{volumeName}</b> to confirm
						</span>
						<input
							className="input sm mono"
							value={confirm}
							onChange={(e) => setConfirm(e.target.value)}
							autoFocus
						/>
					</label>
				</div>
				<div className="dialog-foot">
					<span className="grow" />
					<button
						type="button"
						className="btn"
						onClick={() => setWiping(false)}
					>
						Cancel
					</button>
					<button
						type="button"
						className="btn danger"
						disabled={confirm !== volumeName || wipe.isPending}
						onClick={doWipe}
					>
						<Eraser className="lucide" />
						{wipe.isPending ? "Wiping…" : "Wipe volume"}
					</button>
				</div>
			</Dialog>
		</div>
	);
}
