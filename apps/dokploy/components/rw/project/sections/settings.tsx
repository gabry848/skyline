import {
	Braces,
	ChartNoAxesColumn,
	Check,
	ChevronRight,
	Copy,
	EllipsisVertical,
	Eye,
	EyeOff,
	Globe,
	Pencil,
	Plus,
	RefreshCw,
	Search,
	Server,
	Settings,
	Trash2,
	TriangleAlert,
	Users,
	Webhook,
	} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/router";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, type CanvasService, cx, EASE, fmtDate, type ServiceType } from "../../lib";
import { Avatar, useMe } from "../../shell";
import { Dialog, DialogHead, Menu, useCopy } from "../../ui";
import { ServiceIcon } from "../canvas";
import { useProject } from "../context";
import { useServiceActions, useServiceDetail } from "../service-data";
import { bucketize, type ChartSeries, COLORS, fmtBytes, StepChart, useEnvMetrics } from "./observability";
import { PrEnvironments } from "./pr-environments";

const SECTIONS: [string, string, (p: { className?: string }) => ReactNode][] = [
	["general", "General", (p) => <Settings {...p} />],
	["usage", "Usage", (p) => <ChartNoAxesColumn {...p} />],
	["environments", "Environments", (p) => <Server {...p} />],
	["variables", "Shared Variables", (p) => <Globe {...p} />],
	["webhooks", "Deploy Webhooks", (p) => <Webhook {...p} />],
	["members", "Members", (p) => <Users {...p} />],
	["danger", "Danger", (p) => <TriangleAlert {...p} />],
];

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function SettingsSection() {
	const { route, go, href } = useProject();
	const section = SECTIONS.some(([k]) => k === route.settingsSection) ? route.settingsSection! : "general";
	const body: Record<string, () => ReactNode> = {
		general: () => <GeneralSettings />,
		usage: () => <UsageSettings />,
		environments: () => <EnvironmentSettings />,
		variables: () => <SharedVariables />,
		webhooks: () => <WebhookSettings />,
		members: () => <MemberSettings />,
		danger: () => <DangerSettings />,
	};
	return (
		<div id="page" className="rwps">
			<header className="rwps-head">
				<h1>Project Settings</h1>
			</header>
			<div className="rwps-body">
				<aside className="rwps-nav" aria-label="Project settings">
					{SECTIONS.map(([k, label, Icon]) => (
						<a
							key={k}
							href={href(`/settings/${k}`)}
							className={cx(k === section && "active")}
							onClick={(e) => {
								e.preventDefault();
								go(`/settings/${k}`);
							}}
						>
							<Icon />
							<span>{label}</span>
						</a>
					))}
				</aside>
				<main className="rwps-main" key={section}>
					{body[section]!()}
				</main>
			</div>
		</div>
	);
}

function ConfirmDialog({
	open,
	onClose,
	title,
	text,
	word,
	action,
	onConfirm,
}: {
	open: boolean;
	onClose: () => void;
	title: string;
	text: ReactNode;
	word: string;
	action: string;
	onConfirm: () => Promise<void>;
}) {
	const [typed, setTyped] = useState("");
	const [busy, setBusy] = useState(false);
	useEffect(() => {
		if (open) setTyped("");
	}, [open]);
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title={title} danger onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: "0 0 16px" }}>
					{text}
				</p>
				<span className="field-label">
					Type <b style={{ color: "var(--fg)" }}>{word}</b> to confirm
				</span>
				<input className="input sm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type="button"
					className="btn rwps-dz-delete"
					disabled={typed !== word || busy}
					onClick={async () => {
						setBusy(true);
						try {
							await onConfirm();
						} finally {
							setBusy(false);
						}
					}}
				>
					{busy ? `${action}…` : action}
				</button>
			</div>
		</Dialog>
	);
}

