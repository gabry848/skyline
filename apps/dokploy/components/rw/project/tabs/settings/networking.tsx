import {
	ArrowRight,
	CircleAlert,
	CircleCheck,
	CircleCheckBig,
	Copy,
	CornerDownRight,
	Dices,
	Eye,
	EyeOff,
	FileCog,
	Globe,
	Hourglass,
	Info,
	Lock,
	LockOpen,
	Network,
	Pencil,
	Plus,
	RefreshCw,
	ShieldAlert,
	SquareTerminal,
	Trash2,
	TriangleAlert,
	Undo2,
	User,
	UserPlus,
	WandSparkles,
	X,
	Zap,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { parse as parseYaml } from "yaml";
import { api } from "@/utils/api";
import { cx, type RouterOutputs, type ServiceType } from "../../../lib";
import { Dialog, DialogHead, Switch, useCopy } from "../../../ui";
import { Banner, ICO, idKeyOf, type SecDef, type SetDef, type SettingsCtx, useFocusOnMount, useSettings } from "./kit";

const CodeEditor = dynamic(() => import("../../code-editor"), {
	ssr: false,
	loading: () => <div className="skeleton" style={{ height: 360 }} />,
});

type Dom = {
	domainId: string;
	host: string;
	path: string | null;
	port: number | null;
	https: boolean;
	serviceName: string | null;
	certificateType: string;
};
type Certificate = RouterOutputs["rw"]["domainCertificates"][number];
type DomDraft = { host: string; path: string; port: number; https: boolean; serviceName?: string; deleted?: boolean };
type PortRow = { portId: string; publishedPort: number; targetPort: number; protocol: string; publishMode: string };
type PortDraft = { published: number; target: number; protocol: "tcp" | "udp"; mode: "ingress" | "host" };
type Redirect = { redirectId: string; regex: string; replacement: string; permanent: boolean };
type RedirectDraft = { regex: string; replacement: string; permanent: boolean; deleted?: boolean };
type BasicUser = { securityId: string; username: string; password: string; createdAt?: string };
type UserDraft = { username: string; password: string; deleted?: boolean };

export const DB_PORT: Partial<Record<ServiceType, number>> = { postgres: 5432, mysql: 3306, mariadb: 3306, mongo: 27017, redis: 6379, libsql: 8080 };

export function networkingSection(x: SettingsCtx): SecDef {
	const { d } = x;
	const sets: SetDef[] = [];
	if (x.isDb) {
		sets.push({
			id: "public",
			title: "Public access",
			desc: "Adds a public host and port on the server",
			k: "public access external port expose connection url tcp internet",
			body: <PublicAccess />,
		});
	} else {
		const doms = (d.domains as Dom[] | undefined) ?? [];
		sets.push({
			id: "public",
			title: "Public Networking",
			desc: doms.length ? "Access your application over HTTP with the following domains" : "Access to this service publicly through HTTP or TCP",
			k: `domain domains custom domain generate domain tcp proxy port https ${doms.map((m) => m.host).join(" ")}`,
			body: <PublicNetworking />,
		});
	}
	// Redirects, basic auth and the per-service Traefik file only exist for applications in the engine.
	const isApp = x.s.type === "application";
	if (isApp) {
		sets.push({
			id: "redirects",
			title: "Redirects",
			desc: "Send requests that match a pattern to another URL. Applies to every domain above; preview domains are skipped.",
			k: "redirect redirects regex www permanent temporary 301 302",
			body: <Redirects />,
		});
		sets.push({
			id: "auth",
			title: "Password Protection",
			desc: "Browsers ask for a username and password before any request reaches this service (HTTP basic auth). Covers every domain, preview domains included.",
			k: "password protection basic auth username login security",
			body: <PasswordProtection />,
		});
	}
	sets.push({
		id: "private",
		title: "Private Networking",
		desc: "Communicate with this service from within the Skyline network.",
		k: `private networking internal dns hostname ${d.appName ?? ""}`,
		body: <PrivateNetworking />,
	});
	if (isApp) {
		sets.push({
			id: "traefik",
			title: "Traefik Config",
			desc: "The routing file Skyline writes for this service. For what Skyline has no setting for, such as headers or rate limits.",
			k: "traefik yaml config file router middleware headers rate limit",
			body: <TraefikFile />,
		});
	}
	return { id: "networking", title: "Networking", icon: ICO.networking, sets };
}

const sanitize = (v: string) => v.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
const localHost = (h: string) => /(^|\.)localhost$/.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || /traefik\.me$|sslip\.io$/.test(h);

function PublicNetworking() {
	const x = useSettings();
	const { s, d } = x;
	const isCompose = s.type === "compose";
	const domains = (d.domains as Dom[] | undefined) ?? [];
	const ports = s.type === "application" ? ((d.ports as PortRow[] | undefined) ?? []) : [];
	const [mode, setMode] = useState<"gen" | "custom" | "tcp" | null>(null);
	const [genHost, setGenHost] = useState<string | null>(null);
	const newDomains = x.stagedNames("New Domain:");
	const newPorts = x.stagedNames("New TCP Proxy:");
	const services = api.compose.loadServices.useQuery({ composeId: s.id, type: "cache" }, { enabled: isCompose, retry: false, staleTime: 60_000 });
	const ipQ = api.settings.getIp.useQuery(undefined, { staleTime: 300_000 });
	// Unbatched: it waits for Traefik to answer for each domain, and the other queries should not.
	const certificates = api.rw.domainCertificates.useQuery(
		{ type: isCompose ? "compose" : "application", id: s.id },
		{ enabled: domains.some((m) => m.https), retry: false, refetchInterval: (q) => (q.state.data?.some((c) => c.status === "pending") ? 5000 : false), trpc: { context: { skipBatch: true } } },
	);
	const ip = (d.server?.ipAddress as string | undefined) || ipQ.data || "server";
	const svcNames = (services.data as string[] | undefined) ?? [...new Set(domains.map((m) => m.serviceName).filter(Boolean) as string[])];
	const firstPort = domains[0]?.port ?? 80;
	const generated = domains.some((m) => /traefik\.me$|sslip\.io$/.test(m.host) || m.host.startsWith(`${sanitize(d.appName ?? "")}.`)) || newDomains.some((n) => n.endsWith(":gen"));

	const openGen = async () => {
		setMode("gen");
		setGenHost(null);
		try {
			setGenHost(await x.c.domain.generateDomain.mutate({ appName: d.appName, serverId: d.serverId ?? undefined }));
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
			setMode(null);
		}
	};
	const stageNew = (kind: "gen" | "custom", v: DomDraft) => {
		setMode(null);
		const name = `New Domain:${kind === "gen" ? "gen" : v.host}`;
		x.stageSet({
			name,
			label: kind === "gen" ? "Generated Domain" : "Custom Domain",
			to: `${v.host}${v.path && v.path !== "/" ? v.path : ""} → ${v.port}`,
			value: { ...v, kind },
			redeploy: isCompose,
			apply: () =>
				x.c.domain.create.mutate({
					host: v.host,
					path: v.path || "/",
					port: v.port,
					https: v.https,
					certificateType: v.https ? "letsencrypt" : "none",
					domainType: isCompose ? "compose" : "application",
					...(isCompose ? { composeId: s.id, serviceName: v.serviceName } : { applicationId: s.id }),
				}),
		});
	};
	const stageTcp = (target: number, published: number) => {
		setMode(null);
		x.stageSet({
			name: `New TCP Proxy:${published}`,
			label: "TCP Proxy",
			to: `${ip}:${published} → ${target}`,
			value: { target, published },
			apply: () => x.c.port.create.mutate({ applicationId: s.id, publishedPort: published, targetPort: target, protocol: "tcp", publishMode: "ingress" }),
		});
	};

	return (
		<>
			<div className="rws-doms">
				{domains.map((m) => <DomainRow key={m.domainId} dom={m} services={svcNames} certificate={certificates.data?.find((c) => c.domainId === m.domainId)} />)}
				{ports.map((p) => <PortRowView key={p.portId} p={p} ip={ip} />)}
				{newDomains.map((n) => {
					const v = x.draft<(DomDraft & { kind: string }) | null>(n, null);
					if (!v) return null;
					return (
						<div key={n} className="rws-box rws-dom staged">
							<span className="lead">{ICO.globe}</span>
							<span className="main">
								<span className="l1">{v.kind === "gen" ? "Public domain will be generated" : v.host}</span>
								<span className="l2">
									{v.kind === "gen" ? `${v.host} ` : ""}→ Port {v.port}
									{v.serviceName && <> · <span className="svc">{v.serviceName}</span></>}
									{` · ${v.https ? "HTTPS" : "HTTP"}`}
								</span>
							</span>
							<button type="button" className="rws-ibtn" aria-label="Remove" onClick={() => x.unstage(n)}><Trash2 className="lucide" /></button>
						</div>
					);
				})}
				{newPorts.map((n) => {
					const v = x.draft<{ target: number; published: number } | null>(n, null);
					if (!v) return null;
					return (
						<div key={n} className="rws-box rws-dom staged">
							<span className="lead"><Network className="lucide" /></span>
							<span className="main">
								<span className="l1">TCP Proxy will be created</span>
								<span className="l2">{ip}:{v.published} → Port {v.target}</span>
							</span>
							<button type="button" className="rws-ibtn" aria-label="Remove" onClick={() => x.unstage(n)}><Trash2 className="lucide" /></button>
						</div>
					);
				})}
			</div>
			{mode === "gen" &&
				(genHost ? (
					<DomainForm
						key="gen"
						initial={{ host: genHost, path: "/", port: firstPort, https: !localHost(genHost), serviceName: svcNames[0] }}
						readonlyHost
						services={isCompose ? svcNames : undefined}
						primary="Generate Domain"
						onSubmit={(v) => stageNew("gen", v)}
						onCancel={() => setMode(null)}
					/>
				) : (
					<div className="skeleton" style={{ height: 42 }} />
				))}
			{mode === "custom" && (
				<DomainForm
					key="custom"
					initial={{ host: "", path: "/", port: firstPort, https: true, serviceName: svcNames[0] }}
					placeholder="Custom domain (e.g. app.example.com)"
					services={isCompose ? svcNames : undefined}
					showPath
					autoHttps
					primary="Add Domain"
					onSubmit={(v) => stageNew("custom", v)}
					onCancel={() => setMode(null)}
				/>
			)}
			{mode === "tcp" && <TcpForm onSubmit={stageTcp} onCancel={() => setMode(null)} />}
			<div className="rws-row">
				{!generated && (
					<button type="button" className="rws-btn pur" onClick={openGen}><Zap className="lucide" />Generate Domain</button>
				)}
				<button type="button" className="rws-btn pur" onClick={() => setMode("custom")}><Plus className="lucide" />Custom Domain</button>
				{!isCompose && (
					<button type="button" className="rws-btn pur" onClick={() => setMode("tcp")}><Plus className="lucide" />TCP Proxy</button>
				)}
			</div>
		</>
	);
}

const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });

