import { Hammer, Pencil, Plus, RefreshCw, Server, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { fmtBytes } from "@/components/rw/project/metric-history";
import { PixelHero } from "@/components/rw/pixel-hero";
import { Logo } from "@/components/rw/shell";
import { Dialog, DialogHead } from "@/components/rw/ui";
import { api } from "@/utils/api";

const flag = (cc?: string) =>
	cc ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";

const pct = (a?: number | null, b?: number | null) => (a == null || !b ? null : Math.round((a / b) * 100));
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function Meter({ label, value }: { label: string; value: number | null }) {
	return (
		<span className="mch-meter" title={value === null ? `${label}: not measured` : `${label}: ${value}%`}>
			<span className="k">{label}</span>
			<span className={cx("bar", value !== null && value >= 90 ? "hot" : value !== null && value >= 75 ? "warn" : null)}>
				<i style={{ width: `${value ?? 0}%` }} />
			</span>
			<span className="v">{value === null ? "—" : `${value}%`}</span>
		</span>
	);
}

/* The machines Skyline deploys to: the VM it runs on ("local") and remote servers reached over SSH. */
export function Machines() {
	const utils = api.useUtils();
	const regions = api.rw.regions.useQuery(undefined, { retry: false });
	const now = useMemo(() => new Date(), []);
	const latest = api.rw.hostMetrics.useQuery(
		{ from: new Date(now.getTime() - 5 * 60_000), to: now, maxPoints: 20 },
		{ retry: false, refetchInterval: 30_000 },
	);
	const setup = api.server.setup.useMutation();
	const removeServer = api.server.remove.useMutation();
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<string | null>(null);
	const [removing, setRemoving] = useState<{ serverId: string; name: string } | null>(null);
	const [typed, setTyped] = useState("");
	const last = latest.data?.points.at(-1);
	const fresh = last ? Date.now() - Date.parse(last.t) < 2 * 60_000 : false;

	const runSetup = async (serverId: string, name: string) => {
		const id = toast.loading(`Setting up ${name}: installing Docker and Traefik…`);
		try {
			await setup.mutateAsync({ serverId });
			toast.success(`${name} is ready`, { id });
			await utils.rw.regions.invalidate();
		} catch (e) {
			toast.error(`${name}: ${errMsg(e)}`, { id });
		}
	};

	return (
		<section className="rwws-sec">
			<div className="mch-head">
				<h2 className="rwws-h2 sm">Machines</h2>
				<button type="button" className="btn" onClick={() => setAdding(true)}>
					<Plus className="lucide" />Add server
				</button>
			</div>

			<div className="mch-list">
				{regions.isLoading && <div className="skeleton" style={{ height: 72 }} />}
				{regions.error && <p className="mch-empty">{regions.error.message}</p>}
				{regions.data?.map((s) => {
					const local = s.serverId === "local";
					const build = s.serverType === "build";
					return (
						<div key={s.serverId} className="mch-row">
							<span className="mch-ico">{build ? <Hammer className="lucide" /> : <Server className="lucide" />}</span>
							<span className="mch-main">
								<span className="n">
									{local ? "This VM" : s.name}
									<span className="mch-role">{local ? "Skyline + apps" : build ? "Build only" : "Apps"}</span>
								</span>
								<span className="d">
									{s.region ? `${flag(s.region.country)} ${s.region.name}`.trim() : "No location"}
									{" · "}
									{local ? (last ? `${last.cores ?? "?"} vCPU · ${fmtBytes(last.memLimit ?? 0)} RAM` : "no host samples") : s.ipAddress}
								</span>
							</span>
							{local ? (
								<span className="mch-meters">
									<Meter label="CPU" value={last ? pct(last.cpu, last.cores) : null} />
									<Meter label="RAM" value={last ? pct(last.mem, last.memLimit) : null} />
									<Meter label="Disk" value={last ? pct(last.diskUsed, last.diskTotal) : null} />
								</span>
							) : (
								<span className="mch-meters" />
							)}
							{local ? (
								<span className={cx("mch-status", fresh ? "on" : "off")}>
									<span className="dot" />
									{fresh ? "Online" : "No recent sample"}
								</span>
							) : (
								<span className="mch-acts">
									<button type="button" className="btn sm" disabled={setup.isPending} onClick={() => void runSetup(s.serverId, s.name)}>
										<RefreshCw className="lucide" />Set up
									</button>
									<button type="button" className="icon-btn" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s.serverId)}><Pencil className="lucide" /></button>
									<button type="button" className="icon-btn" aria-label={`Remove ${s.name}`} onClick={() => { setTyped(""); setRemoving({ serverId: s.serverId, name: s.name }); }}><Trash2 className="lucide" /></button>
								</span>
							)}
						</div>
					);
				})}
			</div>
			<AddServerDialog open={adding} onClose={() => setAdding(false)} />
			{editing && <AddServerDialog open serverId={editing} onClose={() => setEditing(null)} />}
			{removing && (
				<Dialog open onClose={() => setRemoving(null)}>
					<DialogHead title={`Remove ${removing.name}`} danger onClose={() => setRemoving(null)} />
					<div className="dialog-body">
						<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>Skyline forgets this machine. Services deployed there keep running on it but are no longer managed; move or delete them first.</p>
						<label className="rwx-field" style={{ marginBottom: 0 }}>
							<span className="field-label">Type <b className="mono" style={{ color: "var(--fg)" }}>{removing.name}</b> to confirm</span>
							<input className="input sm" autoComplete="off" autoFocus placeholder={removing.name} value={typed} onChange={(e) => setTyped(e.target.value)} />
						</label>
					</div>
					<div className="dialog-foot">
						<button type="button" className="btn" onClick={() => setRemoving(null)}>Cancel</button>
						<button
							type="button"
							className="btn danger"
							disabled={typed !== removing.name || removeServer.isPending}
							onClick={async () => {
								try {
									await removeServer.mutateAsync({ serverId: removing.serverId });
									toast.success(`${removing.name} removed`);
									setRemoving(null);
									await utils.rw.regions.invalidate();
								} catch (e) {
									toast.error(errMsg(e));
								}
							}}
						>
							Remove server
						</button>
					</div>
				</Dialog>
			)}
		</section>
	);
}