function GeneralSettings() {
	const { projectId } = useProject();
	const utils = api.useUtils();
	const copy = useCopy();
	const project = api.project.one.useQuery({ projectId });
	const update = api.project.update.useMutation();
	const [name, setName] = useState("");
	const [desc, setDesc] = useState("");
	const p = project.data;
	useEffect(() => {
		if (!p) return;
		setName(p.name);
		setDesc(p.description ?? "");
	}, [p]);
	const dirty = !!p && (name !== p.name || desc !== (p.description ?? ""));
	const save = async () => {
		if (!name.trim()) return toast.error("Name is required");
		try {
			await update.mutateAsync({ projectId, name: name.trim(), description: desc });
			toast.success("Project updated");
			await Promise.all([utils.project.one.invalidate({ projectId }), utils.project.all.invalidate()]);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	return (
		<>
			<section className="rwps-sec">
				<h2>Project Info</h2>
				<div className="rwps-narrow">
					<div className="rwps-field">
						<label htmlFor="rwps-name">Name</label>
						<input className="input" id="rwps-name" placeholder="awesome project" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && dirty && save()} />
					</div>
					<div className="rwps-field">
						<label htmlFor="rwps-desc">Description</label>
						<input className="input" id="rwps-desc" placeholder="Optional description of this project" value={desc} onChange={(e) => setDesc(e.target.value)} onKeyDown={(e) => e.key === "Enter" && dirty && save()} />
					</div>
					<div className="rwps-field">
						<span className="lbl">Project ID</span>
						<div className="rwps-pid">
							<span>{projectId}</span>
							<button
								type="button"
								className="icon-btn"
								aria-label="Copy Code"
								onClick={async () => {
									await copy(projectId);
									toast("Copied to clipboard");
								}}
							>
								<Copy className="lucide" />
							</button>
						</div>
					</div>
					<div className="row" style={{ gap: 16 }}>
						<button type="button" className="btn primary l" disabled={!dirty || update.isPending} onClick={save}>
							{update.isPending ? "Updating…" : "Update"}
						</button>
						{p?.createdAt && (
							<span className="help" style={{ fontSize: 12 }} title={String(p.createdAt)}>
								Created {fmtDate(p.createdAt)} · {ago(p.createdAt)}
							</span>
						)}
					</div>
				</div>
			</section>
		</>
	);
}

function UsageSettings() {
	const { environmentId, services } = useProject();
	const metrics = useEnvMetrics(environmentId, true);
	const [byService, setByService] = useState(false);
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => setNow(Date.now()), [metrics.dataUpdatedAt]);
	const data = metrics.data ?? [];
	const t1 = now;
	const t0 = t1 - 15 * 60_000;
	const N = 60;
	const sumSeries = (metric: "cpu" | "memory" | "egress" | "disk"): ChartSeries[] => {
		const per = data.map((r) => bucketize(r.points, metric, t0, t1, N));
		const values = Array.from({ length: N }, (_, i) => {
			let any = false;
			let s = 0;
			for (const v of per) {
				if (v[i] !== null && v[i] !== undefined) {
					any = true;
					s += v[i]!;
				}
			}
			return any ? s : null;
		});
		return [{ key: metric, name: "This environment", color: "#51a2ff", values }];
	};
	const latest = (r: (typeof data)[number]) => {
		const p = r.points[r.points.length - 1];
		return p && t1 - p.t < 60_000 ? p : undefined;
	};
	const total = (r: (typeof data)[number], metric: "egress" | "disk") => bucketize(r.points, metric, t0, t1, N).reduce<number>((a, v) => a + (v ?? 0), 0);
	const avg = (r: (typeof data)[number], metric: "cpu" | "memory") => {
		const v = bucketize(r.points, metric, t0, t1, N).filter((x): x is number => x !== null);
		return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
	};
	const cur = {
		mem: data.reduce((a, r) => a + (latest(r)?.mem ?? 0), 0),
		cpu: data.reduce((a, r) => a + (latest(r)?.cpu ?? 0), 0),
		egress: data.reduce((a, r) => a + total(r, "egress"), 0),
	};
	const mountIds = services.flatMap((s) => s.volumes.map((v) => v.mountId));
	const volQs = api.useQueries((t) => mountIds.map((mountId) => t.rw.volumeUsage({ mountId }, { retry: false, refetchOnWindowFocus: false, staleTime: 60_000 })));
	const volLoaded = volQs.filter((q) => q.data?.usedBytes !== null && q.data?.usedBytes !== undefined);
	const volUsed = volLoaded.reduce((a, q) => a + (q.data?.usedBytes ?? 0), 0);
	const volText = !mountIds.length ? "No volumes" : volQs.some((q) => q.isLoading) ? "…" : volLoaded.length ? fmtBytes(volUsed) : "—";
	const colorOf = (r: { type: string; id: string }) => COLORS[Math.max(0, services.findIndex((s) => s.type === r.type && s.id === r.id)) % COLORS.length]!;

	return (
		<>
			<section className="rwps-sec" style={{ paddingBottom: 0 }}>
				<h2>Current Usage</h2>
				{metrics.error ? (
					<p className="rwps-desc">{metrics.error.message}</p>
				) : (
					<div className="rwps-us-card">
						{(
							[
								["Memory Usage", fmtBytes(cur.mem)],
								["CPU Usage", `${cur.cpu.toFixed(3)} vCPU`],
								["Network Usage (Egress, 15 min)", fmtBytes(cur.egress)],
								["Volume Usage", volText],
							] as const
						).map(([l, v]) => (
							<div key={l} className="rwps-us-row">
								<span>{l}</span>
								<b>{v}</b>
							</div>
						))}
					</div>
				)}
				<p className="help" style={{ fontSize: 12, margin: "8px 0 0" }}>
					Live container stats of this environment&apos;s services; volume usage is the size on disk of their volumes.
				</p>
			</section>
			<section className="rwps-sec" style={{ paddingTop: 49 }}>
				<h2 style={{ maxWidth: 768 }}>
					Details <span className="muted" style={{ fontSize: 13, fontWeight: 400 }}>last 15 min</span>
					<span className="grow" />
					<button type="button" className="btn" style={{ fontWeight: 400 }} onClick={() => setByService(true)}>
						View Usage by Service
					</button>
				</h2>
				<div className="rwps-us-charts">
					{(
						[
							["CPU", "cpu"],
							["Memory", "memory"],
							["Network Egress", "egress"],
							["Disk I/O", "disk"],
						] as const
					).map(([t, m]) => (
						<div key={m} className="rwps-us-chart">
							<h3>{t}</h3>
							<StepChart metric={m} series={sumSeries(m)} t0={t0} t1={t1} height={170} empty={metrics.isLoading ? "Loading…" : undefined} />
						</div>
					))}
				</div>
			</section>
			<Dialog open={byService} onClose={() => setByService(false)} size="wide">
				<DialogHead title="Usage by Service" onClose={() => setByService(false)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: "0 0 12px" }}>
						Averages over the last 15 minutes.
					</p>
					<table className="tbl">
						<thead>
							<tr>
								<th>Service</th>
								<th>CPU</th>
								<th>Memory</th>
								<th>Egress</th>
								<th style={{ textAlign: "right" }}>Containers</th>
							</tr>
						</thead>
						<tbody>
							{data.map((r) => (
								<tr key={`${r.type}:${r.id}`}>
									<td>
										<span className="row" style={{ gap: 8 }}>
											<i style={{ width: 8, height: 8, borderRadius: 99, background: colorOf(r), display: "inline-block" }} />
											{r.name}
										</span>
									</td>
									<td>{avg(r, "cpu").toFixed(3)} vCPU</td>
									<td>{fmtBytes(avg(r, "memory"))}</td>
									<td>{fmtBytes(total(r, "egress"))}</td>
									<td style={{ textAlign: "right" }}>
										{r.running}/{r.containers}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</Dialog>
		</>
	);
}

type EnvRow = { environmentId: string; name: string; isDefault: boolean; createdAt: string; env: string; description?: string | null };

// byProjectId is filtered by member access but omits env/createdAt; project.one has every column.
function useEnvs() {
	const { projectId } = useProject();
	const q = api.environment.byProjectId.useQuery({ projectId });
	const project = api.project.one.useQuery({ projectId });
	const full = new Map(
		((project.data?.environments ?? []) as unknown as EnvRow[]).map((e) => [e.environmentId, e]),
	);
	const envs = ((q.data ?? []) as unknown as (EnvRow & Record<string, unknown>)[]).map(
		(e) =>
			({
				...e,
				env: full.get(e.environmentId)?.env ?? "",
				createdAt: full.get(e.environmentId)?.createdAt ?? "",
			}) as EnvRow & Record<string, unknown>,
	);
	return { ...q, envs };
}

function EnvironmentSettings() {
	const { projectId, environmentId, services } = useProject();
	const me = useMe();
	const utils = api.useUtils();
	const { envs } = useEnvs();
	const create = api.environment.create.useMutation();
	const duplicate = api.environment.duplicate.useMutation();
	const update = api.environment.update.useMutation();
	const remove = api.environment.remove.useMutation();
	const current = envs.find((e) => e.environmentId === environmentId) ?? envs.find((e) => e.isDefault) ?? envs[0];
	const [newOpen, setNewOpen] = useState<null | { from?: EnvRow }>(null);
	const [newName, setNewName] = useState("");
	const [mode, setMode] = useState<"duplicate" | "empty">("duplicate");
	const [rename, setRename] = useState<EnvRow | null>(null);
	const [renameTo, setRenameTo] = useState("");
	const [del, setDel] = useState<EnvRow | null>(null);
	const refresh = () =>
		Promise.all([
			utils.environment.byProjectId.invalidate({ projectId }),
			utils.project.one.invalidate({ projectId }),
			utils.rw.prEnvironments.invalidate({ projectId }),
		]);
	const shortAgo = (iso: string) => {
		const s = Math.max(1, (Date.now() - new Date(iso).getTime()) / 1000);
		if (s < 3600) return `${Math.round(s / 60)}m ago`;
		if (s < 86400) return `${Math.round(s / 3600)}h ago`;
		return `${Math.round(s / 86400)}d ago`;
	};
	// Dokploy keeps no updatedAt on environments: use the latest service creation or deployment in it.
	const updatedOf = (e: EnvRow & Record<string, unknown>) => {
		const times = [e.createdAt, ...ENV_KEYS.flatMap(([key]) => ((e[key] as { createdAt?: string }[] | undefined) ?? []).map((r) => r.createdAt))];
		if (e.environmentId === environmentId) times.push(...services.map((sv) => sv.lastDeployment?.createdAt as string | undefined));
		const ms = times.map((t) => (t ? new Date(t).getTime() : Number.NaN)).filter((t) => Number.isFinite(t));
		return ms.length ? new Date(Math.max(...ms)).toISOString() : null;
	};
	const source = newOpen?.from ?? current;
	const submitNew = async () => {
		const n = newName.trim();
		if (!n) return toast.error("Name is required");
		try {
			if (mode === "duplicate" && source) await duplicate.mutateAsync({ environmentId: source.environmentId, name: n });
			else await create.mutateAsync({ projectId, name: n });
			toast.success(`Environment ${n} created`);
			setNewOpen(null);
			await refresh();
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	return (
		<>
			<section className="rwps-sec">
				<h2>Environments</h2>
				<p className="rwps-desc" style={{ margin: 0 }}>
					Each environment gives you an isolated instance of each service.
				</p>
				<div className="rwps-envs">
					<AnimatePresence initial={false}>
						{envs.map((e) => (
							<motion.div key={e.environmentId} layout className="rwps-env-row" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
								<span title={e.environmentId === current?.environmentId ? "Current environment" : undefined} style={{ width: 16, display: "grid" }}>
									{e.environmentId === current?.environmentId && <Check className="lucide ck" />}
								</span>
								<Link className="nm" href={`/project/${projectId}?environmentId=${e.environmentId}`}>
									{e.name}
									{e.isDefault && <span className="muted" style={{ fontSize: 13, marginLeft: 8 }}>default</span>}
								</Link>
								<span className="upd">
									{updatedOf(e) && `Updated ${shortAgo(updatedOf(e)!)}`} <Avatar size={16} image={me.image} initial={me.initial} />
								</span>
								<Menu label="Environment actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
									<button
										type="button"
										className="mi"
										style={e.isDefault ? { opacity: 0.45 } : undefined}
										title={e.isDefault ? "The default environment cannot be renamed" : undefined}
										onClick={() => {
											if (e.isDefault) return toast.error("The default environment cannot be renamed");
											setRename(e);
											setRenameTo(e.name);
										}}
									>
										<Pencil className="lucide" />
										Rename
									</button>
									<button
										type="button"
										className="mi"
										onClick={() => {
											setNewOpen({ from: e });
											setNewName(`${e.name}-copy`);
											setMode("duplicate");
										}}
									>
										<Copy className="lucide" />
										Duplicate
									</button>
									<div className="msep" />
									<button type="button" className="mi danger" onClick={() => (e.isDefault ? toast.error("The default environment cannot be deleted") : setDel(e))}>
										<Trash2 className="lucide" />
										Delete
									</button>
								</Menu>
							</motion.div>
						))}
					</AnimatePresence>
				</div>
				<button
					type="button"
					className="btn primary"
					onClick={() => {
						setNewOpen({});
						setNewName("");
						setMode("duplicate");
					}}
				>
					<Plus className="lucide" />
					New Environment
				</button>
			</section>
			<PrEnvironments onEnvironmentsChanged={refresh} />
			<Dialog open={!!newOpen} onClose={() => setNewOpen(null)}>
				<DialogHead title="New Environment" onClose={() => setNewOpen(null)} />
				<div className="dialog-body">
					<span className="field-label">Name</span>
					<input className="input sm" placeholder="staging" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && submitNew()} style={{ marginBottom: 16 }} />
					<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
						<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setMode("duplicate")}>
							<span className={cx("radio", mode === "duplicate" && "on")} />
							<span>Duplicate <b style={{ fontWeight: 500 }}>{source?.name}</b></span>
						</button>
						<button type="button" className="row rwps-plain" style={{ cursor: "pointer" }} onClick={() => setMode("empty")}>
							<span className={cx("radio", mode === "empty" && "on")} />
							Empty Environment
						</button>
					</div>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setNewOpen(null)}>
						Cancel
					</button>
					<button type="button" className="btn primary" disabled={create.isPending || duplicate.isPending} onClick={submitNew}>
						Create Environment
					</button>
				</div>
			</Dialog>
			<Dialog open={!!rename} onClose={() => setRename(null)}>
				<DialogHead title="Rename Environment" onClose={() => setRename(null)} />
				<div className="dialog-body">
					<span className="field-label">Name</span>
					<input className="input sm" autoFocus value={renameTo} onChange={(e) => setRenameTo(e.target.value)} />
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setRename(null)}>
						Cancel
					</button>
					<button
						type="button"
						className="btn primary"
						disabled={!renameTo.trim() || update.isPending}
						onClick={async () => {
							if (!rename) return;
							try {
								await update.mutateAsync({ environmentId: rename.environmentId, name: renameTo.trim() });
								toast.success("Environment renamed");
								setRename(null);
								await refresh();
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						Rename
					</button>
				</div>
			</Dialog>
			<ConfirmDialog
				open={!!del}
				onClose={() => setDel(null)}
				title="Delete Environment"
				word={del?.name ?? ""}
				action="Delete"
				text={
					<>
						This will permanently delete <b style={{ color: "var(--fg)" }}>{del?.name}</b> and every service in it. This can&apos;t be undone.
					</>
				}
				onConfirm={async () => {
					if (!del) return;
					try {
						await remove.mutateAsync({ environmentId: del.environmentId });
						toast.success(`Deleted ${del.name}`);
						setDel(null);
						await refresh();
					} catch (e) {
						toast.error(errMsg(e));
					}
				}}
			/>
		</>
	);
}

type Var = { key: string; value: string };
const parseEnv = (text: string): Var[] =>
	text.split("\n").flatMap((line) => {
		const t = line.trim();
		if (!t || t.startsWith("#")) return [];
		const i = t.indexOf("=");
		return i > 0 ? [{ key: t.slice(0, i).trim(), value: t.slice(i + 1) }] : [];
	});
function setVar(text: string, key: string, value: string | null, renameFrom?: string) {
	const lines = text.split("\n");
	const find = (k: string) => lines.findIndex((l) => l.trim().startsWith(`${k}=`));
	const at = find(renameFrom ?? key);
	if (value === null) {
		if (at >= 0) lines.splice(at, 1);
	} else if (at >= 0) lines[at] = `${key}=${value}`;
	else lines.push(`${key}=${value}`);
	return lines.filter((l, i) => l.trim() || i < lines.length - 1).join("\n").replace(/^\n+/, "");
}

function SharedVariables() {
	const { projectId } = useProject();
	const utils = api.useUtils();
	const { envs } = useEnvs();
	const project = api.project.one.useQuery({ projectId });
	const updProject = api.project.update.useMutation();
	const updEnv = api.environment.update.useMutation();
	const boxes = [
		{ id: "project", name: "All environments", hint: "project", env: (project.data as { env?: string } | undefined)?.env ?? "" },
		...envs.map((e) => ({ id: e.environmentId, name: e.name, hint: "environment", env: e.env ?? "" })),
	];
	const save = async (id: string, env: string) => {
		try {
			if (id === "project") await updProject.mutateAsync({ projectId, env });
			else await updEnv.mutateAsync({ environmentId: id, env });
			toast.success("Shared variables updated", { description: "Redeploy services that reference them to apply." });
			await Promise.all([utils.project.one.invalidate({ projectId }), utils.environment.byProjectId.invalidate({ projectId })]);
			return true;
		} catch (e) {
			toast.error(errMsg(e));
			return false;
		}
	};
	return (
		<section className="rwps-sec">
			<h2 style={{ marginBottom: 8 }}>Shared Variables</h2>
			<p className="rwps-desc" style={{ fontSize: 16, lineHeight: "24px", marginBottom: 20 }}>
				Variables that can be referenced by multiple services within an environment.
			</p>
			<div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
				{boxes.map((b) => (
					<VarBox key={b.id} name={b.name} refPrefix={b.hint} env={b.env} onSave={(env) => save(b.id, env)} />
				))}
			</div>
		</section>
	);
}

function VarBox({ name, refPrefix, env, onSave }: { name: string; refPrefix: string; env: string; onSave: (env: string) => Promise<boolean> }) {
	const vars = useMemo(() => parseEnv(env), [env]);
	const copy = useCopy();
	const [open, setOpen] = useState(false);
	const [shown, setShown] = useState<Record<string, boolean>>({});
	const [raw, setRaw] = useState<string | null>(null);
	const [edit, setEdit] = useState<{ from?: string; key: string; value: string } | null>(null);
	const submitEdit = async () => {
		if (!edit) return;
		const key = edit.key.trim();
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return toast.error("Invalid variable name");
		if (await onSave(setVar(env, key, edit.value, edit.from))) setEdit(null);
	};
	return (
		<div className={cx("rwps-sv-box", open && "open")}>
			<div className="rwps-sv-row" role="button" tabIndex={0} onClick={() => setOpen((v) => !v)} onKeyDown={(e) => e.key === "Enter" && setOpen((v) => !v)}>
				<ChevronRight className="lucide chev" />
				<span className="nm">{name}</span>
				<span className="cnt">
					{vars.length} variable{vars.length === 1 ? "" : "s"}
				</span>
				<button
					type="button"
					className="icon-btn"
					aria-label="Raw Shared Variable Editor"
					title="Raw Shared Variable Editor"
					onClick={(e) => {
						e.stopPropagation();
						setRaw(env);
					}}
				>
					<Braces className="lucide" />
				</button>
			</div>
			<AnimatePresence initial={false}>
				{open && (
					<motion.div
						style={{ overflow: "hidden" }}
						initial={{ height: 0 }}
						animate={{ height: "auto", transition: { duration: 0.2, ease: EASE.out } }}
						exit={{ height: 0, transition: { duration: 0.15, ease: EASE.in } }}
					>
						<div className="rwps-sv-body">
							{vars.length === 0 ? (
								<div style={{ textAlign: "center" }}>
									<p style={{ margin: "0 0 12px" }}>
										No shared variables in <b style={{ color: "var(--fg)", fontWeight: 500 }}>{name}</b> yet
									</p>
									<button type="button" className="btn" onClick={() => setEdit({ key: "", value: "" })}>
										<Plus className="lucide" />
										New Variable
									</button>
								</div>
							) : (
								<>
									{vars.map((v) => (
										<div key={v.key} className="rwps-sv-var">
											<span className="mono k" title={`\${{${refPrefix}.${v.key}}}`}>
												{v.key}
											</span>
											<span className="mono v">{shown[v.key] ? v.value : "*******"}</span>
											<button type="button" className="icon-btn sm" aria-label={shown[v.key] ? "Hide value" : "Show value"} onClick={() => setShown((s) => ({ ...s, [v.key]: !s[v.key] }))}>
												{shown[v.key] ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
											</button>
											<Menu label="Variable actions" triggerClassName="icon-btn sm" trigger={<EllipsisVertical className="lucide" />} align="right" width={220}>
												<button
													type="button"
													className="mi"
													onClick={async () => {
														await copy(`\${{${refPrefix}.${v.key}}}`);
														toast("Reference copied");
													}}
												>
													<Copy className="lucide" />
													Copy reference
												</button>
												<button type="button" className="mi" onClick={() => setEdit({ from: v.key, key: v.key, value: v.value })}>
													<Pencil className="lucide" />
													Edit
												</button>
												<button type="button" className="mi danger" onClick={() => onSave(setVar(env, v.key, null))}>
													<Trash2 className="lucide" />
													Delete
												</button>
											</Menu>
										</div>
									))}
									<div style={{ paddingTop: 12 }}>
										<button type="button" className="btn sm" onClick={() => setEdit({ key: "", value: "" })}>
											<Plus className="lucide" />
											New Variable
										</button>
										<span className="muted" style={{ fontSize: 12, marginLeft: 12 }}>
											Reference with <code>{`\${{${refPrefix}.NAME}}`}</code>
										</span>
									</div>
								</>
							)}
						</div>
					</motion.div>
				)}
			</AnimatePresence>
			<Dialog open={raw !== null} onClose={() => setRaw(null)} size="wide">
				<DialogHead title={`Raw Shared Variable Editor · ${name}`} onClose={() => setRaw(null)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: "0 0 12px" }}>
						Add, edit, or delete your shared variables in ENV format.
					</p>
					<textarea className="input mono rwps-raw" rows={12} placeholder="KEY=value" spellCheck={false} value={raw ?? ""} onChange={(e) => setRaw(e.target.value)} />
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setRaw(null)}>
						Cancel
					</button>
					<button
						type="button"
						className="btn primary"
						disabled={raw === env}
						onClick={async () => {
							if (raw !== null && (await onSave(raw))) setRaw(null);
						}}
					>
						Update Variables
					</button>
				</div>
			</Dialog>
			<Dialog open={!!edit} onClose={() => setEdit(null)}>
				<DialogHead title={edit?.from ? "Edit Shared Variable" : "New Shared Variable"} onClose={() => setEdit(null)} />
				<div className="dialog-body">
					<div className="row">
						<input className="input sm mono" placeholder="VARIABLE_NAME" autoFocus value={edit?.key ?? ""} onChange={(e) => setEdit((x) => (x ? { ...x, key: e.target.value } : x))} />
						<input className="input sm mono" placeholder="value" value={edit?.value ?? ""} onChange={(e) => setEdit((x) => (x ? { ...x, value: e.target.value } : x))} onKeyDown={(e) => e.key === "Enter" && submitEdit()} />
					</div>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setEdit(null)}>
						Cancel
					</button>
					<button type="button" className="btn primary" onClick={submitEdit}>
						{edit?.from ? "Save" : "Add"}
					</button>
				</div>
			</Dialog>
		</div>
	);
}

function WebhookSettings() {
	const { services } = useProject();
	return (
		<section className="rwps-sec">
			<h2 style={{ margin: "4px 0 10px" }}>Deploy Webhooks</h2>
			<p className="rwps-desc">
				Incoming URLs that trigger a deployment of a service (for CI or git providers). Keep them secret. Outgoing webhooks for deploy, backup and alert events
				are set for the whole workspace in <Link className="rwps-link" href="/account/notifications">Account → Notifications</Link>.
			</p>
			<div className="rwps-dw-list">
				{services.filter((s) => s.type === "application" || s.type === "compose").map((s) => (
					<DeployHookRow key={`${s.type}:${s.id}`} s={s} />
				))}
				{!services.some((s) => s.type === "application" || s.type === "compose") && <div className="rwps-dw-row muted">No applications or compose services in this environment</div>}
			</div>
		</section>
	);
}

function DeployHookRow({ s }: { s: CanvasService }) {
	const detail = useServiceDetail(s.type, s.id);
	const copy = useCopy();
	const appTok = api.application.refreshToken.useMutation();
	const compTok = api.compose.refreshToken.useMutation();
	const [show, setShow] = useState(false);
	const [origin, setOrigin] = useState("");
	useEffect(() => setOrigin(window.location.origin), []);
	const token = detail.data?.refreshToken as string | null | undefined;
	const url = token ? `${origin}/api/deploy${s.type === "compose" ? "/compose" : ""}/${token}` : "";
	return (
		<div className="rwps-dw-row">
			<ServiceIcon s={s} size={20} />
			<span className="nm">{s.name}</span>
			<span className="mono url">{!token ? (detail.isLoading ? "…" : "No deploy permission") : show ? url : `${origin}/api/deploy${s.type === "compose" ? "/compose" : ""}/••••••••••`}</span>
			{token && (
				<>
					<button type="button" className="icon-btn sm" aria-label={show ? "Hide URL" : "Show URL"} onClick={() => setShow((v) => !v)}>
						{show ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
					</button>
					<button
						type="button"
						className="icon-btn sm"
						aria-label="Copy URL"
						onClick={async () => {
							await copy(url);
							toast("Copied to clipboard");
						}}
					>
						<Copy className="lucide" />
					</button>
					<button
						type="button"
						className="icon-btn sm"
						aria-label="Regenerate token"
						title="Regenerate token"
						onClick={async () => {
							try {
								if (s.type === "compose") await compTok.mutateAsync({ composeId: s.id });
								else await appTok.mutateAsync({ applicationId: s.id });
								await detail.refetch();
								toast.success("Webhook token regenerated", { description: "The previous URL no longer works." });
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						<RefreshCw className="lucide" />
					</button>
				</>
			)}
		</div>
	);
}

type MemberRow = RouterMember;
type RouterMember = {
	id: string;
	userId: string;
	role: string;
	accessedProjects: string[];
	accessedEnvironments: string[];
	user: { firstName?: string | null; lastName?: string | null; email: string; image?: string | null };
};
const nameOf = (m: MemberRow) => `${m.user.firstName ?? ""} ${m.user.lastName ?? ""}`.trim() || m.user.email;

function MemberSettings() {
	const { projectId } = useProject();
	const me = useMe();
	const utils = api.useUtils();
	const { envs } = useEnvs();
	const all = api.user.all.useQuery(undefined, { retry: false });
	const assign = api.user.assignPermissions.useMutation();
	const invite = api.organization.inviteMember.useMutation();
	const [expanded, setExpanded] = useState(false);
	const [q, setQ] = useState("");
	const [inviteOpen, setInviteOpen] = useState(false);
	const [email, setEmail] = useState("");
	const [role, setRole] = useState<"member" | "admin">("member");
	const members = (all.data ?? []) as unknown as MemberRow[];
	const admins = members.filter((m) => m.role === "owner" || m.role === "admin");
	const withAccess = members.filter((m) => m.role === "member" && m.accessedProjects?.includes(projectId));
	const without = members.filter((m) => m.role === "member" && !m.accessedProjects?.includes(projectId));
	const envIds = envs.map((e) => e.environmentId);
	const serviceIds = envs.flatMap((e) =>
		ENV_KEYS.flatMap(([key, type]) => ((e[key] as Record<string, unknown>[] | undefined) ?? []).map((r) => String(r[type === "application" ? "applicationId" : `${type}Id`]))),
	);
	const match = (m: MemberRow) => !q || `${nameOf(m)} ${m.user.email}`.toLowerCase().includes(q.toLowerCase());

	const setAccess = async (m: MemberRow, grant: boolean) => {
		try {
			// assignPermissions replaces the whole permission set, so resend the member's current values
			const cur = m as unknown as Record<string, unknown>;
			const flag = (k: string) => Boolean(cur[k]);
			const list = (k: string) => (cur[k] as string[] | null) ?? [];
			await assign.mutateAsync({
				id: m.userId,
				canCreateProjects: flag("canCreateProjects"),
				canCreateServices: flag("canCreateServices"),
				canDeleteProjects: flag("canDeleteProjects"),
				canDeleteServices: flag("canDeleteServices"),
				canDeleteEnvironments: flag("canDeleteEnvironments"),
				canCreateEnvironments: flag("canCreateEnvironments"),
				canAccessToTraefikFiles: flag("canAccessToTraefikFiles"),
				canAccessToDocker: flag("canAccessToDocker"),
				canAccessToAPI: flag("canAccessToAPI"),
				canAccessToSSHKeys: flag("canAccessToSSHKeys"),
				canAccessToGitProviders: flag("canAccessToGitProviders"),
				accessedServices: grant ? list("accessedServices") : list("accessedServices").filter((id) => !serviceIds.includes(id)),
				accessedGitProviders: list("accessedGitProviders"),
				accessedServers: list("accessedServers"),
				accessedProjects: grant ? [...new Set([...(m.accessedProjects ?? []), projectId])] : (m.accessedProjects ?? []).filter((p) => p !== projectId),
				accessedEnvironments: grant
					? [...new Set([...(m.accessedEnvironments ?? []), ...envIds])]
					: (m.accessedEnvironments ?? []).filter((e) => !envIds.includes(e)),
			});
			toast.success(grant ? `${nameOf(m)} can now access this project` : `Removed ${nameOf(m)} from this project`);
			await utils.user.all.invalidate();
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	const person = (m: MemberRow, right: ReactNode, sub = false) => (
		<div key={m.id} className={cx("tr", sub && "sub")}>
			<span className="who">
				<Avatar size={24} image={m.user.image} initial={nameOf(m).slice(0, 1).toUpperCase()} />
				<span style={{ minWidth: 0 }}>
					<span style={{ display: "block" }}>{nameOf(m)}</span>
					<span className="muted" style={{ fontSize: 12 }}>
						{m.user.email}
					</span>
				</span>
			</span>
			{right}
		</div>
	);
	return (
		<section className="rwps-sec">
			<h2>Who has access</h2>
			<div className="rwps-mb-tabs" role="tablist" aria-label="Access">
				<button type="button" className="rwps-mb-tab" role="tab" aria-selected="true">
					People<span className="cnt">{admins.length + withAccess.length}</span>
				</button>
				<Menu label="Search people" triggerClassName="icon-btn bordered" trigger={<Search className="lucide" />} align="right" width={340}>
					<div style={{ padding: 4 }}>
						<div className="search" style={{ marginBottom: 6 }}>
							<Search className="lucide" />
							<input placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
						</div>
					</div>
					<div className="mlabel">People with access</div>
					{[...admins, ...withAccess].filter(match).map((m) => (
						<div key={m.id} className="mi" style={{ height: "auto", padding: "8px 10px" }} data-keep="1">
							<Avatar size={24} image={m.user.image} initial={nameOf(m).slice(0, 1).toUpperCase()} />
							<span className="grow">
								<span style={{ display: "block", color: "var(--fg)" }}>{nameOf(m)}</span>
								<span className="muted" style={{ fontSize: 12 }}>
									{m.user.email}
								</span>
							</span>
							<span className="muted" style={{ fontSize: 12, textTransform: "capitalize" }}>
								{m.role}
							</span>
						</div>
					))}
					{without.filter(match).length > 0 && <div className="mlabel">Workspace members without access</div>}
					{without.filter(match).map((m) => (
						<div key={m.id} className="mi" style={{ height: "auto", padding: "8px 10px" }} data-keep="1">
							<Avatar size={24} image={m.user.image} initial={nameOf(m).slice(0, 1).toUpperCase()} />
							<span className="grow">
								<span style={{ display: "block", color: "var(--fg)" }}>{nameOf(m)}</span>
								<span className="muted" style={{ fontSize: 12 }}>
									{m.user.email}
								</span>
							</span>
							<button type="button" className="btn sm" onClick={() => setAccess(m, true)}>
								Add
							</button>
						</div>
					))}
				</Menu>
				<button type="button" className="btn primary" onClick={() => setInviteOpen(true)}>
					<Plus className="lucide" />
					Invite
				</button>
			</div>
			<p className="rwps-desc" style={{ margin: 0 }}>
				All workspace admins always have access. Everyone else with access is listed below.{" "}
				<Link className="rwps-link" href="/workspace/people">
					Manage in workspace settings
				</Link>
				.
			</p>
			{all.error ? (
				<p className="rwps-desc" style={{ marginTop: 20 }}>
					{all.error.message}
				</p>
			) : (
				<div className="rwps-mb-tbl">
					<div className="th">
						<span>Who</span>
						<span>Access</span>
					</div>
					<div className="tr" role="button" tabIndex={0} title="Show workspace admins" onClick={() => setExpanded((v) => !v)} onKeyDown={(e) => e.key === "Enter" && setExpanded((v) => !v)}>
						<span className="who">
							<span className="gi">
								<Users className="lucide" />
							</span>
							<span>Everyone in {me.orgName}</span>
						</span>
						<span className="acc">Their workspace role</span>
					</div>
					{expanded && admins.map((m) => person(m, <span className="acc" style={{ textTransform: "capitalize" }}>{m.role}</span>, true))}
					{withAccess.map((m) =>
						person(
							m,
							<span className="acc row" style={{ justifyContent: "space-between" }}>
								Member
								<Menu label="Member actions" triggerClassName="icon-btn sm" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
									<button type="button" className="mi danger" onClick={() => setAccess(m, false)}>
										<Trash2 className="lucide" />
										Remove access
									</button>
								</Menu>
							</span>,
						),
					)}
				</div>
			)}
			<Dialog open={inviteOpen} onClose={() => setInviteOpen(false)}>
				<DialogHead title="Invite to workspace" onClose={() => setInviteOpen(false)} />
				<div className="dialog-body">
					<span className="field-label">Email</span>
					<input className="input sm" type="email" placeholder="name@example.com" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} style={{ marginBottom: 16 }} />
					<span className="field-label">Role</span>
					<div style={{ display: "flex", gap: 24 }}>
						{(["member", "admin"] as const).map((r) => (
							<button type="button" key={r} className="row rwps-plain" style={{ cursor: "pointer", textTransform: "capitalize" }} onClick={() => setRole(r)}>
								<span className={cx("radio", role === r && "on")} />
								{r}
							</button>
						))}
					</div>
					<p className="help" style={{ margin: "12px 0 0", fontSize: 13 }}>
						Members get access to this project from this page once they accept the invitation.
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setInviteOpen(false)}>
						Cancel
					</button>
					<button
						type="button"
						className="btn primary"
						disabled={!/^\S+@\S+\.\S+$/.test(email) || invite.isPending}
						onClick={async () => {
							try {
								await invite.mutateAsync({ email: email.trim(), role });
								toast.success(`Invitation sent to ${email.trim()}`);
								setInviteOpen(false);
								setEmail("");
							} catch (e) {
								toast.error(errMsg(e));
							}
						}}
					>
						Send invite
					</button>
				</div>
			</Dialog>
		</section>
	);
}

type AnySvc = { type: ServiceType; id: string; name: string; env: string; canvas?: CanvasService };
const ENV_KEYS: [string, ServiceType][] = [
	["applications", "application"],
	["compose", "compose"],
	["postgres", "postgres"],
	["mysql", "mysql"],
	["mariadb", "mariadb"],
	["mongo", "mongo"],
	["redis", "redis"],
	["libsql", "libsql"],
];

function DangerSettings() {
	const { projectId, projectName, services, refetch } = useProject();
	const router = useRouter();
	const utils = api.useUtils();
	const { envs } = useEnvs();
	const removeProject = api.project.remove.useMutation();
	const [delOpen, setDelOpen] = useState(false);
	const [target, setTarget] = useState<AnySvc | null>(null);
	const all: AnySvc[] = envs.flatMap((e) =>
		ENV_KEYS.flatMap(([key, type]) =>
			((e[key] as Record<string, unknown>[] | undefined) ?? []).map((row) => {
				const id = String(row[type === "application" ? "applicationId" : `${type}Id`]);
				return { type, id, name: String(row.name), env: e.name, canvas: services.find((s) => s.type === type && s.id === id) };
			}),
		),
	);
	return (
		<>
			<section className="rwps-sec">
				<h2 style={{ marginBottom: 24 }}>Manage Services</h2>
				<div className="rwps-dz-banner">
					<TriangleAlert className="lucide" />
					<span>Deleting services from a project will permanently delete all data and deployments for that service.</span>
				</div>
				<div className="rwps-dz-list">
					{all.length === 0 && <div className="rwps-dz-row muted">No services</div>}
					{all.map((s) => (
						<div key={`${s.type}:${s.id}`} className="rwps-dz-row">
							<ServiceIcon s={s.canvas ?? { type: s.type, source: {} as CanvasService["source"] }} size={20} />
							<span className="grow">
								{s.name}
								{envs.length > 1 && <span className="muted" style={{ fontSize: 13, marginLeft: 8 }}>{s.env}</span>}
							</span>
							<button type="button" className="btn rwps-dz-remove" onClick={() => setTarget(s)}>
								Remove
							</button>
						</div>
					))}
				</div>
			</section>
			<section className="rwps-sec">
				<h2 style={{ marginBottom: 24 }}>Delete Project</h2>
				<div className="rwps-dz-banner">
					<TriangleAlert className="lucide" />
					<span>
						Deleting the project will <b>permanently delete</b> all data stored in the project services for all environments. This can&apos;t be undone.
					</span>
				</div>
				<button type="button" className="btn l rwps-dz-delete" onClick={() => setDelOpen(true)}>
					Delete Project
				</button>
			</section>
			{target && (
				<RemoveServiceDialog
					s={target}
					onClose={() => setTarget(null)}
					onDone={async () => {
						setTarget(null);
						refetch();
						await utils.environment.byProjectId.invalidate({ projectId });
					}}
				/>
			)}
			<ConfirmDialog
				open={delOpen}
				onClose={() => setDelOpen(false)}
				title="Delete Project"
				word={projectName}
				action="Delete Project"
				text={
					<>
						This will permanently delete <b style={{ color: "var(--fg)" }}>{projectName}</b> and its {all.length} services in all environments. This can&apos;t be undone.
					</>
				}
				onConfirm={async () => {
					try {
						await removeProject.mutateAsync({ projectId });
						toast.success(`Deleted ${projectName}`);
						await utils.project.all.invalidate();
						router.push("/dashboard");
					} catch (e) {
						toast.error(errMsg(e));
					}
				}}
			/>
		</>
	);
}

function RemoveServiceDialog({ s, onClose, onDone }: { s: AnySvc; onClose: () => void; onDone: () => Promise<void> }) {
	const actions = useServiceActions(s.type);
	return (
		<ConfirmDialog
			open
			onClose={onClose}
			title="Remove Service"
			word={s.name}
			action="Remove"
			text={
				<>
					This will permanently delete all data and deployments for <b style={{ color: "var(--fg)" }}>{s.name}</b>.
				</>
			}
			onConfirm={async () => {
				try {
					await actions.call("remove", s.id, s.type === "compose" ? { deleteVolumes: true } : {});
					toast.success(`Removed ${s.name}`);
					await onDone();
				} catch (e) {
					toast.error(errMsg(e));
				}
			}}
		/>
	);
}