/** Why visitors of an HTTPS domain get a security warning. */
function CertificateProblem({ c, onRetry }: { c: Exclude<Certificate, { status: "valid" }>; onRetry?: () => void }) {
	const label = { pending: "Certificate pending", failed: "No valid certificate", unknown: "Certificate not checked" }[c.status];
	return (
		<span className={cx("rws-cert", c.status)}>
			{c.status === "pending" ? <Hourglass className="lucide" /> : <CircleAlert className="lucide" />}
			<span>
				{label} · {c.reason}
				{c.status === "pending" && c.nextAttemptAt && ` · next attempt at ${fmtTime(c.nextAttemptAt)}`}
				{onRetry && <> · <button type="button" className="link" onClick={onRetry}>Try again</button></>}
			</span>
		</span>
	);
}

function DomainRow({ dom, services, certificate }: { dom: Dom; services: string[]; certificate?: Certificate }) {
	const x = useSettings();
	const retry = api.rw.retryDomainCertificate.useMutation({ onSuccess: x.refresh, onError: (e) => toast.error(e.message) });
	const isCompose = x.s.type === "compose";
	const name = `Domain:${dom.domainId}`;
	const real: DomDraft = { host: dom.host, path: dom.path ?? "/", port: dom.port ?? 80, https: dom.https, serviceName: dom.serviceName ?? undefined };
	const v = x.draft<DomDraft>(name, real);
	const staged = x.staged(name);
	const [editing, setEditing] = useState(false);
	const save = (n: DomDraft) => {
		setEditing(false);
		if (n.host === real.host && n.path === real.path && n.port === real.port && n.https === real.https && n.serviceName === real.serviceName) return x.unstage(name);
		x.stageSet({
			name,
			label: `Domain ${dom.host}`,
			from: `${real.host}${real.path !== "/" ? real.path : ""} → ${real.port}`,
			to: `${n.host}${n.path !== "/" ? n.path : ""} → ${n.port}`,
			value: n,
			redeploy: isCompose,
			apply: () =>
				x.c.domain.update.mutate({
					domainId: dom.domainId,
					host: n.host,
					path: n.path || "/",
					port: n.port,
					https: n.https,
					certificateType: n.https ? (dom.certificateType !== "none" ? (dom.certificateType as "letsencrypt") : "letsencrypt") : "none",
					...(isCompose ? { serviceName: n.serviceName } : {}),
				}),
		});
	};
	const del = () => {
		if (staged && v.deleted) return x.unstage(name);
		x.stageSet({
			name,
			label: `Domain ${dom.host}`,
			from: dom.host,
			to: "deleted",
			value: { ...real, deleted: true },
			redeploy: isCompose,
			apply: () => x.c.domain.delete.mutate({ domainId: dom.domainId }),
		});
	};
	const url = `http${v.https ? "s" : ""}://${v.host}${v.path && v.path !== "/" ? v.path : ""}`;
	const cert = staged ? undefined : certificate;
	return (
		<>
			<div className={cx("rws-box rws-dom", staged && (v.deleted ? "removed" : "staged"))}>
				<span className="lead">{ICO.globe}</span>
				<span className="main">
					<a className="l1" href={url} target="_blank" rel="noreferrer">
						{v.host}
						{v.path && v.path !== "/" && <span className="path">{v.path}</span>}
					</a>
					<span className={cx("l2", cert && "whole")}>
						→ Port {v.port}
						{isCompose && v.serviceName && <> · <span className="svc">{v.serviceName}</span></>}
						{` · ${v.https ? "HTTPS" : "HTTP"}`}
						{cert?.status === "valid" && ` · certificate valid until ${fmtDay(cert.validTo)}`}
						{staged && (v.deleted ? " · will be removed" : " · edited")}
					</span>
				</span>
				{!v.deleted && (
					<button type="button" className="rws-ibtn" aria-label="Edit domain" onClick={() => setEditing((e) => !e)}><Pencil className="lucide" /></button>
				)}
				<button type="button" className="rws-ibtn" aria-label={v.deleted ? "Undo delete" : "Delete domain"} onClick={del}>
					{v.deleted ? <Undo2 className="lucide" /> : <Trash2 className="lucide" />}
				</button>
				{cert && cert.status !== "valid" && (
					<CertificateProblem
						c={cert}
						onRetry={
							cert.status === "failed" && dom.certificateType === "letsencrypt" && !retry.isPending
								? () => retry.mutate({ domainId: dom.domainId })
								: undefined
						}
					/>
				)}
			</div>
			{editing && (
				<DomainForm initial={v} services={isCompose ? services : undefined} showPath primary="Update" onSubmit={save} onCancel={() => setEditing(false)} />
			)}
		</>
	);
}

