import {
	ArrowRight,
	Braces,
	Check,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	Copy,
	EllipsisVertical,
	Eye,
	EyeOff,
	Github,
	Globe,
	Link2,
	Plus,
	Search,
	SquareFunction,
	SquarePen,
	Trash2,
	Undo2,
	X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { type CanvasService, cx, EASE, isDatabase, type ServiceType } from "../../lib";
import { Dialog, Menu, useCopy } from "../../ui";
import { ServiceIcon } from "../canvas";
import { useProject } from "../context";
import { useServiceActions, useServiceDetail } from "../service-data";
import { type EnvOp, parseEnv, patchEnv, toMap } from "@/lib/env-patch";
import { useStaged } from "../staged";
import type { TabProps } from ".";

const MASK = "*******";

/* Staged ops outlive this tab (switching tabs unmounts it) but StagedChange carries no payload,
   so the op behind each staged change id is kept here. */
const OPS = new Map<string, EnvOp>();
const opId = (serviceKey: string, key: string) => `env:${serviceKey}:${key}`;

type Utils = ReturnType<typeof api.useUtils>;

/* Re-reads the record right before saving so several staged ops on one service compose instead of
   each overwriting the env with the snapshot it was staged from. */
async function applyOp(utils: Utils, type: ServiceType, id: string, op: EnvOp) {
	await utils.client.rw.envPatch.mutate({ type, id, op });
	const idKey = type === "application" ? "applicationId" : `${type}Id`;
	await (utils[type].one as unknown as { invalidate: (i: Record<string, string>) => Promise<void> }).invalidate({ [idKey]: id });
}

type SysVar = { key: string; desc: string; value?: string };

type SysCtx = {
	appName?: string | null;
	name: string;
	id: string;
	projectId: string;
	projectName: string;
	environmentId?: string;
	environmentName?: string;
	domain?: string;
	volume?: { volumeName: string | null; mountPath: string };
};

/* Databases get their credentials before the user env (utils/databases/*.ts); applications and
   compose get the SKYLINE_* variables at deploy time (packages/server/src/skyline/system-variables.ts). */
function systemVars(type: ServiceType, d: Record<string, any> | undefined, c: SysCtx): { real: boolean; vars: SysVar[] } {
	const v = (key: string, desc: string, value?: string | null) => ({ key, desc, value: value ?? "" });
	if (d && isDatabase(type)) {
		const pw = "Password generated for the database.";
		switch (type) {
			case "postgres":
				return { real: true, vars: [v("POSTGRES_DB", "Name of the default database.", d.databaseName), v("POSTGRES_USER", "Database superuser.", d.databaseUser), v("POSTGRES_PASSWORD", pw, d.databasePassword)] };
			case "mysql":
				return {
					real: true,
					vars:
						d.databaseUser !== "root"
							? [v("MYSQL_USER", "Database user.", d.databaseUser), v("MYSQL_DATABASE", "Name of the default database.", d.databaseName), v("MYSQL_PASSWORD", pw, d.databasePassword), v("MYSQL_ROOT_PASSWORD", "Password of the root user.", d.databaseRootPassword)]
							: [v("MYSQL_DATABASE", "Name of the default database.", d.databaseName), v("MYSQL_ROOT_PASSWORD", "Password of the root user.", d.databaseRootPassword)],
				};
			case "mariadb":
				return { real: true, vars: [v("MARIADB_DATABASE", "Name of the default database.", d.databaseName), v("MARIADB_USER", "Database user.", d.databaseUser), v("MARIADB_PASSWORD", pw, d.databasePassword), v("MARIADB_ROOT_PASSWORD", "Password of the root user.", d.databaseRootPassword)] };
			case "mongo":
				return {
					real: true,
					vars: [v("MONGO_INITDB_ROOT_USERNAME", "Root user.", d.databaseUser), v("MONGO_INITDB_ROOT_PASSWORD", pw, d.databasePassword), ...(d.replicaSets ? [v("MONGO_INITDB_DATABASE", "Initial database.", "admin")] : [])],
				};
			case "redis":
				return { real: true, vars: [v("REDIS_PASSWORD", pw, d.databasePassword)] };
			case "libsql": {
				const auth = typeof window !== "undefined" ? `basic:${window.btoa(`${d.databaseUser}:${d.databasePassword}`)}` : "";
				return {
					real: true,
					vars: [v("SQLD_NODE", "Node role of the sqld server.", d.sqldNode), v("SQLD_HTTP_AUTH", "HTTP basic auth of the server.", auth), ...(d.sqldNode === "replica" ? [v("SQLD_PRIMARY_URL", "URL of the primary node.", d.sqldPrimaryUrl)] : [])],
				};
			}
		}
	}
	const vars: SysVar[] = [v("SKYLINE_PRIVATE_DOMAIN", "The private DNS name of the service.", c.appName)];
	if (c.domain) vars.push(v("SKYLINE_PUBLIC_DOMAIN", "The public domain of the service.", c.domain));
	vars.push(
		v("SKYLINE_PROJECT_NAME", "The project name the service belongs to.", c.projectName),
		v("SKYLINE_ENVIRONMENT_NAME", "The environment name of the service instance.", c.environmentName),
		v("SKYLINE_SERVICE_NAME", "The service name.", c.name),
		v("SKYLINE_PROJECT_ID", "The project ID the service belongs to.", c.projectId),
		v("SKYLINE_ENVIRONMENT_ID", "The environment ID of the service instance.", c.environmentId),
		v("SKYLINE_SERVICE_ID", "The service ID.", c.id),
	);
	if (c.volume?.volumeName) vars.push(v("SKYLINE_VOLUME_NAME", "The name of the attached volume.", c.volume.volumeName), v("SKYLINE_VOLUME_MOUNT_PATH", "The mount path of the attached volume.", c.volume.mountPath));
	return { real: true, vars };
}

type Row = { key: string; value: string; state: "" | "new" | "edited" | "del"; changeId?: string };
type VarLink = { kind: "service"; service: CanvasService } | { kind: "shared"; ref: string };

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* Same service lookup as the deploy (packages/server/src/skyline/service-references.ts). */
export function referencedService(services: CanvasService[], ref: string) {
	const exact = services.filter((o) => o.name === ref);
	if (exact.length === 1) return exact[0];
	const folded = services.filter((o) => o.name.toLowerCase() === ref.toLowerCase());
	if (folded.length === 1) return folded[0];
	return services.find((o) => o.appName === ref);
}

/* Same rule as the canvas "Variable References" layer (rw-metrics canvasLinks): a value that references
   another service, or names its private hostname, points to that service. */
function linksOf(value: string, self: CanvasService, services: CanvasService[]): VarLink[] {
	const out: VarLink[] = [];
	for (const m of value.matchAll(/\$\{\{((?:project|environment)\.[\w.-]+)\}\}/g)) out.push({ kind: "shared", ref: m[1]! });
	const others = services.filter((o) => o.id !== self.id);
	const add = (o: CanvasService | undefined) => o && !out.some((l) => l.kind === "service" && l.service.id === o.id) && out.push({ kind: "service", service: o });
	for (const m of value.matchAll(/\$\{\{\s*([^{}]+?)\.[A-Za-z_]\w*\s*\}\}/g)) {
		const name = m[1]!.trim();
		if (!/^(project|environment|vault)(\.|$)/.test(name)) add(referencedService(others, name));
	}
	for (const o of others) {
		if (o.appName && new RegExp(`(^|[^\\w-])${esc(o.appName)}([^\\w-]|$)`).test(value)) add(o);
	}
	return out;
}
type RefGroup = { label: ReactNode; items: { ref: string; text: string }[]; empty?: ReactNode };

const SharedIcon = () => (
	<svg className="lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
		<path d="m10 15 5 5 5-5" />
		<path d="M4 4h7a4 4 0 0 1 4 4v12" />
	</svg>
);

export function VariablesTab({ service: s }: TabProps) {
	const proj = useProject();
	const { go, href } = proj;
	const detail = useServiceDetail(s.type, s.id);
	const actions = useServiceActions(s.type);
	const utils = api.useUtils();
	const { stage, discard, pendingFor } = useStaged();
	const copy = useCopy();
	const d = detail.data;
	const serviceKey = `${s.type}:${s.id}`;
	const isDb = isDatabase(s.type);

	const [filterOn, setFilterOn] = useState(false);
	const [filter, setFilter] = useState("");
	const [adding, setAdding] = useState<{ name: string; value: string } | null>(null);
	const [editing, setEditing] = useState<string | null>(null);
	const [sharedOpen, setSharedOpen] = useState(false);
	const [banner, setBanner] = useState(true);
	const [sysOpen, setSysOpen] = useState(false);
	const [rawOpen, setRawOpen] = useState(false);
	const [revealed, setRevealed] = useState<Set<string>>(new Set());
	const [sysRevealed, setSysRevealed] = useState<Set<string>>(new Set());

	const serverText = (d?.env as string | null | undefined) ?? "";
	const serverMap = useMemo(() => toMap(parseEnv(serverText)), [serverText]);
	const pending = pendingFor(serviceKey)
		.filter((c) => c.id.startsWith("env:"))
		.map((c) => ({ id: c.id, op: OPS.get(c.id) ?? (c.value as EnvOp | undefined) }))
		.filter((p): p is { id: string; op: EnvOp } => !!p.op);

	const desiredText = pending.reduce((t, p) => patchEnv(t, p.op), serverText);
	const desiredMap = useMemo(() => toMap(parseEnv(desiredText)), [desiredText]);

	const rows: Row[] = useMemo(() => {
		const byKey = new Map(pending.map((p) => [p.op.key, p]));
		const keys = [...new Set([...serverMap.keys(), ...byKey.keys()])].sort((a, b) => a.localeCompare(b));
		return keys.map((key) => {
			const p = byKey.get(key);
			if (!p) return { key, value: serverMap.get(key) ?? "", state: "" as const };
			if (p.op.del) return { key, value: serverMap.get(key) ?? "", state: "del" as const, changeId: p.id };
			return { key, value: p.op.value ?? "", state: serverMap.has(key) ? ("edited" as const) : ("new" as const), changeId: p.id };
		});
	}, [serverMap, pending]);
	const live = rows.filter((r) => r.state !== "del");
	const f = filter.trim().toLowerCase();
	const shown = rows.filter((r) => !f || r.key.toLowerCase().includes(f));

	const sys = systemVars(s.type, d, {
		appName: s.appName,
		name: s.name,
		id: s.id,
		projectId: proj.projectId,
		projectName: proj.projectName,
		environmentId: proj.environmentId,
		environmentName: proj.canvas?.environment.name,
		domain: s.domains[0]?.host,
		volume: s.volumes[0],
	});

	const setOp = (key: string, op: { value?: string; del?: boolean }) => {
		const id = opId(serviceKey, key);
		const has = serverMap.has(key);
		if ((op.del && !has) || (!op.del && has && serverMap.get(key) === op.value)) {
			OPS.delete(id);
			discard(id);
			return;
		}
		const full: EnvOp = { key, ...op };
		OPS.set(id, full);
		stage({
			id,
			serviceKey,
			serviceName: s.name,
			label: key,
			from: has ? MASK : undefined,
			to: op.del ? undefined : MASK,
			value: full,
			apply: () => applyOp(utils, s.type, s.id, full),
			redeploy: () => actions.call("redeploy", s.id),
		});
	};

	const submitNew = (name: string, value: string) => {
		setOp(name, { value });
		setAdding(null);
	};
	const submitEdit = (old: string, name: string, value: string) => {
		if (name !== old) setOp(old, { del: true });
		setOp(name, { value });
		setEditing(null);
	};
	const remove = (r: Row) => {
		if (r.state === "new" && r.changeId) {
			OPS.delete(r.changeId);
			discard(r.changeId);
		} else setOp(r.key, { del: true });
	};
	const undo = (r: Row) => {
		if (!r.changeId) return;
		OPS.delete(r.changeId);
		discard(r.changeId);
	};
	const toggle = (set: Set<string>, k: string) => {
		const n = new Set(set);
		if (n.has(k)) n.delete(k);
		else n.add(k);
		return n;
	};

	const saveRaw = (next: Map<string, string>) => {
		let changed = 0;
		for (const k of desiredMap.keys()) {
			if (!next.has(k)) {
				setOp(k, { del: true });
				changed++;
			}
		}
		for (const [k, v] of next) {
			if (desiredMap.get(k) !== v) {
				setOp(k, { value: v });
				changed++;
			}
		}
		toast(changed ? `${changed} variable change${changed > 1 ? "s" : ""} staged` : "No changes");
	};

	const refVars = api.rw.referenceVariables.useQuery({ environmentId: proj.environmentId ?? "" }, { enabled: !!proj.environmentId, staleTime: 30_000 });
	const otherServices = (refVars.data ?? []).filter((o) => !(o.type === s.type && o.id === s.id) && o.keys.length);
	const projEnv = toMap(parseEnv((d?.environment?.project?.env as string | null | undefined) ?? ""));
	const envEnv = toMap(parseEnv((d?.environment?.env as string | null | undefined) ?? ""));
	const refGroups = (exclude?: string): RefGroup[] => [
		{
			label: "Shared Variables",
			items: [...projEnv.keys()].map((k) => ({ ref: `\${{project.${k}}}`, text: `project.${k}` })),
			empty: "No shared variables yet",
		},
		...(envEnv.size ? [{ label: d?.environment?.name ? `Environment · ${d.environment.name}` : "Environment", items: [...envEnv.keys()].map((k) => ({ ref: `\${{environment.${k}}}`, text: `environment.${k}` })) }] : []),
		...(live.some((r) => r.key !== exclude) ? [{ label: "This service", items: live.filter((r) => r.key !== exclude).map((r) => ({ ref: `\${{${r.key}}}`, text: r.key })) }] : []),
		...otherServices.map((o) => ({ label: o.name, items: o.keys.map((k) => ({ ref: `\${{${o.name}.${k}}}`, text: `${o.name}.${k}` })) })),
		...(sys.real ? [{ label: "Skyline", items: sys.vars.map((x) => ({ ref: `\${{${x.key}}}`, text: x.key })) }] : []),
	];

	const openSettings = () => go("/settings/variables");
	const n = live.length;

	return (
		<div className="rwv">
			<div className={cx("rwv-head", sharedOpen && "sh-open")}>
				{adding ? (
					<VarForm
						initName={adding.name}
						initValue={adding.value}
						refs={refGroups()}
						onSubmit={submitNew}
						onCancel={() => setAdding(null)}
					/>
				) : (
					<div className="rwv-bar">
						<span className="rwv-title">{n ? `${n} Service Variable${n === 1 ? "" : "s"}` : "Service Variables"}</span>
						{filterOn ? (
							<label className="rwv-filter" aria-label="Filter variables">
								<Search className="lucide" />
								<input
									autoFocus
									placeholder="Search..."
									value={filter}
									onChange={(e) => setFilter(e.target.value)}
									onBlur={() => !filter && setFilterOn(false)}
									onKeyDown={(e) => {
										if (e.key === "Escape") {
											setFilter("");
											setFilterOn(false);
										}
									}}
								/>
							</label>
						) : (
							n > 0 && (
								<button type="button" className="rwv-fbtn" aria-label="Filter variables" onClick={() => setFilterOn(true)}>
									<Search className="lucide" />
								</button>
							)
						)}
						<div className="rwv-acts-top">
							<button type="button" className={cx("rwv-act", sharedOpen && "on")} onClick={() => setSharedOpen((v) => !v)}>
								{sharedOpen ? <ChevronUp className="lucide" /> : <SharedIcon />}
								<span>{sharedOpen ? "Close Shared Variables" : "Shared Variable"}</span>
							</button>
							<button type="button" className="rwv-act" onClick={() => setRawOpen(true)}>
								<Braces className="lucide" />
								Raw Editor
							</button>
							<button type="button" className="rwv-new" onClick={() => setAdding({ name: "", value: "" })}>
								<Plus className="lucide" />
								New Variable
							</button>
						</div>
					</div>
				)}
				<AnimatePresence initial={false}>
					{sharedOpen && (
						<motion.div
							initial={{ height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1, transition: { duration: 0.22, ease: EASE.out } }}
							exit={{ height: 0, opacity: 0, transition: { duration: 0.16, ease: EASE.in } }}
							style={{ overflow: "hidden" }}
						>
							<div className="rwv-shared">
								<button type="button" className="rwv-x" aria-label="Close" onClick={() => setSharedOpen(false)}>
									<X className="lucide" />
								</button>
								<div className="rwv-illu" role="img" aria-label="graph of shared variable pointed to multiple services">
									<svg className="lines" width="278" height="210" viewBox="0 0 278 210" fill="none" stroke="#2967cc" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
										<path d="M143 59 V138" />
										<path d="M139 134 l4 5 4-5" />
										<path d="M143 66 C143 80 118 82 104 90 C93 96 90 100 90 112" />
										<path d="M86 108 l4 5 4-5" />
										<path d="M143 66 C143 80 168 82 182 90 C193 96 196 98 196 104" />
										<path d="M192 100 l4 5 4-5" />
									</svg>
									<span className="rwv-pill" style={{ left: 89, top: 32 }}><Globe className="lucide" />stripe_key</span>
									<span className="rwv-svc" style={{ left: 48, top: 118 }}><Github className="lucide" />analytics</span>
									<span className="rwv-svc" style={{ left: 158, top: 110 }}><Github className="lucide" />backend</span>
									<span className="rwv-svc" style={{ left: 103, top: 142 }}><Github className="lucide" />frontend</span>
								</div>
								<div className="rwv-shared-txt">
									<p className="t">Keep variables in sync across services</p>
									<p className="d">
										Create a shared variable in{" "}
										<a href={href("/settings/variables")} onClick={(e) => { e.preventDefault(); openSettings(); }}>Project Settings</a>{" "}
										and reference it from any service with <code>{"${{project.NAME}}"}</code>.
									</p>
									<div className="row" style={{ gap: 12, marginTop: 15 }}>
										<a className="btn primary" href={href("/settings/variables")} onClick={(e) => { e.preventDefault(); openSettings(); }}>Configure Shared Variables</a>
									</div>
								</div>
							</div>
						</motion.div>
					)}
				</AnimatePresence>
			</div>

			{banner && (
				<div className="rwv-banner">
					<Link2 className="lucide" />
					{isDb ? (
						<p>
							Trying to connect this database to a service? Add a{" "}
							<button type="button" className="lnk" onClick={() => setAdding({ name: "", value: "" })}>Variable Reference</button>
						</p>
					) : (
						<p>
							Trying to connect a database?{" "}
							<button type="button" className="lnk" onClick={() => setAdding({ name: "", value: "" })}>Add Variable</button>
						</p>
					)}
					<button type="button" className="rwv-x" aria-label="Dismiss" onClick={() => setBanner(false)}>
						<X className="lucide" />
					</button>
				</div>
			)}

			{!d && detail.isLoading ? (
				<div className="rwv-list">
					{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 36 }} />)}
				</div>
			) : !rows.length ? (
				<div className="rwv-empty">
					<b>No Environment Variables</b>
					<p>
						Import all your variables using the{" "}
						<button type="button" onClick={() => setRawOpen(true)}>Raw Editor</button>
					</p>
				</div>
			) : (
				<div className="rwv-list">
					{shown.map((r) =>
						editing === r.key ? (
							<VarForm
								key={r.key}
								edit
								initName={r.key}
								initValue={r.value}
								refs={refGroups(r.key)}
								onSubmit={(name, value) => submitEdit(r.key, name, value)}
								onCancel={() => setEditing(null)}
							/>
						) : (
							<VarRow
								key={r.key}
								r={r}
								links={linksOf(r.value, s, proj.services)}
								onLink={(l) => (l.kind === "service" ? go(`/service/${l.service.type}/${l.service.id}/variables`) : openSettings())}
								rev={revealed.has(r.key)}
								onEye={() => setRevealed((x) => toggle(x, r.key))}
								onCopy={async () => {
									await copy(r.value);
									toast.success(`Copied ${r.key}`);
								}}
								onEdit={() => setEditing(r.key)}
								onDelete={() => remove(r)}
								onUndo={() => undo(r)}
							/>
						),
					)}
					{!shown.length && <div className="rwv-nomatch">No variables match "{filter}"</div>}
				</div>
			)}

			<div className="rwv-sys">
				<button type="button" className="rwv-sys-btn" aria-expanded={sysOpen} onClick={() => setSysOpen((v) => !v)}>
					{sysOpen ? <ChevronDown className="lucide" /> : <ChevronRight className="lucide" />}
					{sys.vars.length} variable{sys.vars.length === 1 ? "" : "s"} added by Skyline
				</button>
				{sysOpen && (
					<div className="rwv-sys-body" role="region" aria-label={`${sys.vars.length} variables added by Skyline`}>
						<p>
							{isDatabase(s.type)
								? "Skyline provides these variables to the database container before your own variables."
								: s.type === "compose"
									? "Skyline writes these variables into the compose .env file at deploy time, so docker-compose.yml can use them as ${SKYLINE_…}. A variable of yours with the same name wins."
									: "Skyline adds these variables to the service at deploy time; a variable of yours with the same name wins. Redeploy to pick up changes."}
						</p>
						<div className="rwv-list" style={{ marginTop: 0 }}>
							{sys.vars.map((x) => {
								const rev = sys.real && sysRevealed.has(x.key);
								return (
									<div key={x.key} className={cx("rwv-row", rev && "rev")}>
										<span className="rwv-ico"><Braces className="lucide" /></span>
										<span className="rwv-k">
											{x.key}
											<small title={x.desc}>{x.desc}</small>
										</span>
										<span className="rwv-v">{rev ? <span className="val">{x.value || <i className="hid">empty</i>}</span> : MASK}</span>
										{sys.real ? (
											<span className="rwv-tools">
												<button type="button" className="rwv-ib" aria-label={rev ? "Hide value" : "Show value"} onClick={() => setSysRevealed((v) => toggle(v, x.key))}>
													{rev ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
												</button>
												<button type="button" className="rwv-ib" aria-label="Copy value" onClick={async () => { await copy(x.value ?? ""); toast.success(`Copied ${x.key}`); }}>
													<Copy className="lucide" />
												</button>
											</span>
										) : (
											<span className="rwv-tools" />
										)}
										<button
											type="button"
											className="btn sm rwv-ref-btn"
											disabled={!sys.real}
											title={sys.real ? `Reference \${{${x.key}}} in a new variable` : "Skyline does not inject this variable yet"}
											onClick={() => {
												setAdding({ name: "", value: `\${{${x.key}}}` });
												document.getElementById("svc-panel-body")?.scrollTo({ top: 0, behavior: "smooth" });
											}}
										>
											Reference
										</button>
									</div>
								);
							})}
						</div>
					</div>
				)}
			</div>

			<RawEditor open={rawOpen} onClose={() => setRawOpen(false)} envText={desiredText} map={desiredMap} onSave={saveRaw} />

		</div>
	);
}