const EMPTY = { name: "", ip: "", port: "22", user: "root", key: "", location: "", country: "" };

function AddServerDialog({ open, onClose, serverId }: { open: boolean; onClose: () => void; serverId?: string }) {
	const utils = api.useUtils();
	const keys = api.sshKey.all.useQuery(undefined, { enabled: open, retry: false });
	const current = api.server.one.useQuery({ serverId: serverId ?? "" }, { enabled: open && !!serverId, retry: false });
	const regionsQ = api.rw.regions.useQuery(undefined, { enabled: open && !!serverId, retry: false });
	const create = api.server.create.useMutation();
	const update = api.server.update.useMutation();
	const setRegion = api.rw.setRegion.useMutation();
	const [kind, setKind] = useState<"deploy" | "build">("deploy");
	const [f, setF] = useState(EMPTY);
	const [loaded, setLoaded] = useState(false);
	const cur = current.data as { name: string; ipAddress: string; port: number; username: string; sshKeyId: string | null; serverType: "deploy" | "build"; description: string | null; enableDockerCleanup: boolean } | undefined;
	if (serverId && cur && regionsQ.data && !loaded) {
		const region = regionsQ.data.find((r) => r.serverId === serverId)?.region;
		setF({ name: cur.name, ip: cur.ipAddress, port: String(cur.port), user: cur.username, key: cur.sshKeyId ?? "", location: region?.name ?? "", country: region?.country ?? "" });
		setKind(cur.serverType);
		setLoaded(true);
	}
	const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
	const port = Number(f.port);
	const valid =
		!!f.name.trim() && !!f.ip.trim() && !!f.user.trim() && !!f.key && Number.isInteger(port) && port > 0 && port < 65536 && (!f.country || /^[A-Za-z]{2}$/.test(f.country));

	const submit = async () => {
		if (!valid || create.isPending || update.isPending) return;
		try {
			if (serverId && cur) {
				await update.mutateAsync({
					serverId,
					name: f.name.trim(),
					description: cur.description ?? "",
					ipAddress: f.ip.trim(),
					port,
					username: f.user.trim(),
					sshKeyId: f.key,
					serverType: kind,
					enableDockerCleanup: cur.enableDockerCleanup,
				} as never);
				await setRegion.mutateAsync({ serverId, region: f.location.trim() ? { name: f.location.trim(), ...(f.country ? { country: f.country.toUpperCase() } : {}) } : null });
				await utils.rw.regions.invalidate();
				toast.success(`${f.name.trim()} saved`);
				onClose();
				return;
			}
			const s = (await create.mutateAsync({
				name: f.name.trim(),
				description: "",
				ipAddress: f.ip.trim(),
				port,
				username: f.user.trim(),
				sshKeyId: f.key,
				serverType: kind,
				enableDockerCleanup: true,
			})) as { serverId?: string } | undefined;
			if (s?.serverId && f.location.trim()) {
				await setRegion.mutateAsync({ serverId: s.serverId, region: { name: f.location.trim(), ...(f.country ? { country: f.country.toUpperCase() } : {}) } });
			}
			await utils.rw.regions.invalidate();
			toast.success(`${f.name.trim()} added: press Set up to install Docker and Traefik on it`);
			setF(EMPTY);
			onClose();
		} catch (e) {
			toast.error(errMsg(e));
		}
	};

	return (
		<Dialog open={open} onClose={onClose}>
			<PixelHero seed={71} rocket>
				<span className="tile">
					<Logo size={28} />
				</span>
				<span className="wire" />
				<span className="tile">
					<Server className="lucide" />
				</span>
			</PixelHero>
			<DialogHead title={serverId ? "Edit server" : "Add server"} onClose={onClose} />
			<form className="dialog-body mch-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<div className="mch-kinds">
					{([
						["deploy", Server, "Run services"],
						["build", Hammer, "Build only"],
					] as const).map(([k, Icon, title]) => (
						<button key={k} type="button" className={cx("mch-kind", kind === k && "on")} onClick={() => setKind(k)}>
							<Icon className="lucide" />
							<span><b>{title}</b></span>
						</button>
					))}
				</div>
				<div className="mch-grid">
					<label className="rwx-field"><span className="field-label">Name</span><input className="input sm" placeholder="e.g. worker-1" value={f.name} onChange={set("name")} /></label>
					<label className="rwx-field"><span className="field-label">IP address</span><input className="input sm mono" placeholder="e.g. 20.1.2.3" value={f.ip} onChange={set("ip")} /></label>
					<label className="rwx-field"><span className="field-label">SSH port</span><input className="input sm mono" value={f.port} onChange={set("port")} /></label>
					<label className="rwx-field"><span className="field-label">SSH user</span><input className="input sm mono" value={f.user} onChange={set("user")} /></label>
					<label className="rwx-field wide">
						<span className="field-label">SSH key</span>
						<select className="input sm" value={f.key} onChange={set("key")}>
							<option value="" disabled>{keys.isLoading ? "Loading keys…" : keys.data?.length ? "Choose a key" : "No SSH keys yet: add one in SSH Keys"}</option>
							{keys.data?.map((k) => <option key={k.sshKeyId} value={k.sshKeyId}>{k.name}</option>)}
						</select>
					</label>
					<label className="rwx-field"><span className="field-label">Location</span><input className="input sm" placeholder="e.g. West Europe" value={f.location} onChange={set("location")} /></label>
					<label className="rwx-field"><span className="field-label">Country</span><input className="input sm mono" placeholder="NL" maxLength={2} value={f.country} onChange={set("country")} /></label>
				</div>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!valid || create.isPending || update.isPending} onClick={() => void submit()}>
					{serverId ? (update.isPending ? "Saving…" : "Save") : create.isPending ? "Adding…" : "Add server"}
				</button>
			</div>
		</Dialog>
	);
}