function DomainForm({
	initial,
	readonlyHost,
	placeholder,
	services,
	showPath,
	autoHttps,
	primary,
	onSubmit,
	onCancel,
}: {
	initial: DomDraft;
	readonlyHost?: boolean;
	placeholder?: string;
	services?: string[];
	showPath?: boolean;
	autoHttps?: boolean;
	primary: string;
	onSubmit: (v: DomDraft) => void;
	onCancel: () => void;
}) {
	const [host, setHost] = useState(initial.host);
	const [path, setPath] = useState(initial.path || "/");
	const [port, setPort] = useState(String(initial.port ?? ""));
	const [https, setHttps] = useState(initial.https);
	const [touched, setTouched] = useState(false);
	const [svc, setSvc] = useState(initial.serviceName ?? services?.[0] ?? "");
	const hostRef = useFocusOnMount<HTMLInputElement>(!readonlyHost);
	const portRef = useFocusOnMount<HTMLInputElement>(!!readonlyHost);
	const submit = () => {
		const h = host.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
		const p = Number.parseInt(port, 10);
		if (!h || !p) return;
		if (services && !svc) return toast.error("Pick the compose service this domain routes to");
		onSubmit({ host: h, path: path.trim() || "/", port: p, https, serviceName: services ? svc : undefined });
	};
	const keys = (e: React.KeyboardEvent) => {
		if (e.key === "Enter") {
			e.preventDefault();
			submit();
		}
		if (e.key === "Escape") {
			e.stopPropagation();
			onCancel();
		}
	};
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
			<div className="rws-form">
				<input
					className="rws-input"
					value={host}
					readOnly={readonlyHost}
					style={readonlyHost ? { color: "var(--gray-600)" } : undefined}
					placeholder={placeholder}
					aria-label="Domain"
					ref={hostRef}
					onChange={(e) => {
						setHost(e.target.value);
						if (autoHttps && !touched) setHttps(!localHost(e.target.value.trim()));
					}}
					onKeyDown={keys}
				/>
				<input ref={portRef} className="rws-input port" value={port} placeholder="Port" inputMode="numeric" aria-label="Target port" onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} onKeyDown={keys} />
				<button type="button" className="rws-btn pri" onClick={submit}>{primary}</button>
				<button type="button" className="rws-btn ghost" aria-label="Cancel" onClick={onCancel}><X className="lucide" /></button>
			</div>
			<div className="rws-sub">
				<Switch on={https} label="HTTPS" onChange={(v) => { setTouched(true); setHttps(v); }} />
				<span title="Let&apos;s Encrypt certificate">HTTPS</span>
				{showPath && (
					<label className="rws-subf" style={{ marginLeft: "auto" }}>
						Path
						<input className="rws-input mono" value={path} placeholder="/" aria-label="Path" onChange={(e) => setPath(e.target.value)} onKeyDown={keys} />
					</label>
				)}
				{services && (
					<label className="rws-subf" style={showPath ? undefined : { marginLeft: "auto" }}>
						Service
						<select className="rws-input mono" value={svc} onChange={(e) => setSvc(e.target.value)} aria-label="Compose service">
							{!services.length && <option value="">No services found</option>}
							{services.map((n) => <option key={n} value={n}>{n}</option>)}
						</select>
					</label>
				)}
			</div>
		</div>
	);
}

function TcpForm({ onSubmit, onCancel }: { onSubmit: (target: number, published: number) => void; onCancel: () => void }) {
	const [target, setTarget] = useState("");
	const [pub, setPub] = useState("");
	const ref = useFocusOnMount<HTMLInputElement>();
	const submit = () => {
		const t = Number.parseInt(target, 10);
		const p = Number.parseInt(pub || target, 10);
		if (t && p) onSubmit(t, p);
	};
	const keys = (e: React.KeyboardEvent) => {
		if (e.key === "Enter") submit();
		if (e.key === "Escape") onCancel();
	};
	return (
		<div className="rws-form">
			<input ref={ref} className="rws-input" value={target} placeholder="Enter the port your app is listening on" inputMode="numeric" aria-label="Target port" onChange={(e) => setTarget(e.target.value.replace(/\D/g, ""))} onKeyDown={keys} />
			<input className="rws-input port" value={pub} placeholder={target || "Public"} inputMode="numeric" aria-label="Public port" title="Port published on the server" onChange={(e) => setPub(e.target.value.replace(/\D/g, ""))} onKeyDown={keys} />
			<button type="button" className="rws-btn pri" onClick={submit}>Add Proxy</button>
			<button type="button" className="rws-btn ghost" aria-label="Cancel" onClick={onCancel}><X className="lucide" /></button>
		</div>
	);
}

const portLabel = (ip: string, v: PortDraft) => `${ip}:${v.published} → ${v.target} · ${v.protocol.toUpperCase()} · ${v.mode}`;