function VarRow({
	r,
	links,
	onLink,
	rev,
	onEye,
	onCopy,
	onEdit,
	onDelete,
	onUndo,
}: {
	r: Row;
	links: VarLink[];
	onLink: (l: VarLink) => void;
	rev: boolean;
	onEye: () => void;
	onCopy: () => void;
	onEdit: () => void;
	onDelete: () => void;
	onUndo: () => void;
}) {
	const isRef = r.value.includes("${{") || links.length > 0;
	const del = r.state === "del";
	return (
		<div className={cx("rwv-row", r.state, rev && !del && "rev", links.length > 0 && "linked")}>
			<span className="rwv-ico" title={isRef ? "Variable reference" : "Service variable"}>
				{isRef ? <SquareFunction className="lucide" /> : <Braces className="lucide" />}
			</span>
			<span className="rwv-k" title={r.key}>{r.key}</span>
			<span className="rwv-v">{rev && !del ? <span className="val" title={r.value}>{r.value || <i className="hid">empty</i>}</span> : MASK}</span>
			{del ? (
				<span className="rwv-tools" />
			) : (
				<span className="rwv-tools">
					<button type="button" className="rwv-ib" aria-label={rev ? "Hide value" : "Show value"} onClick={onEye}>
						{rev ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
					</button>
					<button type="button" className="rwv-ib" aria-label="Copy value" onClick={onCopy}>
						<Copy className="lucide" />
					</button>
				</span>
			)}
			{links.length > 0 && (
				<span className="rwv-links">
					{links.map((l) =>
						l.kind === "service" ? (
							<button
								key={l.service.id}
								type="button"
								className="rwv-link"
								title={`${r.key} points to ${l.service.name} on the private network, so this service connects to ${l.service.name}. Open ${l.service.name}.`}
								onClick={() => onLink(l)}
							>
								<ArrowRight className="lucide" />
								<ServiceIcon s={l.service} size={12} />
								{l.service.name}
							</button>
						) : (
							<button
								key={l.ref}
								type="button"
								className="rwv-link shared"
								title={`${r.key} takes its value from the shared variable ${l.ref} (Project Settings → Shared Variables), resolved at deploy.`}
								onClick={() => onLink(l)}
							>
								<Globe className="lucide" />
								{l.ref}
							</button>
						),
					)}
				</span>
			)}
			{r.state === "new" && <span className="badge new">New</span>}
			{r.state === "edited" && <span className="badge edited">Edited</span>}
			{del && <span className="badge rwv-del">Deleted</span>}
			<Menu label="Variable actions" triggerClassName="rwv-kebab" trigger={<EllipsisVertical className="lucide" />} align="right" width={218} className="rwv-rowmenu">
				{del ? (
					<button type="button" className="mi" onClick={onUndo}><Undo2 className="lucide" />Undo Delete</button>
				) : (
					<>
						<button type="button" className="mi" onClick={onEdit}><SquarePen className="lucide" />Edit</button>
						{r.changeId && r.state === "edited" && <button type="button" className="mi" onClick={onUndo}><Undo2 className="lucide" />Discard Change</button>}
						<button type="button" className="mi danger" onClick={onDelete}><Trash2 className="lucide" />Delete</button>
					</>
				)}
			</Menu>
		</div>
	);
}

function VarForm({
	initName,
	initValue,
	edit = false,
	refs,
	onSubmit,
	onCancel,
}: {
	initName: string;
	initValue: string;
	edit?: boolean;
	refs: RefGroup[];
	onSubmit: (name: string, value: string) => void;
	onCancel: () => void;
}) {
	const [name, setName] = useState(initName);
	const [value, setValue] = useState(initValue);
	const nameRef = useRef<HTMLInputElement>(null);
	const valRef = useRef<HTMLInputElement>(null);
	useEffect(() => {
		(edit ? valRef : nameRef).current?.focus();
	}, [edit]);
	const ok = !!name.trim();
	const submit = () => ok && onSubmit(name.trim(), value);
	const keys = (e: KeyboardEvent) => {
		if (e.key === "Enter") {
			e.preventDefault();
			submit();
		}
		if (e.key === "Escape") {
			e.stopPropagation();
			onCancel();
		}
	};
	const pick = (ref: string) => {
		setValue(ref);
		if (!name.trim()) {
			const k = ref.match(/([\w-]+)\}\}$/)?.[1];
			if (k) setName(k);
		}
		valRef.current?.focus();
	};
	const focusInner = (e: MouseEvent<HTMLDivElement>) => {
		if (e.target === e.currentTarget) {
			e.preventDefault();
			e.currentTarget.querySelector("input")?.focus();
		}
	};
	return (
		<div className="rwv-form">
			<div className="rwv-in" onMouseDown={focusInner}>
				<input
					ref={nameRef}
					className="mono"
					placeholder="VARIABLE_NAME"
					aria-label="Variable Name"
					autoComplete="off"
					spellCheck={false}
					value={name}
					onChange={(e) => setName(e.target.value.replace(/[^\w.-]/g, "_"))}
					onKeyDown={keys}
				/>
				<Menu label="Add Reference" triggerClassName="rwv-chip-btn" align="right" width={340} className="rwv-ref-menu" trigger={<><ChevronDown className="lucide" />Add Reference</>}>
					{refs.map((g, i) => (
						<div key={i}>
							{i > 0 && <div className="msep" />}
							<div className="mlabel">{g.label}</div>
							{g.items.map((it) => (
								<button key={it.ref} type="button" className="mi" title={it.text} onClick={() => pick(it.ref)}>{it.text}</button>
							))}
							{!g.items.length && g.empty && <div className="rwv-ref-empty">{g.empty}</div>}
						</div>
					))}
				</Menu>
			</div>
			<div className="rwv-in" onMouseDown={focusInner}>
				<input
					ref={valRef}
					className="mono"
					placeholder={edit ? "New value or ${{REF}}" : "VALUE or ${{REF}}"}
					aria-label="Variable Value"
					autoComplete="off"
					spellCheck={false}
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={keys}
				/>
				<button
					type="button"
					className="rwv-chip-btn sq"
					aria-label="Insert reference"
					onClick={() => {
						const next = `${value}\${{}}`;
						setValue(next);
						requestAnimationFrame(() => {
							valRef.current?.focus();
							valRef.current?.setSelectionRange(next.length - 2, next.length - 2);
						});
					}}
				>
					<Braces className="lucide" />
				</button>
			</div>
			<button type="button" className={cx("rwv-add", (edit || ok) && "ok")} onClick={submit}>
				<Check className="lucide" />
				{edit ? "Save" : "Add"}
			</button>
			<button type="button" className="rwv-cancel" onClick={onCancel}>Cancel</button>
		</div>
	);
}

