import { CircleMinus, EllipsisVertical } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type RecordedCall, recordMutations } from "@/utils/api";
import { type CanvasService, EASE, type ServiceType } from "../lib";
import { Dialog, DialogHead, Menu } from "../ui";
import { ServiceIcon } from "./canvas";
import { useProject } from "./context";

/* Configuration edits are staged and applied all together with one "Deploy". When a change is
   staged its mutations are recorded (not sent) and saved on the server, so staged changes survive
   reloads; a change staged in this session still applies through its own closure. */
export type StagedChange = {
	id: string;
	serviceKey: string;
	serviceName: string;
	label: string;
	from?: string;
	to?: string;
	/** The draft value, restored by the settings forms after a reload. */
	value?: unknown;
	apply?: () => Promise<unknown>;
	/** apply without its UI side effects (navigation, refetches); defaults to apply. */
	record?: () => Promise<unknown>;
	redeploy?: () => Promise<unknown>;
	/** Run when the change is discarded, e.g. delete a service that was created undeployed. */
	undo?: () => Promise<unknown>;
	ops?: { apply: RecordedCall[]; redeploy: RecordedCall[]; undo?: RecordedCall[] };
	/** false while saving, or when apply could not be recorded (then it lives in this tab only). */
	saved?: boolean;
};

export const deletionId = (serviceKey: string) => `del:${serviceKey}`;
const isDeletion = (c: StagedChange) => c.id === deletionId(c.serviceKey);

type Ctx = {
	changes: StagedChange[];
	stage: (c: StagedChange) => void;
	discard: (id?: string) => void;
	deployAll: (message?: string) => Promise<void>;
	pendingFor: (serviceKey: string) => StagedChange[];
	/** The service's deletion is staged: it stays on the canvas, marked as removed, until Deploy. */
	deleting: (serviceKey: string) => boolean;
};
const StagedContext = createContext<Ctx | null>(null);
export const useStaged = () => {
	const c = useContext(StagedContext);
	if (!c) throw new Error("useStaged outside StagedProvider");
	return c;
};

type Utils = ReturnType<typeof api.useUtils>;
type Mutators = Record<string, Record<string, { mutate: (i: unknown) => Promise<unknown> }>>;
const replay = async (utils: Utils, calls: RecordedCall[]) => {
	for (const c of calls) {
		const [router, proc] = c.path.split(".") as [string, string];
		await (utils.client as unknown as Mutators)[router]![proc]!.mutate(c.input);
	}
};

const deleteService = (utils: Utils, type: ServiceType, id: string, deleteVolumes: boolean) => {
	const c = utils.client as unknown as Mutators;
	if (type === "application") return c.application!.delete!.mutate({ applicationId: id });
	if (type === "compose") return c.compose!.delete!.mutate({ composeId: id, deleteVolumes });
	return c[type]!.remove!.mutate({ [`${type}Id`]: id });
};

// Recordings swap a global flag in the tRPC client, so they must not overlap.
let recordQueue: Promise<unknown> = Promise.resolve();
const recordSerial = <T,>(fn: () => Promise<T>) => {
	const next = recordQueue.then(fn, fn);
	recordQueue = next.catch(() => {});
	return next;
};