function PortRowView({ p, ip }: { p: PortRow; ip: string }) {
	const x = useSettings();
	const name = `TCP Proxy:${p.portId}`;
	const editName = `Port:${p.portId}`;
	const staged = x.staged(name);
	const real: PortDraft = { published: p.publishedPort, target: p.targetPort, protocol: p.protocol as PortDraft["protocol"], mode: p.publishMode as PortDraft["mode"] };
	const v = x.draft<PortDraft>(editName, real);
	const edited = x.staged(editName);
	const [editing, setEditing] = useState(false);
	const toggle = () => {
		if (staged) return x.unstage(name);
		x.stageSet({
			name,
			label: "TCP Proxy",
			from: `${ip}:${p.publishedPort} → ${p.targetPort}`,
			to: "deleted",
			value: true,
			apply: () => x.c.port.delete.mutate({ portId: p.portId }),
		});
	};
	const save = (n: PortDraft) => {
		setEditing(false);
		if (n.published === real.published && n.target === real.target && n.protocol === real.protocol && n.mode === real.mode) return x.unstage(editName);
		// port.update only changes the database row; the redeploy publishes the new spec on the Swarm service.
		x.stageSet({
			name: editName,
			label: "Port",
			from: portLabel(ip, real),
			to: portLabel(ip, n),
			value: n,
			apply: () => x.c.port.update.mutate({ portId: p.portId, publishedPort: n.published, targetPort: n.target, protocol: n.protocol, publishMode: n.mode }),
		});
	};
	if (editing) return <PortForm ip={ip} initial={v} onSubmit={save} onCancel={() => setEditing(false)} />;
	return (
		<div className={cx("rws-box rws-dom", staged ? "removed" : edited && "staged")}>
			<span className="lead"><Network className="lucide" /></span>
			<span className="main">
				<span className="l1">{ip}:{v.published}</span>
				<span className="l2">→ Port {v.target} · {v.protocol.toUpperCase()} · {v.mode}{staged ? " · will be removed" : edited ? " · edited" : ""}</span>
			</span>
			{!staged && (
				<button type="button" className="rws-ibtn" aria-label="Edit port" onClick={() => setEditing(true)}><Pencil className="lucide" /></button>
			)}
			<button type="button" className="rws-ibtn" aria-label={staged ? "Undo" : "Delete TCP proxy"} onClick={toggle}>
				{staged ? <Undo2 className="lucide" /> : <Trash2 className="lucide" />}
			</button>
		</div>
	);
}

function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) {
	return (
		<div className="seg rwsb-seg rws-ed-seg" aria-label={label}>
			{options.map(([k, l]) => (
				<button key={k} type="button" aria-pressed={value === k} className={cx(value === k && "on")} onClick={() => onChange(k)}>{l}</button>
			))}
		</div>
	);
}

