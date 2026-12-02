import {
	Archive,
	CalendarClock,
	Check,
	Clock,
	Download,
	Ellipsis,
	EllipsisVertical,
	HardDrive,
	Pause,
	Play,
	Plus,
	RotateCcw,
	Settings2,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import {
	ago,
	type CanvasService,
	cx,
	fmtDate,
	type ServiceType,
} from "../../lib";
import { Dialog, DialogHead, Menu } from "../../ui";
import { useServiceDetail } from "../service-data";
import type { TabProps } from ".";

export const fmtBytes = (n: number | null | undefined) => {
	if (n === null || n === undefined || Number.isNaN(n)) return "—";
	const u = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	let v = n;
	while (v >= 1024 && i < u.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};

/* The three backup schedules mapped to Dokploy cron jobs; the prefix keeps each schedule's files apart
   so keepLatestCount prunes per schedule. */
const PRESETS = [
	{
		key: "daily",
		label: "Daily",
		desc: "Backed up every 24 hours, kept for 6 days",
		cron: "0 3 * * *",
		keep: 6,
	},
	{
		key: "weekly",
		label: "Weekly",
		desc: "Backed up every 7 days, kept for 1 month",
		cron: "0 4 * * 0",
		keep: 4,
	},
	{
		key: "monthly",
		label: "Monthly",
		desc: "Backed up every 30 days, kept for 3 months",
		cron: "0 5 1 * *",
		keep: 3,
	},
] as const;
const MANUAL = { key: "manual", cron: "0 0 1 1 *" };

const normPrefix = (p: string) => {
	const t = p.trim().replace(/^\/+|\/+$/g, "");
	return t ? `${t}/` : "";
};
const presetOf = (prefix: string) =>
	PRESETS.find((p) => normPrefix(prefix) === `${p.key}/`);
const schedOrder = (x: { prefix: string }) => {
	const i = PRESETS.findIndex((p) => p.key === presetOf(x.prefix)?.key);
	return i < 0 ? PRESETS.length : i;
};
const labelOf = (prefix: string, cron: string) =>
	presetOf(prefix)?.label ??
	(normPrefix(prefix) === "manual/" ? "Manual" : cron);
/* Backup files carry an ISO timestamp with ':' and '.' replaced by '-'. */
const dateFromName = (name: string) => {
	const m = name.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/);
	return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null;
};

type Sched = {
	id: string;
	cron: string;
	prefix: string;
	enabled: boolean;
	keep: number | null;
	destinationId: string;
	destinationName: string;
	lastRun: { status: string | null; createdAt: string } | null;
};
// the stock routers hide the failing command; say what failed instead of "[command omitted]"
const listErrors = (
	qs: { isError: boolean; error?: { message: string } | null }[],
) => [
	...new Set(
		qs
			.filter((q) => q.isError)
			.map((q) => {
				const m = q.error?.message ?? "";
				return !m || /command (omitted|execution failed)/i.test(m)
					? "Could not list the backup files in the destination (check the S3 destination and that rclone is available on the server)"
					: m;
			}),
	),
];
type FileRow = {
	key: string;
	name: string;
	size: number;
	date: number | null;
	sched: Sched;
	path: string;
};
type Files = { rows: FileRow[]; loading: boolean; errors: string[] };
type Dest = { destinationId: string; name: string };

export function BackupsTab({ service: s }: TabProps) {
	if (s.type === "redis") {
		const v = s.volumes[0];
		if (!v?.volumeName)
			return (
				<div className="rwbk">
					<div className="rwbk-empty">
						<Clock className="lucide" />
						<b>No volume</b>
						<p>This service has no named volume to back up.</p>
					</div>
				</div>
			);
		return (
			<VolumeBackups
				service={s}
				volumeName={v.volumeName}
				subject="service's volume"
			/>
		);
	}
	return <DatabaseBackups s={s} />;
}

function useDestinations(current: string | undefined) {
	const dests = api.destination.all.useQuery(undefined, { staleTime: 30_000 });
	const list = (dests.data ?? []) as Dest[];
	const storage = api.rw.backupStorage.useQuery(undefined, { staleTime: 60_000, retry: false });
	const internal = storage.data?.configured ? storage.data.destinationId : undefined;
	const [picked, setPicked] = useState<string | undefined>(undefined);
	const destId = picked ?? current ?? (internal && list.some((d) => d.destinationId === internal) ? internal : list[0]?.destinationId);
	return { list, loading: dests.isLoading, destId, setPicked, internal };
}

function DatabaseBackups({ s }: { s: CanvasService }) {
	const detail = useServiceDetail(s.type, s.id);
	const d = detail.data;
	const raw = (d?.backups ?? []) as {
		backupId: string;
		schedule: string;
		prefix: string;
		enabled: boolean | null;
		keepLatestCount: number | null;
		database: string;
		destinationId: string;
		serviceName: string | null;
		metadata: unknown;
		customName: string | null;
		destination?: { name: string } | null;
		deployments?: { status: string | null; createdAt: string }[];
	}[];
	const scheds: Sched[] = raw.map((b) => {
		const runs = [...(b.deployments ?? [])].sort(
			(a, c) => Date.parse(c.createdAt) - Date.parse(a.createdAt),
		);
		return {
			id: b.backupId,
			cron: b.schedule,
			prefix: b.prefix,
			enabled: !!b.enabled,
			keep: b.keepLatestCount,
			destinationId: b.destinationId,
			destinationName: b.destination?.name ?? "",
			lastRun: runs[0] ?? null,
		};
	});
	const dest = useDestinations(raw[0]?.destinationId);
	const [dbName, setDbName] = useState<string | undefined>(undefined);
	const database = dbName ?? raw[0]?.database ?? String(d?.databaseName ?? "");
	const utils = api.useUtils();
	const create = api.backup.create.useMutation();
	const update = api.backup.update.useMutation();
	const remove = api.backup.remove.useMutation();
	const manual = {
		postgres: api.backup.manualBackupPostgres.useMutation(),
		mysql: api.backup.manualBackupMySql.useMutation(),
		mariadb: api.backup.manualBackupMariadb.useMutation(),
		mongo: api.backup.manualBackupMongo.useMutation(),
		libsql: api.backup.manualBackupLibsql.useMutation(),
	} as Partial<
		Record<
			ServiceType,
			{ mutateAsync: (i: { backupId: string }) => Promise<unknown> }
		>
	>;
	const download = api.backup.getDownloadUrl.useMutation();
	const fileQs = api.useQueries((t) =>
		raw.map((b) =>
			t.backup.listBackupFilesByBackupId(
				{ backupId: b.backupId },
				{ retry: false, refetchOnWindowFocus: false, staleTime: 15_000 },
			),
		),
	);
	const files: Files = {
		loading: fileQs.some((q) => q.isLoading),
		errors: listErrors(fileQs),
		rows: fileQs.flatMap((q, i) => {
			const sc = scheds[i]!;
			return (q.data ?? []).map((f) => ({
				key: `${sc.id}:${f.Name}`,
				name: f.Name,
				size: f.Size,
				date: f.ModTime ? Date.parse(f.ModTime) : dateFromName(f.Name),
				sched: sc,
				path: `${String(d?.appName ?? "")}/${normPrefix(raw[i]!.prefix)}${f.Name}`,
			}));
		}),
	};
	const running = raw.flatMap((b) =>
		(b.deployments ?? []).filter((x) => x.status === "running"),
	).length;
	const refetch = async () => {
		await detail.refetch();
		await utils.backup.listBackupFilesByBackupId.invalidate();
	};
	const base = (b: (typeof raw)[number]) => ({
		backupId: b.backupId,
		schedule: b.schedule,
		enabled: !!b.enabled,
		prefix: b.prefix,
		destinationId: b.destinationId,
		database: b.database,
		keepLatestCount: b.keepLatestCount as number,
		serviceName: b.serviceName,
		metadata: b.metadata,
		databaseType: s.type as "postgres",
		customName: b.customName ?? undefined,
	});
	const createSched = (p: {
		prefix: string;
		cron: string;
		keep: number | null;
		enabled: boolean;
	}) => {
		if (!dest.destId) throw new Error("Add an S3 destination first");
		if (!database) throw new Error("Set the database to back up");
		return create.mutateAsync({
			schedule: p.cron,
			enabled: p.enabled,
			prefix: p.prefix,
			destinationId: dest.destId,
			database,
			keepLatestCount: p.keep ?? undefined,
			databaseType: s.type as "postgres",
			backupType: "database",
			serviceName: null,
			[`${s.type}Id`]: s.id,
		});
	};
	const runNow = async (target?: Sched) => {
		const mut = manual[s.type];
		if (!mut) return;
		let id = target?.id ?? scheds.find((x) => x.enabled)?.id ?? scheds[0]?.id;
		if (!id) {
			await createSched({
				prefix: MANUAL.key,
				cron: MANUAL.cron,
				keep: null,
				enabled: false,
			});
			const r = await detail.refetch();
			id = (
				(r as { data?: { backups?: { backupId: string; prefix: string }[] } })
					.data?.backups ?? []
			).find((b) => normPrefix(b.prefix) === "manual/")?.backupId;
			if (!id) throw new Error("Could not create the manual backup");
		}
		await mut.mutateAsync({ backupId: id });
		await refetch();
	};

	return (
		<BackupsBody
			subject="database"
			scheds={scheds}
			dest={dest}
			files={files}
			running={running}
			extra={
				<label className="rwbk-field">
					<span>Database</span>
					<input
						className="input sm mono"
						value={database}
						placeholder={s.type === "mongo" ? "database name" : ""}
						onChange={(e) => setDbName(e.target.value)}
					/>
				</label>
			}
			onToggle={async (p, on) => {
				const existing = raw.find((b) => presetOf(b.prefix)?.key === p.key);
				if (on && !existing)
					await createSched({
						prefix: p.key,
						cron: p.cron,
						keep: p.keep,
						enabled: true,
					});
				else if (on && existing)
					await update.mutateAsync({ ...base(existing), enabled: true });
				else if (existing)
					await remove.mutateAsync({ backupId: existing.backupId });
				await refetch();
			}}
			onDestination={async (id) => {
				dest.setPicked(id);
				await Promise.all(
					raw.map((b) => update.mutateAsync({ ...base(b), destinationId: id })),
				);
				await refetch();
			}}
			onRun={runNow}
			onEnable={async (sc, on) => {
				const b = raw.find((x) => x.backupId === sc.id);
				if (b) await update.mutateAsync({ ...base(b), enabled: on });
				await refetch();
			}}
			onDelete={async (sc) => {
				await remove.mutateAsync({ backupId: sc.id });
				await refetch();
			}}
			onAdd={async (p) => {
				await createSched({ ...p, enabled: true });
				await refetch();
			}}
			onDownload={async (f) => {
				const { url } = await download.mutateAsync({
					backupId: f.sched.id,
					fileName: f.name,
				});
				window.open(url, "_blank", "noopener");
			}}
			restore={(f, close) => (
				<DbRestore s={s} file={f} defaultDb={database} onClose={close} />
			)}
		/>
	);
}

export function VolumeBackups({
	service: s,
	volumeName,
	subject,
}: {
	service: CanvasService;
	volumeName: string;
	subject: string;
}) {
	const detail = useServiceDetail(s.type, s.id);
	const list = api.volumeBackups.list.useQuery(
		{ id: s.id, volumeBackupType: s.type },
		{ refetchOnWindowFocus: false },
	);
	const raw = (list.data ?? []).filter((b) => b.volumeName === volumeName);
	const scheds: Sched[] = raw.map((b) => ({
		id: b.volumeBackupId,
		cron: b.cronExpression,
		prefix: b.prefix,
		enabled: !!b.enabled,
		keep: b.keepLatestCount,
		destinationId: b.destinationId,
		destinationName: "",
		lastRun: null,
	}));
	const dest = useDestinations(raw[0]?.destinationId);
	for (const sc of scheds)
		sc.destinationName =
			dest.list.find((x) => x.destinationId === sc.destinationId)?.name ?? "";
	const serverId =
		(detail.data?.serverId as string | null | undefined) ?? undefined;
	const appNameOf = (b: (typeof raw)[number]) => {
		const own =
			b.application ??
			b.postgres ??
			b.mysql ??
			b.mariadb ??
			b.mongo ??
			b.redis ??
			b.libsql;
		if (b.compose)
			return b.serviceName
				? `${b.compose.appName}_${b.serviceName}`
				: b.compose.appName;
		return own?.appName ?? b.appName;
	};
	const utils = api.useUtils();
	const create = api.volumeBackups.create.useMutation();
	const update = api.volumeBackups.update.useMutation();
	const remove = api.volumeBackups.delete.useMutation();
	const runMut = api.volumeBackups.runManually.useMutation();
	const fileQs = api.useQueries((t) =>
		raw.map((b) =>
			t.backup.listBackupFiles(
				{
					destinationId: b.destinationId,
					search: `${appNameOf(b)}/${normPrefix(b.prefix)}`,
					serverId,
				},
				{ retry: false, refetchOnWindowFocus: false, staleTime: 15_000 },
			),
		),
	);
	const files: Files = {
		loading: fileQs.some((q) => q.isLoading),
		errors: listErrors(fileQs),
		rows: fileQs.flatMap((q, i) =>
			(q.data ?? [])
				.filter(
					(f) =>
						!f.IsDir &&
						f.Name.startsWith(`${volumeName}-`) &&
						f.Name.endsWith(".tar"),
				)
				.map((f) => ({
					key: `${scheds[i]!.id}:${f.Path}`,
					name: f.Name,
					size: f.Size,
					date: dateFromName(f.Name),
					sched: scheds[i]!,
					path: f.Path,
				})),
		),
	};
	const refetch = async () => {
		await list.refetch();
		await utils.backup.listBackupFiles.invalidate();
	};
	const base = (b: (typeof raw)[number]) => ({
		volumeBackupId: b.volumeBackupId,
		name: b.name,
		volumeName: b.volumeName,
		prefix: b.prefix,
		serviceType: b.serviceType,
		serviceName: b.serviceName,
		turnOff: b.turnOff,
		cronExpression: b.cronExpression,
		keepLatestCount: b.keepLatestCount,
		enabled: b.enabled,
		destinationId: b.destinationId,
		[`${s.type}Id`]: s.id,
	});
	const createSched = (p: {
		prefix: string;
		cron: string;
		keep: number | null;
		enabled: boolean;
	}) => {
		if (!dest.destId) throw new Error("Add an S3 destination first");
		return create.mutateAsync({
			name: `${volumeName}-${p.prefix}`,
			volumeName,
			prefix: p.prefix,
			serviceType: s.type,
			serviceName: null,
			cronExpression: p.cron,
			keepLatestCount: p.keep,
			enabled: p.enabled,
			turnOff: false,
			destinationId: dest.destId,
			[`${s.type}Id`]: s.id,
		});
	};
	const runNow = async (target?: Sched) => {
		let id = target?.id ?? scheds.find((x) => x.enabled)?.id ?? scheds[0]?.id;
		if (!id) {
			const created = (await createSched({
				prefix: MANUAL.key,
				cron: MANUAL.cron,
				keep: null,
				enabled: false,
			})) as { volumeBackupId?: string } | undefined;
			id =
				created?.volumeBackupId ??
				(await list.refetch()).data?.find(
					(b) =>
						b.volumeName === volumeName && normPrefix(b.prefix) === "manual/",
				)?.volumeBackupId;
			if (!id) throw new Error("Could not create the manual backup");
		}
		const ok = await runMut.mutateAsync({ volumeBackupId: id });
		if (ok === false) throw new Error("The volume backup failed");
		await refetch();
	};
	const canRestore = true;

	return (
		<BackupsBody
			subject={subject}
			scheds={scheds}
			dest={dest}
			files={files}
			running={0}
			onToggle={async (p, on) => {
				const existing = raw.find((b) => presetOf(b.prefix)?.key === p.key);
				if (on && !existing)
					await createSched({
						prefix: p.key,
						cron: p.cron,
						keep: p.keep,
						enabled: true,
					});
				else if (on && existing)
					await update.mutateAsync({ ...base(existing), enabled: true });
				else if (existing)
					await remove.mutateAsync({ volumeBackupId: existing.volumeBackupId });
				await refetch();
			}}
			onDestination={async (id) => {
				dest.setPicked(id);
				await Promise.all(
					raw.map((b) => update.mutateAsync({ ...base(b), destinationId: id })),
				);
				await refetch();
			}}
			onRun={runNow}
			onEnable={async (sc, on) => {
				const b = raw.find((x) => x.volumeBackupId === sc.id);
				if (b) await update.mutateAsync({ ...base(b), enabled: on });
				await refetch();
			}}
			onDelete={async (sc) => {
				await remove.mutateAsync({ volumeBackupId: sc.id });
				await refetch();
			}}
			onAdd={async (p) => {
				await createSched({ ...p, enabled: true });
				await refetch();
			}}
			restore={
				canRestore
					? (f, close) => (
							<VolumeRestore
								s={s}
								file={f}
								volumeName={volumeName}
								serverId={serverId}
								onClose={close}
							/>
						)
					: undefined
			}
		/>
	);
}

type BodyProps = {
	subject: string;
	scheds: Sched[];
	dest: ReturnType<typeof useDestinations>;
	files: Files;
	running: number;
	extra?: ReactNode;
	onToggle: (p: (typeof PRESETS)[number], on: boolean) => Promise<unknown>;
	onDestination: (id: string) => Promise<unknown>;
	onRun: (s?: Sched) => Promise<unknown>;
	onEnable: (s: Sched, on: boolean) => Promise<unknown>;
	onDelete: (s: Sched) => Promise<unknown>;
	onAdd: (p: {
		prefix: string;
		cron: string;
		keep: number | null;
	}) => Promise<unknown>;
	onDownload?: (f: FileRow) => Promise<unknown>;
	restore?: (f: FileRow, close: () => void) => ReactNode;
};

function BackupsBody(p: BodyProps) {
	const [busy, setBusy] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const [advanced, setAdvanced] = useState(false);
	const [restoring, setRestoring] = useState<FileRow | null>(null);
	const noDest = !p.dest.loading && p.dest.list.length === 0;
	const active = p.scheds
		.filter((x) => normPrefix(x.prefix) !== "manual/")
		.sort((a, b) => schedOrder(a) - schedOrder(b));
	const rows = [...p.files.rows].sort((a, b) => (b.date ?? 0) - (a.date ?? 0));
	const on = PRESETS.filter((x) =>
		p.scheds.some((y) => presetOf(y.prefix)?.key === x.key && y.enabled),
	);
	const act = async (
		key: string,
		label: string,
		fn: () => Promise<unknown>,
		done?: string,
	) => {
		setBusy(key);
		const id = toast.loading(label);
		try {
			await fn();
			toast.success(done ?? "Done", { id });
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e), { id });
		} finally {
			setBusy(null);
		}
	};
	const togglePreset = (x: (typeof PRESETS)[number], isOn: boolean) =>
		act(
			x.key,
			isOn
				? `Removing ${x.label.toLowerCase()} backups…`
				: `Scheduling ${x.label.toLowerCase()} backups…`,
			() => p.onToggle(x, !isOn),
			isOn ? `${x.label} backups removed` : `${x.label} backups scheduled`,
		);
	const n = rows.length;

	return (
		<div className="rwbk">
			<div className="rwv-head">
				<div className="rwv-bar">
					<span className="rwv-title">
						{n ? `${n} Backup${n === 1 ? "" : "s"}` : "Backups"}
					</span>
					<div className="rwv-acts-top">
						<Menu
							label="Backup schedule"
							triggerClassName={cx("rwv-act", on.length > 0 && "on")}
							align="right"
							width={300}
							className="rwbk-sched-menu"
							trigger={
								<>
									<CalendarClock className="lucide" />
									{on.length ? on.map((x) => x.label).join(" · ") : "Schedule"}
								</>
							}
						>
							<div className="mlabel">Automatic backups</div>
							{PRESETS.map((x) => {
								const isOn = on.includes(x);
								return (
									<button
										key={x.key}
										type="button"
										className="mi"
										data-keep
										disabled={noDest || busy === x.key}
										onClick={() => togglePreset(x, isOn)}
									>
										<span className={cx("checkbox", isOn && "on")}>
											{isOn && <Check className="lucide" />}
										</span>
										<span className="rwbk-mi-txt">
											{x.label}
											<small>{x.desc}</small>
										</span>
									</button>
								);
							})}
							<div className="msep" />
							<button
								type="button"
								className="mi"
								disabled={noDest}
								onClick={() => setAdding(true)}
							>
								<Plus className="lucide" />
								Custom schedule…
							</button>
						</Menu>
						<Menu
							label="Backup settings"
							triggerClassName="rwv-act rwbk-more"
							align="right"
							width={220}
							trigger={<Ellipsis className="lucide" />}
						>
							<button type="button" className="mi" onClick={() => setAdvanced(true)}>
								<Settings2 className="lucide" />
								Advanced settings
							</button>
							<a className="mi" href="/workspace/backups">
								<HardDrive className="lucide" />
								Manage destinations
							</a>
						</Menu>
						<button
							type="button"
							className="rwv-new"
							disabled={noDest || busy === "run"}
							onClick={() =>
								act("run", "Creating backup…", () => p.onRun(), "Backup created")
							}
						>
							<Plus className="lucide" />
							{busy === "run" ? "Creating…" : "New Backup"}
						</button>
					</div>
				</div>
			</div>

			{noDest && (
				<div className="rwv-banner">
					<HardDrive className="lucide" />
					<p>
						Backups need a storage destination.{" "}
						<a className="lnk" href="/workspace/backups">
							Set up backup storage
						</a>
					</p>
				</div>
			)}

			{active.length > 0 && (
				<div className="rwv-list rwbk-scheds">
					{active.map((x) => {
						const failed = x.lastRun?.status === "error";
						return (
							<div key={x.id} className={cx("rwv-row", !x.enabled && "off")}>
								<span className="rwv-ico">
									<CalendarClock className="lucide" />
								</span>
								<span className="rwbk-k">{labelOf(x.prefix, x.cron)}</span>
								<span className="rwbk-meta">
									{presetOf(x.prefix)?.desc ??
										`cron ${x.cron}${x.keep ? ` · keep ${x.keep}` : ""}`}
								</span>
								{!x.enabled && <span className="badge">Paused</span>}
								{x.lastRun && (
									<span className={cx("rwbk-last", failed && "bad")}>
										{failed ? "Failed" : x.lastRun.status === "running" ? "Running" : "Last run"}{" "}
										{ago(x.lastRun.createdAt)}
									</span>
								)}
								<Menu
									label="Schedule actions"
									triggerClassName="rwv-kebab"
									trigger={<EllipsisVertical className="lucide" />}
									align="right"
									width={200}
									className="rwv-rowmenu"
								>
									<button
										type="button"
										className="mi"
										disabled={!!busy}
										onClick={() =>
											act(x.id, "Creating backup…", () => p.onRun(x), "Backup created")
										}
									>
										<Play className="lucide" />
										Run now
									</button>
									<button
										type="button"
										className="mi"
										disabled={!!busy}
										onClick={() =>
											act(
												x.id,
												x.enabled ? "Pausing…" : "Resuming…",
												() => p.onEnable(x, !x.enabled),
												x.enabled ? "Schedule paused" : "Schedule resumed",
											)
										}
									>
										{x.enabled ? <Pause className="lucide" /> : <Play className="lucide" />}
										{x.enabled ? "Pause" : "Resume"}
									</button>
									<button
										type="button"
										className="mi danger"
										disabled={!!busy}
										onClick={() =>
											act(x.id, "Removing schedule…", () => p.onDelete(x), "Schedule removed")
										}
									>
										<Trash2 className="lucide" />
										Remove
									</button>
								</Menu>
							</div>
						);
					})}
				</div>
			)}

			{p.files.errors.map((e) => (
				<div key={e} className="rwbk-error">
					<TriangleAlert className="lucide" />
					{e}
				</div>
			))}
			{p.running > 0 && (
				<div className="rwv-row rwbk-running">
					<span className="rwbk-spin" />
					Backup in progress…
				</div>
			)}
			{p.files.loading && !rows.length ? (
				<div className="rwv-list">
					{[0, 1, 2].map((i) => (
						<div key={i} className="skeleton" style={{ height: 36 }} />
					))}
				</div>
			) : rows.length === 0 ? (
				<div className="rwv-empty">
					<b>No Backups</b>
					<p>
						Create one with <b className="rwbk-em">New Backup</b> or pick a{" "}
						<b className="rwbk-em">Schedule</b>.
					</p>
				</div>
			) : (
				<div className="rwv-list rwbk-files">
					{rows.map((f) => (
						<div key={f.key} className="rwv-row">
							<span className="rwv-ico">
								<Archive className="lucide" />
							</span>
							<span className="rwbk-k" title={f.name}>
								{f.date ? fmtDate(new Date(f.date)) : f.name}
							</span>
							<span className="rwbk-chip">{labelOf(f.sched.prefix, f.sched.cron)}</span>
							<span className="rwbk-meta">{fmtBytes(f.size)}</span>
							<span className="rwbk-last">{f.date ? ago(new Date(f.date)) : ""}</span>
							<Menu
								label="Backup actions"
								triggerClassName="rwv-kebab"
								trigger={<EllipsisVertical className="lucide" />}
								align="right"
								width={200}
								className="rwv-rowmenu"
							>
								{p.restore && (
									<button type="button" className="mi" onClick={() => setRestoring(f)}>
										<RotateCcw className="lucide" />
										Restore
									</button>
								)}
								{p.onDownload && (
									<button
										type="button"
										className="mi"
										onClick={() =>
											act(f.key, "Preparing download…", () => p.onDownload!(f), "Download started")
										}
									>
										<Download className="lucide" />
										Download
									</button>
								)}
							</Menu>
						</div>
					))}
				</div>
			)}

			<AddSchedule
				open={adding}
				onClose={() => setAdding(false)}
				onAdd={(x) =>
					act("add", "Creating schedule…", () => p.onAdd(x), "Schedule created")
				}
			/>
			<Dialog open={advanced} onClose={() => setAdvanced(false)}>
				<DialogHead title="Advanced settings" onClose={() => setAdvanced(false)} />
				<div className="dialog-body rwbk-form">
					<label>
						<span>Destination</span>
						<select
							className="input sm"
							value={p.dest.destId ?? ""}
							disabled={!!busy || noDest}
							onChange={(e) =>
								act(
									"dest",
									"Updating destination…",
									() => p.onDestination(e.target.value),
									"Destination updated",
								)
							}
						>
							{p.dest.list.map((x) => (
								<option key={x.destinationId} value={x.destinationId}>
									{x.destinationId === p.dest.internal ? "Skyline storage (default)" : x.name}
								</option>
							))}
						</select>
						<small>Where every backup of this {p.subject} is uploaded.</small>
					</label>
					{p.extra}
				</div>
				<div className="dialog-foot">
					<a className="btn ghost" href="/workspace/backups">
						Manage destinations
					</a>
					<span className="grow" />
					<button type="button" className="btn" onClick={() => setAdvanced(false)}>
						Done
					</button>
				</div>
			</Dialog>
			<Dialog open={!!restoring} onClose={() => setRestoring(null)} size="wide">
				{restoring && p.restore?.(restoring, () => setRestoring(null))}
			</Dialog>
		</div>
	);
}