export function StagedProvider({ children }: { children: ReactNode }) {
	const { projectId, environmentId, route, go, services } = useProject();
	const utils = api.useUtils();
	const [changes, setChanges] = useState<StagedChange[]>([]);
	const routeRef = useRef(route);
	routeRef.current = route;
	const saved = api.rw.stagedList.useQuery({ projectId, environmentId }, { enabled: !!projectId, staleTime: Number.POSITIVE_INFINITY, retry: false });
	const save = api.rw.stagedSave.useMutation();
	const remove = api.rw.stagedRemove.useMutation();
	const loadedFor = useRef<string | null>(null);
	const current = useRef(changes);
	current.current = changes;

	useEffect(() => {
		if (!saved.data) return;
		const key = `${projectId}:${environmentId ?? ""}`;
		if (loadedFor.current === key) return;
		loadedFor.current = key;
		const prefix = `${projectId}:`;
		setChanges(
			saved.data.map((r) => {
				const d = (r.detail ?? {}) as { serviceName?: string; from?: string; to?: string; value?: unknown };
				return {
					id: r.id.startsWith(prefix) ? r.id.slice(prefix.length) : r.id,
					serviceKey: r.serviceKey ?? "",
					serviceName: d.serviceName ?? "",
					label: r.label,
					from: d.from,
					to: d.to,
					value: d.value,
					ops: r.op as StagedChange["ops"],
					saved: true,
				};
			}),
		);
	}, [saved.data, projectId, environmentId]);

	const stage = useCallback(
		(c: StagedChange) => {
			setChanges((prev) => [...prev.filter((x) => x.id !== c.id), { ...c, saved: false }]);
			void recordSerial(async () => {
				const applyCalls = await recordMutations(c.record ?? c.apply ?? (async () => {}));
				const redeployCalls = c.redeploy ? await recordMutations(c.redeploy) : [];
				const undoCalls = c.undo ? await recordMutations(c.undo) : [];
				return { apply: applyCalls, redeploy: redeployCalls, undo: undoCalls };
			})
				.then(async (ops) => {
					await save.mutateAsync({
						projectId,
						environmentId,
						id: c.id,
						serviceKey: c.serviceKey,
						label: c.label,
						detail: { serviceName: c.serviceName, from: c.from, to: c.to, value: c.value },
						op: ops,
					});
					setChanges((prev) => prev.map((x) => (x.id === c.id ? { ...x, ops, saved: true } : x)));
				})
				.catch(() => {});
		},
		[projectId, environmentId, save],
	);

	const discard = useCallback(
		(id?: string) => {
			const gone = current.current.filter((x) => !id || x.id === id);
			const ids = gone.map((x) => x.id);
			if (ids.length) remove.mutate({ projectId, ids });
			const undos = gone
				.map((x) => x.undo ?? (x.ops?.undo?.length ? () => replay(utils, x.ops!.undo!) : undefined))
				.filter((u): u is () => Promise<unknown> => !!u);
			if (undos.length) {
				const pane = routeRef.current.pane;
				const open = pane.kind === "service" ? `${pane.type}:${pane.id}` : null;
				if (open && gone.some((x) => x.serviceKey === open && (x.undo || x.ops?.undo?.length))) go("");
				void Promise.all(undos.map((u) => u().catch((e) => toast.error(String(e?.message ?? e))))).then(() => utils.rw.canvas.invalidate());
			}
			setChanges((prev) => (id ? prev.filter((x) => x.id !== id) : []));
		},
		[projectId, remove, utils, go],
	);

	const deployAll = useCallback(async () => {
		const list = changes;
		const deleted = new Set(list.filter(isDeletion).map((c) => c.serviceKey));
		const redeploys = new Map<string, () => Promise<unknown>>();
		const done: string[] = [];
		const finish = () => {
			if (!done.length) return;
			remove.mutate({ projectId, ids: done });
			setChanges((prev) => prev.filter((x) => !done.includes(x.id)));
		};
		for (const c of list) {
			// the other edits of a service being deleted are dropped with it, never applied
			if (deleted.has(c.serviceKey) && !isDeletion(c)) continue;
			try {
				if (c.apply) await c.apply();
				else if (c.ops) await replay(utils, c.ops.apply);
				const r = c.redeploy ?? (c.ops?.redeploy.length ? () => replay(utils, c.ops!.redeploy) : undefined);
				if (r) redeploys.set(c.serviceKey, r);
				done.push(c.id);
				if (isDeletion(c)) done.push(...list.filter((x) => x.serviceKey === c.serviceKey && x.id !== c.id).map((x) => x.id));
			} catch (e) {
				finish();
				toast.error(`${c.serviceName}: ${c.label}`, { description: e instanceof Error ? e.message : String(e) });
				return;
			}
		}
		finish();
		if (deleted.size) {
			const pane = routeRef.current.pane;
			if (pane.kind === "service" && deleted.has(`${pane.type}:${pane.id}`)) go("");
			void utils.rw.canvas.invalidate();
		}
		if (list.some((c) => !c.apply)) void utils.invalidate();
		// a settings change must not wake a service the user stopped: it takes it when it starts
		const waiting: string[] = [];
		for (const s of services) {
			const key = `${s.type}:${s.id}`;
			if (s.status !== "stopped" || !redeploys.has(key)) continue;
			const { deferred } = await utils.client.rw.deferRedeploy.mutate({ type: s.type, id: s.id });
			if (!deferred) continue;
			redeploys.delete(key);
			waiting.push(s.name);
		}
		if (waiting.length) {
			void utils.rw.canvas.invalidate();
			toast.info(`${waiting.join(", ")} ${waiting.length > 1 ? "stay" : "stays"} stopped`, { description: "The changes take effect when you start it." });
		}
		if (redeploys.size || !waiting.length) toast.success(redeploys.size ? `Deploying ${redeploys.size} service${redeploys.size > 1 ? "s" : ""}` : "Changes applied");
		// the cards show the redeploy progress; the bar does not wait for it
		for (const [, r] of redeploys) void r().catch((e) => toast.error(String(e?.message ?? e)));
	}, [changes, projectId, remove, utils, go, services]);

	const value = useMemo(
		() => ({
			changes,
			stage,
			discard,
			deployAll,
			pendingFor: (k: string) => changes.filter((c) => c.serviceKey === k),
			deleting: (k: string) => changes.some((c) => c.id === deletionId(k)),
		}),
		[changes, stage, discard, deployAll],
	);
	return <StagedContext.Provider value={value}>{children}</StagedContext.Provider>;
}