function PortForm({ ip, initial, onSubmit, onCancel }: { ip: string; initial: PortDraft; onSubmit: (v: PortDraft) => void; onCancel: () => void }) {
	const x = useSettings();
	const [pub, setPub] = useState(String(initial.published));
	const [target, setTarget] = useState(String(initial.target));
	const [protocol, setProtocol] = useState(initial.protocol);
	const [mode, setMode] = useState(initial.mode);
	const ref = useFocusOnMount<HTMLInputElement>();
	const id = useId();
	const pubN = Number.parseInt(pub, 10);
	const targetN = Number.parseInt(target, 10);
	const ok = pubN > 0 && pubN < 65536 && targetN > 0 && targetN < 65536;
	const submit = () => ok && onSubmit({ published: pubN, target: targetN, protocol, mode });
	const keys = (e: React.KeyboardEvent) => {
		if (e.key === "Enter") submit();
		if (e.key === "Escape") {
			e.stopPropagation();
			onCancel();
		}
	};
	return (
		<div className="rws-ed">
			<div className="rws-ed-hd"><span className="ic"><Network className="lucide" /></span><span className="t">Edit port</span><span className="s">{portLabel(ip, initial)}</span></div>
			<div className="rws-ed-bd">
				<div className="rws-ed-pair">
					<div>
						<label className="field-label" htmlFor={`${id}-pub`}>Public port</label>
						<input ref={ref} id={`${id}-pub`} className="rws-input mono" value={pub} inputMode="numeric" aria-label="Public port" onChange={(e) => setPub(e.target.value.replace(/\D/g, ""))} onKeyDown={keys} />
						<p className="rws-ed-help">Opened on {ip}</p>
					</div>
					<span className="arrow"><ArrowRight className="lucide" /></span>
					<div>
						<label className="field-label" htmlFor={`${id}-target`}>Target port</label>
						<input id={`${id}-target`} className="rws-input mono" value={target} inputMode="numeric" aria-label="Target port" onChange={(e) => setTarget(e.target.value.replace(/\D/g, ""))} onKeyDown={keys} />
						<p className="rws-ed-help">Where {x.s.name} listens</p>
					</div>
				</div>
				<div className="rws-ed-two">
					<div>
						<span className="field-label">Protocol</span>
						<Seg label="Protocol" value={protocol} options={[["tcp", "TCP"], ["udp", "UDP"]]} onChange={setProtocol} />
					</div>
					<div>
						<span className="field-label">Publish mode</span>
						<Seg label="Publish mode" value={mode} options={[["ingress", "Ingress"], ["host", "Host"]]} onChange={setMode} />
						<p className="rws-ed-help">Host skips Swarm&apos;s routing mesh, so the app sees the client&apos;s real IP.</p>
					</div>
				</div>
			</div>
			<div className="rws-ed-ft">
				<span className="msg"><RefreshCw className="lucide" />Staged. Deploying redeploys {x.s.name} to publish the port.</span>
				<button type="button" className="rws-btn ghost" onClick={onCancel}>Cancel</button>
				<button type="button" className="rws-btn pri" disabled={!ok} onClick={submit}>Update Port</button>
			</div>
		</div>
	);
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

type Preset = { label: string; regex: string; replacement: string; sample: string };

/* Quick starts offered only when both www.X and X are domains of the service. */
function redirectPresets(hosts: string[]): Preset[] {
	const out: Preset[] = [];
	for (const h of hosts) {
		const apex = h.slice(4);
		if (!h.startsWith("www.") || !hosts.includes(apex)) continue;
		out.push({ label: `${h} → ${apex}`, regex: `^https?://www\\.${escRe(apex)}/(.*)`, replacement: `https://${apex}/\${1}`, sample: `https://${h}/` });
		out.push({ label: `${apex} → www`, regex: `^https?://${escRe(apex)}/(.*)`, replacement: `https://${h}/\${1}`, sample: `https://${apex}/` });
	}
	return out;
}

/* Traefik matches with Go regexp; JS RegExp is close enough for a preview once a leading (?flags) group is turned into JS flags. */
function compileRedirect(src: string): { re: RegExp | null; error: string | null } {
	if (!src.trim()) return { re: null, error: null };
	let body = src;
	let flags = "";
	const m = body.match(/^\(\?([imsU]+)\)/);
	if (m) {
		flags = [...new Set(m[1]!.replace(/U/g, ""))].join("");
		body = body.slice(m[0].length);
	}
	try {
		return { re: new RegExp(body, flags), error: null };
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		return { re: null, error: msg.replace(/^Invalid regular expression: \/.*\/[a-z]*: /, "") };
	}
}

function tryRedirect(re: RegExp | null, replacement: string, url: string): string | null {
	if (!re || !url) return null;
	const m = url.match(re);
	if (!m) return null;
	return replacement.replace(/\$\{(\d+)\}|\$(\d+)/g, (_, a: string | undefined, b: string | undefined) => m[Number(a ?? b)] ?? "");
}

function RedirectForm({
	title,
	initial,
	presets,
	presetIndex,
	hosts,
	primary,
	onSubmit,
	onCancel,
}: {
	title: string;
	initial?: RedirectDraft;
	presets: Preset[];
	presetIndex?: number;
	hosts: string[];
	primary: string;
	onSubmit: (v: RedirectDraft) => void;
	onCancel: () => void;
}) {
	const x = useSettings();
	const start = presetIndex !== undefined ? presets[presetIndex] : undefined;
	const [preset, setPreset] = useState<number | null>(presetIndex ?? null);
	const [regex, setRegex] = useState(initial?.regex ?? start?.regex ?? "");
	const [replacement, setReplacement] = useState(initial?.replacement ?? start?.replacement ?? "");
	const [permanent, setPermanent] = useState(initial?.permanent ?? true);
	const [sample, setSample] = useState(start?.sample ?? (hosts[0] ? `https://${hosts[0]}/` : ""));
	const ref = useFocusOnMount<HTMLInputElement>(!start);
	const id = useId();
	const { re, error } = useMemo(() => compileRedirect(regex), [regex]);
	const result = useMemo(() => tryRedirect(re, replacement, sample), [re, replacement, sample]);
	const pick = (i: number | null) => {
		setPreset(i);
		const p = i === null ? undefined : presets[i];
		if (!p) return;
		setRegex(p.regex);
		setReplacement(p.replacement);
		setSample(p.sample);
	};
	const ok = !!re && !error && !!replacement.trim();
	const submit = () => ok && onSubmit({ regex: regex.trim(), replacement: replacement.trim(), permanent });
	return (
		<div className="rws-ed" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
			<div className="rws-ed-hd"><span className="ic"><CornerDownRight className="lucide" /></span><span className="t">{title}</span></div>
			<div className="rws-ed-bd">
				{presets.length > 0 && !initial && (
					<div>
						<span className="field-label">Start from</span>
						<div className="rws-ed-presets">
							{presets.map((p, i) => (
								<button key={p.label} type="button" className={cx("rws-btn", preset === i && "pur")} onClick={() => pick(i)}>
									{preset === i && <CircleCheck className="lucide" />}{p.label}
								</button>
							))}
							<button type="button" className={cx("rws-btn", preset === null && "pur")} onClick={() => pick(null)}>
								{preset === null && <CircleCheck className="lucide" />}Custom
							</button>
						</div>
					</div>
				)}
				<div>
					<label className="field-label" htmlFor={`${id}-from`}>From</label>
					<input ref={ref} id={`${id}-from`} className={cx("rws-input mono", error && "bad")} value={regex} placeholder="^https?://www\.example\.com/(.*)" aria-label="From (regular expression)" spellCheck={false} onChange={(e) => { setRegex(e.target.value); setPreset(null); }} />
					{error ? (
						<p className="rws-ed-err"><CircleAlert className="lucide" />Invalid pattern: {error}.</p>
					) : (
						<p className="rws-ed-help">A regular expression on the full URL, scheme included. Each <code>(…)</code> group can be reused as <code>{"${1}"}</code>, <code>{"${2}"}</code>…</p>
					)}
				</div>
				<div>
					<label className="field-label" htmlFor={`${id}-to`}>To</label>
					<input id={`${id}-to`} className="rws-input mono" value={replacement} placeholder="https://example.com/${1}" aria-label="To" spellCheck={false} onChange={(e) => { setReplacement(e.target.value); setPreset(null); }} onKeyDown={(e) => e.key === "Enter" && submit()} />
				</div>
				<div>
					<span className="field-label">Type</span>
					<Seg label="Redirect type" value={permanent ? "301" : "302"} options={[["301", "Permanent · 301"], ["302", "Temporary · 302"]]} onChange={(v) => setPermanent(v === "301")} />
					<p className="rws-ed-help">Browsers remember a 301. Pick 302 while you are still trying it out.</p>
				</div>
				<div className="rws-ed-try">
					<span className="k">Try</span>
					<input className="rws-input mono" value={sample} placeholder="https://www.example.com/login" aria-label="Test URL" spellCheck={false} onChange={(e) => setSample(e.target.value)} />
					<span className="k">Result</span>
					{error ? (
						<span className="out none"><span>Fix the pattern to try it.</span></span>
					) : result !== null ? (
						<span className="out"><CircleCheckBig className="lucide" /><span>{permanent ? 301 : 302} → {result}</span></span>
					) : (
						<span className="out none"><span>No match: this URL reaches {x.s.name} unchanged.</span></span>
					)}
				</div>
			</div>
			<div className="rws-ed-ft">
				<span className="msg"><Info className="lucide" />{hosts.length ? `Applies to every domain of ${x.s.name}.` : `Applies once ${x.s.name} has a domain.`} Staged, no redeploy.</span>
				<button type="button" className="rws-btn ghost" onClick={onCancel}>Cancel</button>
				<button type="button" className="rws-btn pri" disabled={!ok} onClick={submit}>{primary}</button>
			</div>
		</div>
	);
}

const redirectText = (v: RedirectDraft) => `${v.regex} → ${v.replacement} (${v.permanent ? 301 : 302})`;

function RedirectRow({ r, presets, hosts }: { r: Redirect; presets: Preset[]; hosts: string[] }) {
	const x = useSettings();
	const name = `Redirect:${r.redirectId}`;
	const real: RedirectDraft = { regex: r.regex, replacement: r.replacement, permanent: r.permanent };
	const v = x.draft<RedirectDraft>(name, real);
	const staged = x.staged(name);
	const [editing, setEditing] = useState(false);
	const save = (n: RedirectDraft) => {
		setEditing(false);
		if (n.regex === real.regex && n.replacement === real.replacement && n.permanent === real.permanent) return x.unstage(name);
		x.stageSet({
			name,
			label: "Redirect",
			from: redirectText(real),
			to: redirectText(n),
			value: n,
			redeploy: false,
			apply: () => x.c.redirects.update.mutate({ redirectId: r.redirectId, ...n }),
		});
	};
	const del = () => {
		if (staged && v.deleted) return x.unstage(name);
		x.stageSet({
			name,
			label: "Redirect",
			from: redirectText(real),
			to: "deleted",
			value: { ...real, deleted: true },
			redeploy: false,
			apply: () => x.c.redirects.delete.mutate({ redirectId: r.redirectId }),
		});
	};
	if (editing) return <RedirectForm title="Edit redirect" initial={v} presets={presets} hosts={hosts} primary="Update Redirect" onSubmit={save} onCancel={() => setEditing(false)} />;
	return (
		<div className={cx("rws-box rws-dom", staged && (v.deleted ? "removed" : "staged"))}>
			<span className="lead"><CornerDownRight className="lucide" /></span>
			<span className="main">
				<span className="l1 mono">{v.regex}</span>
				<span className="l2 mono">
					→ {v.replacement} · {v.permanent ? "301 permanent" : "302 temporary"}
					{staged && (v.deleted ? " · will be removed" : " · edited")}
				</span>
			</span>
			{!v.deleted && (
				<button type="button" className="rws-ibtn" aria-label="Edit redirect" onClick={() => setEditing(true)}><Pencil className="lucide" /></button>
			)}
			<button type="button" className="rws-ibtn" aria-label={v.deleted ? "Undo delete" : "Delete redirect"} onClick={del}>
				{v.deleted ? <Undo2 className="lucide" /> : <Trash2 className="lucide" />}
			</button>
		</div>
	);
}

function Redirects() {
	const x = useSettings();
	const { s, d } = x;
	const list = (d.redirects as Redirect[] | undefined) ?? [];
	const hosts = ((d.domains as Dom[] | undefined) ?? []).map((m) => m.host);
	const presets = useMemo(() => redirectPresets(hosts), [hosts.join(",")]);
	const added = x.stagedNames("New Redirect:");
	const [form, setForm] = useState<{ preset?: number } | null>(null);
	const stageNew = (v: RedirectDraft) => {
		setForm(null);
		x.stageSet({
			name: `New Redirect:${Date.now().toString(36)}`,
			label: "Redirect",
			to: redirectText(v),
			value: v,
			redeploy: false,
			apply: () => x.c.redirects.create.mutate({ applicationId: s.id, ...v }),
		});
	};
	const empty = !list.length && !added.length;
	return (
		<>
			{empty && !form && <div className="rws-emptyrow"><CornerDownRight className="lucide" />No redirects. Requests reach {s.name} unchanged.</div>}
			{!empty && (
				<div className="rws-doms">
					{list.map((r) => <RedirectRow key={r.redirectId} r={r} presets={presets} hosts={hosts} />)}
					{added.map((n) => {
						const v = x.draft<RedirectDraft | null>(n, null);
						if (!v) return null;
						return (
							<div key={n} className="rws-box rws-dom staged">
								<span className="lead"><CornerDownRight className="lucide" /></span>
								<span className="main">
									<span className="l1 mono">{v.regex}</span>
									<span className="l2 mono">→ {v.replacement} · {v.permanent ? "301 permanent" : "302 temporary"} · will be added</span>
								</span>
								<button type="button" className="rws-ibtn" aria-label="Remove" onClick={() => x.unstage(n)}><Trash2 className="lucide" /></button>
							</div>
						);
					})}
				</div>
			)}
			{form && <RedirectForm title="New redirect" presets={presets} presetIndex={form.preset} hosts={hosts} primary="Add Redirect" onSubmit={stageNew} onCancel={() => setForm(null)} />}
			{!form && (
				<div className="rws-row">
					<button type="button" className="rws-btn pur" onClick={() => setForm({})}><Plus className="lucide" />Redirect</button>
					{empty && presets[0] && (
						<button type="button" className="rws-btn" onClick={() => setForm({ preset: 0 })}><WandSparkles className="lucide" />{presets[0].label}</button>
					)}
				</div>
			)}
		</>
	);
}

const newPassword = () => {
	const abc = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const b = crypto.getRandomValues(new Uint8Array(12));
	const s = [...b].map((n) => abc[n % abc.length]).join("");
	return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
};

function UserForm({ title, initial, taken, primary, onSubmit, onCancel }: { title: string; initial?: UserDraft; taken: string[]; primary: string; onSubmit: (v: UserDraft) => void; onCancel: () => void }) {
	const [username, setUsername] = useState(initial?.username ?? "");
	const [password, setPassword] = useState(initial?.password ?? newPassword);
	const ref = useFocusOnMount<HTMLInputElement>();
	const id = useId();
	const name = username.trim();
	const dup = !!name && taken.includes(name);
	const ok = !!name && !dup && !/[:\s]/.test(name) && !!password;
	const submit = () => ok && onSubmit({ username: name, password });
	return (
		<div className="rws-ed" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } if (e.key === "Enter") submit(); }}>
			<div className="rws-ed-hd"><span className="ic"><UserPlus className="lucide" /></span><span className="t">{title}</span></div>
			<div className="rws-ed-bd">
				<div className="rws-ed-two">
					<div>
						<label className="field-label" htmlFor={`${id}-user`}>Username</label>
						<input ref={ref} id={`${id}-user`} className={cx("rws-input", dup && "bad")} value={username} aria-label="Username" autoComplete="off" spellCheck={false} onChange={(e) => setUsername(e.target.value)} />
						{dup && <p className="rws-ed-err"><CircleAlert className="lucide" />{name} already has access to this service.</p>}
						{!dup && /[:\s]/.test(name) && <p className="rws-ed-err"><CircleAlert className="lucide" />Spaces and colons are not allowed in a basic auth username.</p>}
					</div>
					<div>
						<label className="field-label" htmlFor={`${id}-pass`}>Password</label>
						<div className="rws-form">
							<input id={`${id}-pass`} className="rws-input mono" value={password} aria-label="Password" autoComplete="off" spellCheck={false} onChange={(e) => setPassword(e.target.value)} />
							<button type="button" className="rws-btn" aria-label="Generate password" title="Generate" onClick={() => setPassword(newPassword())}><Dices className="lucide" /></button>
						</div>
					</div>
				</div>
			</div>
			<div className="rws-ed-ft">
				<span className="msg"><Lock className="lucide" />Traefik only gets a bcrypt hash of the password.</span>
				<button type="button" className="rws-btn ghost" onClick={onCancel}>Cancel</button>
				<button type="button" className="rws-btn pri" disabled={!ok} onClick={submit}>{primary}</button>
			</div>
		</div>
	);
}