const REPEAT = [
	{ label: "Every hour", cron: "0 * * * *" },
	{ label: "Every 6 hours", cron: "0 */6 * * *" },
	{ label: "Every day at 03:00", cron: "0 3 * * *" },
] as const;

function cronField(f: string, min: number, max: number): Set<number> | null {
	const out = new Set<number>();
	for (const part of f.split(",")) {
		const m = part.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
		if (!m) return null;
		const step = m[2] ? Number(m[2]) : 1;
		const [lo, hi] = m[1] === "*" ? [min, max] : m[1]!.includes("-") ? m[1]!.split("-").map(Number) as [number, number] : [Number(m[1]), m[2] ? max : Number(m[1])];
		if (step < 1 || lo! < min || hi! > max || lo! > hi!) return null;
		for (let v = lo!; v <= hi!; v += step) out.add(v);
	}
	return out;
}

/* Backup crons run in the Skyline container, whose clock is UTC. */
function nextRuns(expr: string, count = 3): Date[] | null {
	const f = expr.trim().split(/\s+/);
	if (f.length !== 5) return null;
	const [mi, h, dom, mo, dow] = [cronField(f[0]!, 0, 59), cronField(f[1]!, 0, 23), cronField(f[2]!, 1, 31), cronField(f[3]!, 1, 12), cronField(f[4]!.replace(/\b7\b/g, "0"), 0, 6)];
	if (!mi || !h || !dom || !mo || !dow) return null;
	const domAny = f[2] === "*";
	const dowAny = f[4] === "*";
	const out: Date[] = [];
	const t = new Date();
	t.setUTCSeconds(0, 0);
	t.setUTCMinutes(t.getUTCMinutes() + 1);
	const end = t.getTime() + 400 * 86_400_000;
	while (out.length < count && t.getTime() < end) {
		const dayOk = domAny || dowAny ? dom.has(t.getUTCDate()) && dow.has(t.getUTCDay()) : dom.has(t.getUTCDate()) || dow.has(t.getUTCDay());
		if (!mo.has(t.getUTCMonth() + 1) || !dayOk) {
			t.setUTCHours(24, 0, 0, 0);
			continue;
		}
		if (!h.has(t.getUTCHours())) {
			t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0);
			continue;
		}
		if (mi.has(t.getUTCMinutes())) out.push(new Date(t));
		t.setUTCMinutes(t.getUTCMinutes() + 1);
	}
	return out;
}