type NewServiceType = "application" | "compose" | "postgres" | "mysql" | "mariadb" | "mongo" | "redis" | "libsql";

/** Stages the first deploy of a service that was just created, instead of deploying it right away. */
export function useStageNewService() {
	const { stage } = useStaged();
	const utils = api.useUtils();
	return useCallback(
		(type: NewServiceType, id: string, name: string) => {
			const c = utils.client as unknown as Mutators;
			const idKey = type === "application" ? "applicationId" : `${type}Id`;
			stage({
				id: `new:${type}:${id}`,
				serviceKey: `${type}:${id}`,
				serviceName: name,
				label: "New service",
				to: "first deploy",
				apply: async () => {},
				redeploy: () => c[type]!.deploy!.mutate({ [idKey]: id }),
				undo: () => deleteService(utils, type, id, true),
			});
		},
		[stage, utils],
	);
}

/** Stages a service deletion (Railway's flow): nothing is deleted until the staged changes are deployed. */
export function useStageDelete() {
	const { stage } = useStaged();
	const utils = api.useUtils();
	return useCallback(
		(s: Pick<CanvasService, "type" | "id" | "name">, deleteVolumes = false) => {
			const key = `${s.type}:${s.id}`;
			stage({
				id: deletionId(key),
				serviceKey: key,
				serviceName: s.name,
				label: "Delete service",
				to: "deleted",
				value: { deleteVolumes },
				apply: () => deleteService(utils, s.type, s.id, deleteVolumes),
			});
		},
		[stage, utils],
	);
}