function UserRow({ u, taken }: { u: BasicUser; taken: string[] }) {
	const x = useSettings();
	const copy = useCopy();
	const name = `User:${u.securityId}`;
	const real: UserDraft = { username: u.username, password: u.password };
	const v = x.draft<UserDraft>(name, real);
	const staged = x.staged(name);
	const [show, setShow] = useState(false);
	const [editing, setEditing] = useState(false);
	const save = (n: UserDraft) => {
		setEditing(false);
		if (n.username === real.username && n.password === real.password) return x.unstage(name);
		x.stageSet({
			name,
			label: "Password Protection",
			from: real.username,
			to: n.username === real.username ? `${n.username} · new password` : n.username,
			value: n,
			redeploy: false,
			apply: () => x.c.security.update.mutate({ securityId: u.securityId, ...n }),
		});
	};
	const del = () => {
		if (staged && v.deleted) return x.unstage(name);
		x.stageSet({
			name,
			label: "Password Protection",
			from: real.username,
			to: "deleted",
			value: { ...real, deleted: true },
			redeploy: false,
			apply: () => x.c.security.delete.mutate({ securityId: u.securityId }),
		});
	};
	if (editing) return <UserForm title="Edit user" initial={v} taken={taken.filter((t) => t !== real.username)} primary="Update User" onSubmit={save} onCancel={() => setEditing(false)} />;
	return (
		<div className={cx("rws-box rws-dom", staged && (v.deleted ? "removed" : "staged"))}>
			<span className="lead"><User className="lucide" /></span>
			<span className="main">
				<span className="l1">{v.username}</span>
				<span className="l2">
					<span className={cx(!show && "rws-pw")}>{show ? v.password : "••••••••••••"}</span>
					{staged && (v.deleted ? " · will be removed" : " · edited")}
				</span>
			</span>
			{!v.deleted && (
				<>
					<button type="button" className="rws-ibtn" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow((t) => !t)}>{show ? <EyeOff className="lucide" /> : <Eye className="lucide" />}</button>
					<button type="button" className="rws-ibtn" aria-label="Copy password" onClick={() => { void copy(v.password); toast.success(`Password of ${v.username} copied`); }}><Copy className="lucide" /></button>
					<button type="button" className="rws-ibtn" aria-label="Edit user" onClick={() => setEditing(true)}><Pencil className="lucide" /></button>
				</>
			)}
			<button type="button" className="rws-ibtn" aria-label={v.deleted ? "Undo delete" : "Remove user"} onClick={del}>
				{v.deleted ? <Undo2 className="lucide" /> : <Trash2 className="lucide" />}
			</button>
		</div>
	);
}