const fmtRun = (d: Date) => {
	const time = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
	const today = new Date();
	const sameDay = d.toISOString().slice(0, 10) === today.toISOString().slice(0, 10);
	return sameDay ? time : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })} ${time}`;
};

function AddSchedule({
	open,
	onClose,
	onAdd,
}: {
	open: boolean;
	onClose: () => void;
	onAdd: (p: {
		prefix: string;
		cron: string;
		keep: number | null;
	}) => Promise<unknown>;
}) {
	const [cron, setCron] = useState<string>(REPEAT[1].cron);
	const [prefix, setPrefix] = useState("custom");
	const [keep, setKeep] = useState("7");
	const [custom, setCustom] = useState(false);
	const cronRef = useRef<HTMLInputElement>(null);
	const runs = nextRuns(cron);
	const valid = !!runs?.length && prefix.trim().length > 0;
	const picked = custom ? null : REPEAT.find((r) => r.cron === cron.trim());
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="Custom schedule" onClose={onClose} />
			<div className="dialog-body rwbk-form">
				<div className="rwbk-fl">
					<span>Repeat</span>
					<div className="rwbk-chips">
						{REPEAT.map((r) => (
							<button
								key={r.cron}
								type="button"
								className={cx("rwbk-chipbtn", picked?.cron === r.cron && "on")}
								onClick={() => {
									setCustom(false);
									setCron(r.cron);
								}}
							>
								{r.label}
							</button>
						))}
						<button
							type="button"
							className={cx("rwbk-chipbtn", !picked && "on")}
							onClick={() => {
								setCustom(true);
								cronRef.current?.focus();
							}}
						>
							Custom cron
						</button>
					</div>
				</div>
				<label>
					<span>Cron expression</span>
					<input
						ref={cronRef}
						className="input sm mono"
						value={cron}
						onChange={(e) => {
							setCustom(true);
							setCron(e.target.value);
						}}
						placeholder="0 3 * * *"
						spellCheck={false}
					/>
					{runs?.length ? (
						<small className="rwbk-next">
							Next runs: {runs.map((d, i) => (
								<b key={d.getTime()}>
									{i > 0 && <span className="sep">·</span>}
									{fmtRun(d)}
								</b>
							))}{" "}
							UTC
						</small>
					) : (
						<small className="rwbk-next bad">
							{runs ? "This expression never runs." : "Minute, hour, day of month, month, day of week."}
						</small>
					)}
				</label>
				<div className="rwbk-two">
					<label>
						<span>Keep latest</span>
						<input
							className="input sm"
							type="number"
							min={1}
							value={keep}
							onChange={(e) => setKeep(e.target.value)}
							placeholder="All"
						/>
					</label>
					<label>
						<span>Folder</span>
						<input
							className="input sm mono"
							value={prefix}
							onChange={(e) => setPrefix(e.target.value)}
						/>
					</label>
				</div>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn primary"
					disabled={!valid}
					onClick={() => {
						void onAdd({
							cron: cron.trim(),
							prefix: prefix.trim(),
							keep: keep ? Number(keep) : null,
						});
						onClose();
					}}
				>
					Add schedule
				</button>
			</div>
		</Dialog>
	);
}

function LogBox({ lines, done }: { lines: string[]; done: boolean }) {
	const ref = useRef<HTMLPreElement>(null);
	useEffect(() => {
		if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
	}, [lines.length]);
	return (
		<pre ref={ref} className="rwbk-log">
			{lines.join("\n")}
			{!done && <span className="rwbk-cursor">▍</span>}
		</pre>
	);
}

function DbRestore({
	s,
	file,
	defaultDb,
	onClose,
}: {
	s: CanvasService;
	file: FileRow;
	defaultDb: string;
	onClose: () => void;
}) {
	const [db, setDb] = useState(defaultDb);
	const [started, setStarted] = useState(false);
	const [done, setDone] = useState(false);
	const [lines, setLines] = useState<string[]>([]);
	api.backup.restoreBackupWithLogs.useSubscription(
		{
			databaseId: s.id,
			databaseType: s.type as "postgres",
			backupType: "database",
			databaseName: db,
			backupFile: file.path,
			destinationId: file.sched.destinationId,
			metadata: {},
		},
		{
			enabled: started && !done,
			onData(log) {
				setLines((l) => [...l, String(log)]);
				if (/Restore completed successfully|^Error:/.test(String(log)))
					setDone(true);
			},
			onError(e) {
				setLines((l) => [...l, `Error: ${e.message}`]);
				setDone(true);
			},
		},
	);
	return (
		<>
			<DialogHead title="Restore backup" onClose={onClose} />
			<div className="dialog-body rwbk-form">
				<p className="rwbk-warn">
					Restoring <b className="mono">{file.name}</b> overwrites the current
					data of <b>{s.name}</b>.
				</p>
				<label>
					<span>Database</span>
					<input
						className="input sm mono"
						value={db}
						disabled={started}
						onChange={(e) => setDb(e.target.value)}
					/>
				</label>
				{started && <LogBox lines={lines} done={done} />}
			</div>
			<div className="dialog-foot">
				<span className="grow" />
				<button type="button" className="btn" onClick={onClose}>
					{done ? "Close" : "Cancel"}
				</button>
				{!started && (
					<button
						type="button"
						className="btn danger"
						disabled={!db}
						onClick={() => setStarted(true)}
					>
						<RotateCcw className="lucide" />
						Restore
					</button>
				)}
			</div>
		</>
	);
}

function VolumeRestore({
	s,
	file,
	volumeName,
	serverId,
	onClose,
}: {
	s: CanvasService;
	file: FileRow;
	volumeName: string;
	serverId?: string;
	onClose: () => void;
}) {
	const [started, setStarted] = useState(false);
	const [done, setDone] = useState(false);
	const [lines, setLines] = useState<string[]>([]);
	api.volumeBackups.restoreVolumeBackupWithLogs.useSubscription(
		{
			backupFileName: file.path,
			destinationId: file.sched.destinationId,
			volumeName,
			id: s.id,
			serviceType: s.type as "application" | "compose" | "postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql",
			serverId,
		},
		{
			enabled: started && !done,
			onData(log) {
				setLines((l) => [...l, String(log)]);
				if (/restore completed successfully|restore failed/i.test(String(log)))
					setDone(true);
			},
			onError(e) {
				setLines((l) => [...l, `Error: ${e.message}`]);
				setDone(true);
			},
		},
	);
	return (
		<>
			<DialogHead title="Restore volume backup" onClose={onClose} />
			<div className="dialog-body rwbk-form">
				<p className="rwbk-warn">
					Restoring <b className="mono">{file.name}</b> replaces the content of{" "}
					<b>{volumeName}</b>; {s.name} is stopped and restarted.
				</p>
				{started && <LogBox lines={lines} done={done} />}
			</div>
			<div className="dialog-foot">
				<span className="grow" />
				<button type="button" className="btn" onClick={onClose}>
					{done ? "Close" : "Cancel"}
				</button>
				{!started && (
					<button
						type="button"
						className="btn danger"
						onClick={() => setStarted(true)}
					>
						<RotateCcw className="lucide" />
						Restore
					</button>
				)}
			</div>
		</>
	);
}