export function StagedBar() {
	const { changes: all, discard, deployAll, deleting } = useStaged();
	const { services } = useProject();
	const [details, setDetails] = useState(false);
	const [busy, setBusy] = useState(false);
	const [msg, setMsg] = useState("");
	const changes = all.filter((c) => isDeletion(c) || !deleting(c.serviceKey));
	const n = changes.length;
	useEffect(() => {
		if (!n) setDetails(false);
	}, [n]);
	const deploy = async () => {
		setBusy(true);
		await deployAll(msg);
		setBusy(false);
		setDetails(false);
	};
	useEffect(() => {
		const k = (e: KeyboardEvent) => {
			if (n && e.shiftKey && e.key === "Enter" && !/INPUT|TEXTAREA/.test((e.target as HTMLElement).tagName)) void deploy();
		};
		window.addEventListener("keydown", k);
		return () => window.removeEventListener("keydown", k);
	});
	const groups = useMemo(() => {
		const m = new Map<string, StagedChange[]>();
		for (const c of changes) m.set(c.serviceKey, [...(m.get(c.serviceKey) ?? []), c]);
		return [...m.values()];
	}, [changes]);
	const stopped = new Set(services.filter((s) => s.status === "stopped").map((s) => `${s.type}:${s.id}`));
	const redeploying = groups.filter((g) => !g.some(isDeletion) && !stopped.has(g[0]!.serviceKey)).length;
	return (
		<>
			<AnimatePresence>
				{n > 0 && (
					<motion.div
						className="staged-bar"
						style={{ animation: "none" }}
						initial={{ opacity: 0, y: -8 }}
						animate={{ opacity: 1, y: 0, transition: { duration: 0.25, ease: EASE.out } }}
						exit={{ opacity: 0, y: -8, transition: { duration: 0.15 } }}
					>
						<p>Apply {n} change{n > 1 ? "s" : ""}</p>
						<button type="button" className="btn" onClick={() => setDetails(true)}>Details</button>
						<button type="button" className="btn primary" disabled={busy} onClick={deploy}>
							{busy ? "Deploying…" : "Deploy"} <span className="kbd-hint">⇧+Enter</span>
						</button>
						<Menu label="Staged changes actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />}>
							<button type="button" className="mi danger" onClick={() => discard()}>Discard Changes</button>
						</Menu>
					</motion.div>
				)}
			</AnimatePresence>
			<Dialog open={details} onClose={() => setDetails(false)} size="wide">
				<DialogHead title={`${n} change${n === 1 ? "" : "s"} to apply`} onClose={() => setDetails(false)} />
				<div className="dialog-body">
					<input className="input sm" placeholder="Commit message (optional)" value={msg} onChange={(e) => setMsg(e.target.value)} style={{ marginBottom: 16 }} />
					{groups.map((g) => {
						const del = g.find(isDeletion);
						if (del) {
							const s = services.find((x) => `${x.type}:${x.id}` === del.serviceKey);
							return (
								<div key={del.serviceKey} className="staged-del">
									<CircleMinus className="lucide" />
									{s && <ServiceIcon s={s} size={20} />}
									<span className="grow"><b>{del.serviceName}</b> will be deleted</span>
									<button type="button" className="btn sm" onClick={() => discard(del.id)}>Keep Service</button>
								</div>
							);
						}
						return (
							<div key={g[0]!.serviceKey} className="list" style={{ marginBottom: 12 }}>
								<div className="list-row" style={{ background: "var(--gray-50)" }}>
									<b style={{ fontWeight: 600 }}>{g[0]!.serviceName}</b>
									<span className="muted">will be updated · {g.length} setting{g.length > 1 ? "s" : ""}</span>
								</div>
								{g.map((c) => (
									<div key={c.id} className="list-row" style={{ fontSize: 13 }}>
										<span style={{ width: 180 }}>{c.label}</span>
										<span className="mono muted grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.from ?? "—"}</span>
										<span className="mono grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.to ?? "—"}</span>
										<button type="button" className="btn sm ghost" onClick={() => discard(c.id)}>Discard</button>
									</div>
								))}
							</div>
						);
					})}
				</div>
				<div className="dialog-foot">
					<span className="muted grow">{redeploying > 0 && `${redeploying} service${redeploying === 1 ? "" : "s"} will redeploy`}</span>
					<button type="button" className="btn primary" disabled={busy || !n} onClick={deploy}>{busy ? "Deploying…" : "Deploy Changes"}</button>
				</div>
			</Dialog>
		</>
	);
}