function PasswordProtection() {
	const x = useSettings();
	const { s, d } = x;
	const users = (d.security as BasicUser[] | undefined) ?? [];
	const added = x.stagedNames("New User:");
	const [adding, setAdding] = useState(false);
	const addedDrafts = added.map((n) => [n, x.draft<UserDraft | null>(n, null)] as const);
	const removed = users.filter((u) => x.staged(`User:${u.securityId}`) && x.draft<UserDraft>(`User:${u.securityId}`, u).deleted).length;
	const taken = [...users.map((u) => x.draft<UserDraft>(`User:${u.securityId}`, u).username), ...addedDrafts.map(([, v]) => v?.username ?? "")].filter(Boolean);
	const left = users.length - removed + added.length;
	const stageNew = (v: UserDraft) => {
		setAdding(false);
		x.stageSet({
			name: `New User:${Date.now().toString(36)}`,
			label: "Password Protection",
			to: `${v.username} added`,
			value: v,
			redeploy: false,
			apply: () => x.c.security.create.mutate({ applicationId: s.id, ...v }),
		});
	};
	const empty = !users.length && !added.length;
	return (
		<>
			{empty && !adding && <div className="rws-emptyrow"><LockOpen className="lucide" />Off. Anyone with the URL can open {s.name}.</div>}
			{!empty && (
				<div className="rws-doms">
					{users.map((u) => <UserRow key={u.securityId} u={u} taken={taken} />)}
					{addedDrafts.map(([n, v]) =>
						v ? (
							<div key={n} className="rws-box rws-dom staged">
								<span className="lead"><UserPlus className="lucide" /></span>
								<span className="main"><span className="l1">{v.username}</span><span className="l2">will be added</span></span>
								<button type="button" className="rws-ibtn" aria-label="Remove" onClick={() => x.unstage(n)}><Trash2 className="lucide" /></button>
							</div>
						) : null,
					)}
				</div>
			)}
			{!empty && left === 0 && (
				<p className="rws-ed-warn"><LockOpen className="lucide" />This removes the last user. After you deploy, anyone with the URL can open {s.name}.</p>
			)}
			{adding && <UserForm title="New user" taken={taken} primary="Add User" onSubmit={stageNew} onCancel={() => setAdding(false)} />}
			{!adding && (
				<div className="rws-row"><button type="button" className="rws-btn pur" onClick={() => setAdding(true)}><Plus className="lucide" />User</button></div>
			)}
		</>
	);
}

function TraefikFile() {
	const x = useSettings();
	const [open, setOpen] = useState(false);
	const file = `${x.d.appName}.yml`;
	return (
		<>
			<div className="rws-box rws-dom">
				<span className="lead"><FileCog className="lucide" /></span>
				<span className="main">
					<span className="l1 mono">{file}</span>
					<span className="l2">/etc/dokploy/traefik/dynamic · applies on save</span>
				</span>
				<button type="button" className="rws-btn" onClick={() => setOpen(true)}><Pencil className="lucide" />Edit File</button>
			</div>
			{open && <TraefikDialog applicationId={x.s.id} file={file} onClose={() => setOpen(false)} />}
		</>
	);
}

function TraefikDialog({ applicationId, file, onClose }: { applicationId: string; file: string; onClose: () => void }) {
	const q = api.application.readTraefikConfig.useQuery({ applicationId }, { refetchOnWindowFocus: false, retry: false });
	const save = api.application.updateTraefikConfig.useMutation();
	const [text, setText] = useState<string | null>(null);
	const value = text ?? q.data ?? "";
	// The engine writes whatever it gets; checking the YAML here keeps a typo from breaking routing.
	const error = useMemo(() => {
		if (!value.trim()) return null;
		try {
			parseYaml(value);
			return null;
		} catch (e) {
			return (e instanceof Error ? e.message : String(e)).split("\n")[0]!;
		}
	}, [value]);
	const submit = async () => {
		try {
			await save.mutateAsync({ applicationId, traefikConfig: value });
			toast.success(`${file} saved`);
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<Dialog open onClose={onClose} size="wide">
			<DialogHead title={<><FileCog className="lucide" style={{ width: 20, height: 20 }} /><span className="mono" style={{ fontSize: 17 }}>{file}</span></>} onClose={onClose} />
			<div className="dialog-body">
				<Banner kind="warn">
					<TriangleAlert className="lucide" />
					<span>Skyline rewrites the routers in this file when you change domains, redirects or password protection, so edits to those routers can be lost. Add your own middlewares instead.</span>
				</Banner>
				<div className="rws-ed-yaml">
					{q.isLoading ? <div className="skeleton" style={{ height: 360 }} /> : <CodeEditor lang="yaml" value={value} onChange={setText} label={file} />}
				</div>
				{q.error ? (
					<p className="rws-ed-err"><CircleAlert className="lucide" />{q.error.message}</p>
				) : !q.isLoading && !q.data && text === null ? (
					<p className="rws-ed-help">No file yet: Skyline writes it when the service gets its first domain.</p>
				) : error ? (
					<p className="rws-ed-err"><CircleAlert className="lucide" />{error} Fix it to save.</p>
				) : (
					<p className="rws-ed-ok"><CircleCheckBig className="lucide" />Valid YAML</p>
				)}
			</div>
			<div className="dialog-foot">
				<span className="muted grow" style={{ fontSize: 14 }}>Saved straight to Traefik, no deploy needed.</span>
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!!error || text === null || save.isPending} onClick={() => void submit()}>{save.isPending ? "Saving…" : "Save File"}</button>
			</div>
		</Dialog>
	);
}

function PrivateNetworking() {
	const x = useSettings();
	const { s, d } = x;
	const copy = useCopy();
	const services = api.compose.loadServices.useQuery({ composeId: s.id, type: "cache" }, { enabled: s.type === "compose", retry: false, staleTime: 60_000 });
	const names = (services.data as string[] | undefined) ?? [];
	const port = DB_PORT[s.type];
	return (
		<div className="rws-priv">
			<CircleCheck className="lucide" />
			<div style={{ minWidth: 0 }}>
				<div className="h">
					<span>{d.appName}</span>
					<span className="rws-chip"><Globe className="lucide" />IPv4</span>
					{port && <span className="rws-chip mono">:{port}</span>}
				</div>
				<div className="s">
					Ready to talk privately
					{names.length > 0 && (
						<>
							{" · "}
							<span className="p">You can also simply call me</span>{" "}
							{names.map((n) => <span key={n} className="rws-chip mono" style={{ marginRight: 4 }}>{n}</span>)}
						</>
					)}
				</div>
			</div>
			<button
				type="button"
				className="rws-ibtn edit"
				aria-label="Copy private hostname"
				onClick={() => {
					void copy(port ? `${d.appName}:${port}` : d.appName);
					toast.success("Private hostname copied");
				}}
			>
				<Copy className="lucide" />
			</button>
		</div>
	);
}

