import { CirclePause, DatabaseBackup, GitCommitHorizontal, Globe, LoaderCircle, Play, Unplug } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, type CanvasService, canStart, canStop, gitProviderLabel, isDatabase } from "../lib";
import { Dialog, DialogHead } from "../ui";
import { useProject } from "./context";
import { fmtBytes } from "./metric-history";

type Busy = "starting" | "stopping";
type Ctx = {
	/** Opens the confirmation. */
	askStop: (s: CanvasService) => void;
	start: (s: CanvasService) => Promise<void>;
	busyOf: (s: Pick<CanvasService, "type" | "id">) => Busy | undefined;
};
const PowerContext = createContext<Ctx | null>(null);
export const useServicePower = () => {
	const c = useContext(PowerContext);
	if (!c) throw new Error("useServicePower outside ServicePowerProvider");
	return c;
};

const keyOf = (s: Pick<CanvasService, "type" | "id">) => `${s.type}:${s.id}`;
type Mutators = Record<string, Record<string, { mutate: (i: unknown) => Promise<unknown> }>>;

export function ServicePowerProvider({ children }: { children: ReactNode }) {
	const utils = api.useUtils();
	const [busy, setBusy] = useState<Record<string, Busy>>({});
	const [asking, setAsking] = useState<CanvasService | null>(null);
	const [open, setOpen] = useState(false);

	const run = useCallback(
		async (s: CanvasService, action: "start" | "stop") => {
			const key = keyOf(s);
			const idKey = s.type === "application" ? "applicationId" : `${s.type}Id`;
			setBusy((b) => ({ ...b, [key]: action === "start" ? "starting" : "stopping" }));
			try {
				await (utils.client as unknown as Mutators)[s.type]![action]!.mutate({ [idKey]: s.id });
				toast.success(action === "stop" ? `${s.name} stopped` : s.deployOnStart ? `Deploying ${s.name} with the changes made while it was stopped` : `${s.name} started`);
			} catch (e) {
				toast.error(`${s.name} did not ${action}`, { description: e instanceof Error ? e.message : String(e) });
			}
			await Promise.all([utils.rw.canvas.invalidate(), utils.deployment.invalidate(), utils.rw.deployQueue.invalidate()]);
			setBusy(({ [key]: _, ...rest }) => rest);
		},
		[utils],
	);

	const value = useMemo<Ctx>(
		() => ({
			askStop: (s) => {
				setAsking(s);
				setOpen(true);
			},
			start: (s) => run(s, "start"),
			busyOf: (s) => busy[keyOf(s)],
		}),
		[run, busy],
	);
	return (
		<PowerContext.Provider value={value}>
			{children}
			<Dialog open={open} onClose={() => setOpen(false)}>
				{asking && (
					<StopBody
						s={asking}
						onClose={() => setOpen(false)}
						onStop={() => {
							setOpen(false);
							void run(asking, "stop");
						}}
					/>
				)}
			</Dialog>
		</PowerContext.Provider>
	);
}

function StopBody({ s, onClose, onStop }: { s: CanvasService; onClose: () => void; onStop: () => void }) {
	const { services, environmentId } = useProject();
	const range = useMemo(() => ({ from: new Date(Date.now() - 5 * 60_000), to: new Date() }), []);
	const metrics = api.rw.serviceMetrics.useQuery({ services: [{ type: s.type, id: s.id }], ...range }, { retry: false });
	const links = api.rw.canvasLinks.useQuery({ environmentId: environmentId ?? "" }, { enabled: !!environmentId, staleTime: 30_000, retry: false });
	const mem = metrics.data?.series[s.id]?.filter((p) => p.mem !== null).pop()?.mem;
	const key = keyOf(s);
	const from = new Set([...(links.data?.variables ?? []), ...(links.data?.traffic ?? [])].filter((l) => l.to === key).map((l) => l.from));
	const clients = services.filter((x) => from.has(keyOf(x)) && x.status !== "stopped").map((x) => x.name);
	const hosts = [...new Set(s.domains.map((d) => d.host))];
	const viaGit = !!gitProviderLabel((s.source as { kind?: string }).kind);
	return (
		<>
			<DialogHead title={`Stop ${s.name}?`} onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: 0 }}>
					{mem ? <>Its containers shut down and free about <b className="stop-mem">{fmtBytes(mem)}</b> of memory.</> : "Its containers shut down and free their memory."} Nothing is deleted: the last deployment, variables and volumes stay, and Start brings it back.
				</p>
				{(hosts.length > 0 || clients.length > 0 || viaGit || isDatabase(s.type)) && (
					<ul className="stop-fx">
						{hosts.length > 0 && <li><Globe className="lucide" /><span><Names names={hosts} /> {hosts.length > 1 ? "stop" : "stops"} answering</span></li>}
						{clients.length > 0 && <li><Unplug className="lucide" /><span><Names names={clients} /> {clients.length > 1 ? "connect" : "connects"} to it and may fail while it is stopped</span></li>}
						{viaGit && <li><GitCommitHorizontal className="lucide" /><span>New pushes don&apos;t wake it. They wait until you start it</span></li>}
						{isDatabase(s.type) && <li><DatabaseBackup className="lucide" /><span>Scheduled backups pause until you start it</span></li>}
					</ul>
				)}
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" onClick={onStop}>Stop service</button>
			</div>
		</>
	);
}

function Names({ names }: { names: string[] }) {
	const shown = names.slice(0, 3);
	return (
		<>
			{shown.map((n, i) => (
				<span key={n}>{i > 0 && (i === names.length - 1 ? " and " : ", ")}<b>{n}</b></span>
			))}
			{names.length > 3 && ` and ${names.length - 3} more`}
		</>
	);
}

/** Start or Stop, whichever applies to the service now. */
export function PowerButton({ s }: { s: CanvasService }) {
	const { askStop, start, busyOf } = useServicePower();
	const busy = busyOf(s);
	if (busy) return <button type="button" className="btn sm" disabled><LoaderCircle className="lucide stop-spin" />{busy === "starting" ? "Starting…" : "Stopping…"}</button>;
	if (canStart(s)) return <button type="button" className="btn sm primary" onClick={() => void start(s)}><Play className="lucide" />Start</button>;
	if (canStop(s)) return <button type="button" className="btn sm" onClick={() => askStop(s)}><CirclePause className="lucide" />Stop</button>;
	return null;
}

export function StoppedNote({ s }: { s: CanvasService }) {
	if (s.status !== "stopped") return null;
	return (
		<div className="svc-stopped">
			<CirclePause className="lucide" />
			<div className="tx">
				<b>Stopped{s.stoppedAt && ` ${ago(s.stoppedAt)}`}</b>
				<span>It uses no memory or CPU. Variables, domains and volumes are kept.</span>
				{s.deployOnStart && <div className="wait"><GitCommitHorizontal className="lucide" />Changes are waiting: Start deploys the latest version</div>}
			</div>
		</div>
	);
}
