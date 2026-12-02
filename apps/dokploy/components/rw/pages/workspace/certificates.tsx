import { BadgeCheck, CircleAlert, Copy, EllipsisVertical, FileBadge, Globe, KeyRound, OctagonX, Pencil, ShieldCheck, Trash2, TriangleAlert, Upload } from "lucide-react";
import { type ChangeEvent, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { Dialog, DialogHead, Menu, useCopy } from "@/components/rw/ui";
import { api, type RouterOutputs } from "@/utils/api";
import { LoadingRows } from "./common";

export type CertRow = RouterOutputs["rw"]["certificates"][number];
type Info = CertRow["info"];
type OkInfo = Extract<Info, { ok: true }>;

const DAY = 86_400_000;
const daysLeft = (iso: string) => Math.floor((Date.parse(iso) - Date.now()) / DAY);
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/* A wildcard covers exactly one label: *.example.com covers a.example.com, not a.b.example.com. */
export function covers(name: string, host: string) {
	const n = name.toLowerCase();
	const h = host.toLowerCase();
	if (n === h) return true;
	if (!n.startsWith("*.")) return false;
	const dot = h.indexOf(".");
	return dot > 0 && h.slice(dot + 1) === n.slice(2);
}

/* The uploaded certificate Traefik would pick for a host: the one covering it that expires last. */
export function certFor(certs: CertRow[] | undefined, host: string) {
	return (certs ?? [])
		.filter((c): c is CertRow & { info: OkInfo } => c.info.ok && c.info.names.some((n) => covers(n, host)))
		.sort((a, b) => Date.parse(b.info.validTo) - Date.parse(a.info.validTo))[0];
}

type Health = { cls: "" | "warn" | "bad"; text: string };
function health(info: OkInfo): Health {
	const d = daysLeft(info.validTo);
	if (d < 0) return { cls: "bad", text: `Expired ${-d} day${d === -1 ? "" : "s"} ago` };
	if (d <= 30) return { cls: "warn", text: `Expires in ${d} day${d === 1 ? "" : "s"}` };
	return { cls: "", text: `Valid · ${d} days` };
}

/* The line on a domain card saying which certificate serves it. */
export function CertLine({ host, https, certs }: { host: string; https: boolean; certs: CertRow[] | undefined }) {
	if (!https) return null;
	const c = certFor(certs, host);
	if (!c) return <div className="rwws-cert"><ShieldCheck className="lucide" /><span>Let&apos;s Encrypt</span></div>;
	const h = health(c.info);
	const tail = h.cls === "bad" ? ` · expired ${fmtDay(c.info.validTo)}` : h.cls === "warn" ? ` · ${h.text.toLowerCase()}` : "";
	return (
		<div className={cx("rwws-cert", h.cls)}>
			{h.cls === "bad" ? <CircleAlert className="lucide" /> : <FileBadge className="lucide" />}
			<span>Uploaded · {c.name}{tail}</span>
		</div>
	);
}

const INTERNAL = /\.(internal|local|lan|home|localhost|test|corp)$|^\d+\.\d+\.\d+\.\d+$/;

export function CertificatesSection({ hosts }: { hosts: string[] }) {
	const q = api.rw.certificates.useQuery();
	const [upload, setUpload] = useState<{ replace?: CertRow } | null>(null);
	const [rename, setRename] = useState<CertRow | null>(null);
	const [del, setDel] = useState<CertRow | null>(null);
	const rows = q.data ?? [];
	return (
		<section className="rwws-sec" id="certificates">
			<div className="rwws-cert-head">
				<div>
					<h2 className="rwws-h2 sm">Certificates</h2>
					<p className="rwws-desc">
						Skyline gets Let&apos;s Encrypt certificates on its own. Upload one when Let&apos;s Encrypt can&apos;t issue it: internal names, a
						wildcard from your own provider, a company CA. Traefik serves it to every domain it covers.
					</p>
				</div>
				<button type="button" className="btn" onClick={() => setUpload({})}><Upload className="lucide" />Upload Certificate</button>
			</div>
			{q.isLoading ? (
				<div style={{ marginTop: 20 }}><LoadingRows n={2} h={64} /></div>
			) : q.error ? (
				<p className="rwws-err">{q.error.message}</p>
			) : !rows.length ? (
				<div className="rwws-tk-empty rwws-cert-empty">
					<FileBadge className="lucide" />
					<h3>No uploaded certificates</h3>
					<p>Every HTTPS domain uses a Let&apos;s Encrypt certificate.</p>
				</div>
			) : (
				<div className="mch-list">
					{rows.map((c) => (
						<CertItem key={c.certificateId} c={c} hosts={hosts} onReplace={() => setUpload({ replace: c })} onRename={() => setRename(c)} onDelete={() => setDel(c)} />
					))}
				</div>
			)}
			{upload && <UploadDialog replace={upload.replace} hosts={hosts} onClose={() => setUpload(null)} onDone={() => void q.refetch()} />}
			{rename && <RenameDialog c={rename} onClose={() => setRename(null)} onDone={() => void q.refetch()} />}
			{del && <DeleteDialog c={del} hosts={hosts} onClose={() => setDel(null)} onDone={() => void q.refetch()} />}
		</section>
	);
}

function CertItem({ c, hosts, onReplace, onRename, onDelete }: { c: CertRow; hosts: string[]; onReplace: () => void; onRename: () => void; onDelete: () => void }) {
	const copy = useCopy();
	const info = c.info;
	const used = info.ok ? hosts.filter((h) => info.names.some((n) => covers(n, h))) : [];
	const deeper = info.ok
		? [...new Set(info.names.filter((n) => n.startsWith("*.")).flatMap((n) => hosts.filter((h) => h.endsWith(n.slice(1)) && !covers(n, h)).map((h) => `*.${h.split(".").slice(1).join(".")}`)))]
		: [];
	const h = info.ok ? health(info) : null;
	return (
		<div className="mch-row rwws-crt">
			<span className="mch-ico"><FileBadge className="lucide" /></span>
			<span className="mch-main">
				<span className="n">
					{c.name}
					{info.ok && info.names.some((n) => n.startsWith("*.")) && <span className="mch-role">Wildcard</span>}
					{info.ok && info.selfSigned && <span className="mch-role">Self-signed</span>}
				</span>
				<span className="d">{info.ok ? `${info.names.join(", ")} · ${info.issuer ?? "unknown issuer"} · until ${fmtDay(info.validTo)}` : info.error}</span>
			</span>
			<span className="rwws-crt-right">
				{h ? <span className={cx("rwws-crt-st", h.cls)}><span className="dot" />{h.text}</span> : <span className="rwws-crt-st bad"><span className="dot" />Unreadable</span>}
				<Menu label="Certificate actions" triggerClassName="icon-btn" align="right" width={230} trigger={<EllipsisVertical className="lucide" />}>
					<button type="button" className="mi" onClick={onReplace}><Upload className="lucide" />Replace…</button>
					<button type="button" className="mi" onClick={onRename}><Pencil className="lucide" />Rename</button>
					<button type="button" className="mi" onClick={() => { void copy(c.pem); toast.success("Certificate copied"); }}><Copy className="lucide" />Copy certificate (PEM)</button>
					<div className="msep" />
					<button type="button" className="mi danger" onClick={onDelete}><Trash2 className="lucide" />Delete</button>
				</Menu>
			</span>
			{info.ok && (
				<div className="rwws-crt-uses">
					{used.length ? (
						<>Used by {used.map((u) => <span key={u} className="rws-chip mono">{u}</span>)}</>
					) : (
						<span>No domain of your services uses it yet.</span>
					)}
					{deeper.length > 0 && <span>· not {deeper.join(", ")}: a wildcard covers one level</span>}
					{h?.cls === "bad" && <span>· browsers reject it: replace it, or delete it to go back to Let&apos;s Encrypt</span>}
				</div>
			)}
		</div>
	);
}

function usePemFile(set: (v: string) => void) {
	const ref = useRef<HTMLInputElement>(null);
	const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
		const f = e.target.files?.[0];
		e.target.value = "";
		if (f) set(await f.text());
	};
	return {
		pick: () => ref.current?.click(),
		input: <input ref={ref} type="file" hidden accept=".pem,.crt,.cer,.key,.txt" onChange={(e) => void onFile(e)} />,
	};
}