function dbUrl(type: ServiceType, d: Record<string, any>, host: string, port: number | string, pass: string) {
	switch (type) {
		case "postgres":
			return `postgresql://${d.databaseUser}:${pass}@${host}:${port}/${d.databaseName}`;
		case "mysql":
			return `mysql://${d.databaseUser}:${pass}@${host}:${port}/${d.databaseName}`;
		case "mariadb":
			return `mariadb://${d.databaseUser}:${pass}@${host}:${port}/${d.databaseName}`;
		case "mongo":
			return `mongodb://${d.databaseUser}:${pass}@${host}:${port}`;
		case "redis":
			return `redis://default:${pass}@${host}:${port}`;
		default:
			return `http://${d.databaseUser}:${pass}@${host}:${port}`;
	}
}

function dbShellCmd(type: ServiceType, d: Record<string, any>) {
	switch (type) {
		case "postgres":
			return `psql -U ${d.databaseUser} -d ${d.databaseName}`;
		case "mysql":
		case "mariadb":
			return `${type === "mysql" ? "mysql" : "mariadb"} -u ${d.databaseUser} -p ${d.databaseName}`;
		case "mongo":
			return `mongosh -u ${d.databaseUser} -p`;
		case "redis":
			return "redis-cli";
		default:
			return "sh";
	}
}

function PublicAccess() {
	const x = useSettings();
	const { s, d } = x;
	const copy = useCopy();
	const ipQ = api.settings.getIp.useQuery(undefined, { staleTime: 300_000 });
	const ip = (d.server?.ipAddress as string | undefined) || ipQ.data || "";
	const real = (d.externalPort as number | null) ?? null;
	const port = x.draft<number | null>("Public Access", real);
	const staged = x.staged("Public Access");
	const [adding, setAdding] = useState(false);
	const [val, setVal] = useState("");
	const [reveal, setReveal] = useState(false);
	const portInput = useFocusOnMount<HTMLInputElement>(adding);
	const save = (p: number | null) => {
		setAdding(false);
		if (p === real) return x.unstage("Public Access");
		x.stageSet({
			name: "Public Access",
			from: real ? String(real) : "private",
			to: p ? `${ip}:${p}` : "private",
			value: p,
			redeploy: false,
			apply: () =>
				s.type === "libsql"
					? x.c.libsql.saveExternalPorts.mutate({ libsqlId: s.id, externalPort: p, externalGRPCPort: d.externalGRPCPort ?? null, externalAdminPort: d.externalAdminPort ?? null })
					: (x.c as unknown as Record<string, { saveExternalPort: { mutate: (i: unknown) => Promise<unknown> } }>)[s.type]!.saveExternalPort.mutate({ [idKeyOf(s.type)]: s.id, externalPort: p }),
		});
	};
	const submit = () => {
		const p = Number.parseInt(val, 10);
		if (p > 0 && p < 65536) save(p);
	};
	const shell = `ssh ${(d.server?.username as string | undefined) ?? "root"}@${ip || "<server-ip>"} -t "docker exec -it \\$(docker ps -qf name=${d.appName} | head -n1) ${dbShellCmd(s.type, d)}"`;
	return (
		<>
			<div className="rws-warnbox">
				<div className="red"><TriangleAlert className="lucide" />Anyone with the string can connect, use a strong password and SSL.</div>
				<div><Info className="lucide" />The port is published on the server&apos;s public IP, outside Traefik.</div>
			</div>
			{!ip && <div className="rws-banner warn"><TriangleAlert className="lucide" />Set the server IP in the web server settings to build the public URL.</div>}
			{port ? (
				<div className={cx("rws-box rws-dom", staged && "staged")}>
					<span className="lead"><Globe className="lucide" /></span>
					<span className="main">
						<span className="l1 mono" style={{ fontSize: 14 }}>{dbUrl(s.type, d, ip || "<server-ip>", port, reveal ? (d.databasePassword ?? "") : "••••••••")}</span>
						<span className="l2">{staged ? "Will be exposed on deploy" : `Public port ${port} → ${DB_PORT[s.type] ?? ""}`}</span>
					</span>
					<button type="button" className="rws-ibtn" aria-label={reveal ? "Hide password" : "Show password"} onClick={() => setReveal((r) => !r)}>
						{reveal ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
					</button>
					<button
						type="button"
						className="rws-ibtn"
						aria-label="Copy connection URL"
						onClick={() => {
							void copy(dbUrl(s.type, d, ip, port, d.databasePassword ?? ""));
							toast.success("Connection URL copied");
						}}
					>
						<Copy className="lucide" />
					</button>
					<button type="button" className="rws-ibtn" aria-label="Remove public access" onClick={() => save(null)}><Trash2 className="lucide" /></button>
				</div>
			) : staged ? (
				<div className="rws-box rws-dom removed">
					<span className="lead"><Globe className="lucide" /></span>
					<span className="main"><span className="l1">{ip}:{real}</span><span className="l2">Public access will be removed</span></span>
					<button type="button" className="rws-ibtn" aria-label="Undo" onClick={() => x.unstage("Public Access")}><Undo2 className="lucide" /></button>
				</div>
			) : null}
			<h3 className="rws-h3">Connect without exposing the database</h3>
			<div className="rws-tunnel">
				<SquareTerminal className="lucide" />
				<div style={{ minWidth: 0, flex: 1 }}>
					<div className="t">From your machine</div>
					<div className="s">Opens a database shell over SSH, with no public port needed.</div>
					<div className="rws-val" style={{ marginTop: 12 }}>
						<span title={shell}>{shell}</span>
						<button
							type="button"
							className="rws-ibtn"
							aria-label="Copy Code"
							onClick={() => {
								void copy(shell);
								toast.success("Command copied");
							}}
						>
							<Copy className="lucide" />
						</button>
					</div>
				</div>
			</div>
			{!port && !staged &&
				(adding ? (
					<div className="rws-form">
						<input
							ref={portInput}
							className="rws-input"
							value={val}
							placeholder={`Public port (e.g. ${DB_PORT[s.type] ?? 5432})`}
							inputMode="numeric"
							aria-label="Public port"
							onChange={(e) => setVal(e.target.value.replace(/\D/g, ""))}
							onKeyDown={(e) => {
								if (e.key === "Enter") submit();
								if (e.key === "Escape") setAdding(false);
							}}
						/>
						<button type="button" className="rws-btn pri" onClick={submit}>Expose</button>
						<button type="button" className="rws-btn ghost" aria-label="Cancel" onClick={() => setAdding(false)}><X className="lucide" /></button>
					</div>
				) : (
					<button type="button" className="rws-btn red" onClick={() => setAdding(true)}><ShieldAlert className="lucide" />Add Public Access</button>
				))}
		</>
	);
}