function highlight(text: string, tab: "env" | "json") {
	return text.split("\n").map((line, i) => {
		const br = i ? "\n" : "";
		if (tab === "env") {
			if (/^\s*#/.test(line)) return <span key={i}>{br}<span className="p">{line}</span></span>;
			const m = line.match(/^(\s*(?:export\s+)?)([\w.-]+)(\s*=)(.*)$/);
			if (!m) return <span key={i}>{br}{line}</span>;
			return <span key={i}>{br}{m[1]}<span className="k">{m[2]}</span><span className="p">{m[3]}</span><span className="s">{m[4]}</span></span>;
		}
		const m = line.match(/^(\s*)("(?:[^"\\]|\\.)*")(\s*:\s*)(.*)$/);
		if (!m) return <span key={i}>{br}<span className="p">{line}</span></span>;
		return <span key={i}>{br}{m[1]}<span className="k">{m[2]}</span><span className="p">{m[3]}</span><span className="s">{m[4]}</span></span>;
	});
}

function RawEditor({
	open,
	onClose,
	envText,
	map,
	onSave,
}: {
	open: boolean;
	onClose: () => void;
	envText: string;
	map: Map<string, string>;
	onSave: (next: Map<string, string>) => void;
}) {
	const [tab, setTab] = useState<"env" | "json">("env");
	const [text, setText] = useState("");
	const pre = useRef<HTMLPreElement>(null);
	const copy = useCopy();
	const source = (t: "env" | "json") => (t === "env" ? envText : JSON.stringify(Object.fromEntries(map), null, 2));
	const orig = useRef("");
	const fill = (t: "env" | "json") => {
		const v = source(t);
		setTab(t);
		setText(v);
		orig.current = v;
	};
	// biome-ignore lint/correctness/useExhaustiveDependencies: refill only when the dialog opens, not on every 5s refetch
	useEffect(() => {
		if (open) fill("env");
	}, [open]);

	const save = () => {
		if (text === orig.current) {
			onClose();
			toast("No changes");
			return;
		}
		let next: Map<string, string>;
		if (tab === "env") next = toMap(parseEnv(text));
		else {
			try {
				const obj = JSON.parse(text) as unknown;
				if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new Error("not an object");
				next = new Map(Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
			} catch {
				toast.error("Invalid JSON");
				return;
			}
		}
		onSave(next);
		onClose();
	};

	return (
		<Dialog open={open} onClose={onClose} label="Raw Environment Variable Editor">
			<div className="rwv-dialog">
				<h2>Raw Editor</h2>
				<p className="sub">Add, edit, or delete your service variables</p>
				<div className="rwv-code-wrap">
					<div className="rwv-rtabs" role="tablist">
						{(["env", "json"] as const).map((t) => (
							<button key={t} type="button" role="tab" aria-selected={tab === t} className={cx(tab === t && "on")} onClick={() => fill(t)}>
								{t.toUpperCase()}
							</button>
						))}
					</div>
					<div className="rwv-code">
						<pre ref={pre} aria-hidden="true">{highlight(text, tab)}{"\n"}</pre>
						<textarea
							spellCheck={false}
							aria-label="Raw variables"
							value={text}
							onChange={(e) => setText(e.target.value)}
							onScroll={(e) => {
								if (pre.current) pre.current.scrollTop = e.currentTarget.scrollTop;
							}}
							onKeyDown={(e) => {
								if ((e.metaKey || e.ctrlKey) && e.key === "Enter") save();
							}}
						/>
					</div>
				</div>
				<div className="rwv-rfoot">
					<button
						type="button"
						className="rwv-copy"
						onClick={async () => {
							await copy(text);
							toast.success(`Copied ${tab.toUpperCase()}`);
						}}
					>
						<Copy className="lucide" />
						<span>Copy {tab.toUpperCase()}</span>
					</button>
					<span className="grow" />
					<button type="button" className="btn" onClick={onClose}>Cancel</button>
					<button type="button" className="btn primary" onClick={save}>Update Variables</button>
				</div>
			</div>
		</Dialog>
	);
}