function UploadDialog({ replace, hosts, onClose, onDone }: { replace?: CertRow; hosts: string[]; onClose: () => void; onDone: () => void }) {
	const id = useId();
	const [name, setName] = useState(replace?.name ?? "");
	const [cert, setCert] = useState("");
	const [key, setKey] = useState("");
	const inspect = api.rw.inspectCertificate.useMutation();
	const org = api.organization.active.useQuery(undefined, { staleTime: 60_000 });
	const create = api.certificates.create.useMutation();
	const update = api.certificates.update.useMutation();
	const certFile = usePemFile(setCert);
	const keyFile = usePemFile(setKey);
	const { mutate } = inspect;
	useEffect(() => {
		if (!cert.trim()) return;
		const t = setTimeout(() => mutate({ certificateData: cert, privateKey: key.trim() || undefined }), 350);
		return () => clearTimeout(t);
	}, [cert, key, mutate]);
	const res = cert.trim() ? inspect.data : undefined;
	const info = res?.info;
	const used = info?.ok ? hosts.filter((h) => info.names.some((n) => covers(n, h))) : [];
	const busy = create.isPending || update.isPending;
	const ok = !!name.trim() && !!info?.ok && res?.key.matches === true && !busy;
	const submit = async () => {
		try {
			if (replace) await update.mutateAsync({ certificateId: replace.certificateId, name: name.trim(), certificateData: cert, privateKey: key });
			// The schema asks for organizationId, but the engine stores the session's organization anyway.
			else await create.mutateAsync({ name: name.trim(), certificateData: cert, privateKey: key, autoRenew: false, organizationId: org.data?.id ?? "" });
			toast.success(replace ? `${name.trim()} replaced` : `${name.trim()} uploaded`);
			onDone();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={replace ? `Replace ${replace.name}` : "Upload Certificate"} onClose={onClose} />
			<div className="dialog-body rwws-crt-dlg">
				<label className="field-label" htmlFor={`${id}-name`}>Name</label>
				<input id={`${id}-name`} className="input sm" value={name} placeholder="lab-internal" autoComplete="off" onChange={(e) => setName(e.target.value)} style={{ marginBottom: 16 }} />
				<div className="rwws-pem-head">
					<label className="field-label" htmlFor={`${id}-cert`}>Certificate (PEM, with the chain)</label>
					<button type="button" className="btn sm" onClick={certFile.pick}><Upload className="lucide" />Choose file</button>
					{certFile.input}
				</div>
				<textarea id={`${id}-cert`} className="rws-textarea rwws-pem" spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" value={cert} onChange={(e) => setCert(e.target.value)} />
				<div className="rwws-pem-head" style={{ marginTop: 16 }}>
					<label className="field-label" htmlFor={`${id}-key`}>Private key (PEM, not encrypted)</label>
					<button type="button" className="btn sm" onClick={keyFile.pick}><Upload className="lucide" />Choose file</button>
					{keyFile.input}
				</div>
				<textarea id={`${id}-key`} className={cx("rws-textarea rwws-pem", res?.key.error && "bad")} spellCheck={false} placeholder="-----BEGIN PRIVATE KEY-----" value={key} onChange={(e) => setKey(e.target.value)} />
				{info && (
					<div className="rwws-crt-prev">
						{info.ok ? (
							<div><BadgeCheck className="lucide" /><span>Covers <span className="mono">{info.names.join(", ")}</span> · issued by {info.issuer ?? "unknown"} · valid until {fmtDay(info.validTo)}</span></div>
						) : (
							<div className="bad"><OctagonX className="lucide" /><span>{info.error}</span></div>
						)}
						{info.ok && daysLeft(info.validTo) < 0 && <div className="bad"><OctagonX className="lucide" /><span>This certificate expired on {fmtDay(info.validTo)}.</span></div>}
						{res?.key.matches === true && <div><KeyRound className="lucide" /><span>Private key matches the certificate{info.ok && info.key ? ` (${info.key})` : ""}</span></div>}
						{res?.key.error && <div className="bad"><OctagonX className="lucide" /><span>{res.key.error}</span></div>}
						{info.ok && info.chain === 1 && !info.selfSigned && <div className="warn"><TriangleAlert className="lucide" /><span>The file has no intermediate certificate. If your CA uses one, paste it after the certificate, or some clients won&apos;t trust it.</span></div>}
						{info.ok && (
							<div><Globe className="lucide" /><span>{used.length ? <>Traefik will serve it to {used.map((u, i) => <span key={u}>{i ? ", " : ""}<span className="mono">{u}</span></span>)} instead of Let&apos;s Encrypt.</> : "No domain of your services matches it yet."}</span></div>
						)}
					</div>
				)}
				<p className="rwws-crt-foot">Kept on this VM: in Skyline&apos;s database and as files under <span className="mono">/etc/dokploy/traefik/dynamic/certificates</span>. Traefik loads it without a restart.</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!ok} onClick={() => void submit()}>{busy ? "Saving…" : replace ? "Replace Certificate" : "Upload Certificate"}</button>
			</div>
		</Dialog>
	);
}

function RenameDialog({ c, onClose, onDone }: { c: CertRow; onClose: () => void; onDone: () => void }) {
	const id = useId();
	const [name, setName] = useState(c.name);
	const update = api.certificates.update.useMutation();
	const save = async () => {
		try {
			await update.mutateAsync({ certificateId: c.certificateId, name: name.trim() });
			onDone();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={`Rename ${c.name}`} onClose={onClose} />
			<div className="dialog-body">
				<label className="field-label" htmlFor={`${id}-name`}>Name</label>
				<input id={`${id}-name`} className="input sm" value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && void save()} />
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!name.trim() || name.trim() === c.name || update.isPending} onClick={() => void save()}>Rename</button>
			</div>
		</Dialog>
	);
}

function DeleteDialog({ c, hosts, onClose, onDone }: { c: CertRow; hosts: string[]; onClose: () => void; onDone: () => void }) {
	const remove = api.certificates.remove.useMutation();
	const info = c.info;
	const used = info.ok ? hosts.filter((h) => info.names.some((n) => covers(n, h))) : [];
	const internal = used.filter((h) => INTERNAL.test(h));
	const go = async () => {
		try {
			await remove.mutateAsync({ certificateId: c.certificateId });
			toast.success(`${c.name} deleted`);
			onDone();
			onClose();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={`Delete ${c.name}?`} onClose={onClose} danger />
			<div className="dialog-body">
				<p className="rwws-crt-p">{used.length ? "Traefik stops serving it right away. These domains use it:" : "Traefik stops serving it right away. No domain of your services uses it."}</p>
				{used.length > 0 && (
					<ul className="rwws-crt-list">
						{used.map((u) => <li key={u}><ShieldCheck className="lucide" />{u}</li>)}
					</ul>
				)}
				{internal.length > 0 ? (
					<div className="rwsv-note"><TriangleAlert className="lucide" /><span>Let&apos;s Encrypt can&apos;t issue certificates for {internal.join(", ")}, so {internal.length === 1 ? "it" : "they"} will show a certificate error until you upload a new one.</span></div>
				) : used.length > 0 ? (
					<p className="rwws-crt-foot">They go back to Let&apos;s Encrypt, which needs their DNS to point to this server.</p>
				) : null}
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn danger" disabled={remove.isPending} onClick={() => void go()}>{remove.isPending ? "Deleting…" : "Delete Certificate"}</button>
			</div>
		</Dialog>
	);
}
