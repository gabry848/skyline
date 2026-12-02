import { Copy, ExternalLink, Globe, Lock, MoreHorizontal, Settings } from "lucide-react";
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { cx, serviceHref } from "@/components/rw/lib";
import { useMe } from "@/components/rw/shell";
import { Menu, Switch, useCopy } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { CertificatesSection, CertLine, certFor } from "./certificates";
import { LoadingRows, useAct, useWorkspaceEnvs, WsHead, type WsEnv } from "./common";

type Use = { e: WsEnv; s: WsEnv["services"][number]; d: WsEnv["services"][number]["domains"][number] };

export function DomainsPage() {
	const router = useRouter();
	const copy = useCopy();
	const me = useMe();
	const { envs, loading } = useWorkspaceEnvs();

	const hosts = useMemo(() => {
		const map = new Map<string, Use[]>();
		for (const e of envs) for (const s of e.services) for (const d of s.domains) {
			const k = d.host.toLowerCase();
			map.set(k, [...(map.get(k) ?? []), { e, s, d }]);
		}
		const generated = (h: string) => /traefik\.me$|sslip\.io$|nip\.io$/.test(h);
		return [...map.entries()].sort(([a], [b]) => Number(generated(a)) - Number(generated(b)) || a.localeCompare(b));
	}, [envs]);

	const href = (u: Use) => serviceHref(u.e.project.projectId, u.s, "settings", { environmentId: u.e.env.environmentId });
	const admin = me.role === "owner" || me.role === "admin";
	const certs = api.rw.certificates.useQuery(undefined, { enabled: admin });
	const hostNames = hosts.map(([h]) => h);

	return (
		<main className="rwws-wsp rwws-root rwws-lg">
			<WsHead title="Domains" t32 />

			<section style={{ paddingTop: 32 }}>
				{loading ? (
					<div style={{ marginTop: 16 }}><LoadingRows n={2} h={133} /></div>
				) : (
					<div className="rwws-dom-grid">
						{hosts.map(([h, uses]) => {
							const https = uses.every((u) => u.d.https);
							const projects = [...new Set(uses.map((u) => u.e.project.name))];
							const envNames = [...new Set(uses.map((u) => u.e.env.name))];
							return (
								<div key={h} className="rwws-dom-card" role="link" tabIndex={0} onClick={(ev) => { if (!(ev.target as HTMLElement).closest("a,button")) router.push(href(uses[0]!)); }}>
									<div className="dn">{https ? <Lock className="lucide" /> : <Globe className="lucide" />}<span>{h}</span></div>
									<div className="more">
										<Menu label="Domain actions" triggerClassName="icon-btn sm" align="right" width={220} trigger={<MoreHorizontal className="lucide" />}>
											<a className="mi" href={`${https ? "https" : "http"}://${h}`} target="_blank" rel="noreferrer"><ExternalLink className="lucide" />Open in browser</a>
											<button type="button" className="mi" onClick={() => { copy(h); toast.success(`Copied ${h}`); }}><Copy className="lucide" />Copy domain</button>
											<a className="mi" href={href(uses[0]!)} onClick={(ev) => { ev.preventDefault(); router.push(href(uses[0]!)); }}><Settings className="lucide" />Service settings</a>
										</Menu>
									</div>
									<div className="svcs">
										{uses.map((u) => (
											<a key={u.d.domainId} href={href(u)} onClick={(ev) => { ev.preventDefault(); router.push(href(u)); }}>
												<b>{u.s.name}</b>
											</a>
										))}
									</div>
									{admin && <CertLine host={h} https={https} certs={certs.data} />}
									<div className="foot">
										<span>{projects.join(", ")} · {envNames.join(", ")}</span>
										<span className={cx("ok", !https && "http")}><span className={cx("dot", https ? "green" : "gray")} />{https ? "HTTPS" : "HTTP"}</span>
									</div>
								</div>
							);
						})}
					</div>
				)}
				{!loading && !hosts.length && <p className="rwws-desc" style={{ marginTop: 16 }}>No service has a domain yet.</p>}
			</section>

			{admin && <CertificatesSection hosts={hostNames} />}
			{admin && <DashboardDomain certs={certs.data} />}
		</main>
	);
}

function DashboardDomain({ certs }: { certs: Parameters<typeof certFor>[0] }) {
	const { data, refetch } = api.settings.getWebServerSettings.useQuery();
	const assign = api.settings.assignDomainServer.useMutation();
	const act = useAct();
	const [host, setHost] = useState("");
	const [https, setHttps] = useState(false);
	const [cert, setCert] = useState<"letsencrypt" | "none" | "custom">("none");
	const [email, setEmail] = useState("");
	useEffect(() => {
		if (!data) return;
		setHost(data.host ?? "");
		setHttps(!!data.https);
		setCert((data.certificateType as "letsencrypt" | "none" | "custom") ?? "none");
		setEmail(data.letsEncryptEmail ?? "");
	}, [data]);
	const dirty = !!data && (host !== (data.host ?? "") || https !== !!data.https || cert !== (data.certificateType ?? "none") || email !== (data.letsEncryptEmail ?? ""));

	return (
		<section className="rwws-sec nb" style={{ paddingTop: 48 }}>
			<h2 className="rwws-h2 sm">Dashboard Domain</h2>
			<div className="rwws-dom-panel">
				<div className="grid">
					<div>
						<label className="rwws-label" htmlFor="dash-host">Domain</label>
						<input id="dash-host" className="input" placeholder="skyline.example.com" value={host} onChange={(e) => setHost(e.target.value)} autoComplete="off" />
					</div>
					<div>
						<label className="rwws-label" htmlFor="dash-email">Let's Encrypt email</label>
						<input id="dash-email" className="input" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} disabled={cert !== "letsencrypt"} autoComplete="off" />
					</div>
					<div>
						<span className="rwws-label">Certificate</span>
						<div className="rwws-seg2">
							{(["none", "letsencrypt", "custom"] as const).map((c) => (
								<button key={c} type="button" className={cx(cert === c && "on")} onClick={() => setCert(c)}>{c === "none" ? "None" : c === "letsencrypt" ? "Let's Encrypt" : "Custom"}</button>
							))}
						</div>
					</div>
					<div>
						<span className="rwws-label">HTTPS</span>
						<label className="rwws-chk" style={{ height: 34 }}><Switch on={https} onChange={setHttps} label="HTTPS" />Redirect to HTTPS</label>
					</div>
				</div>
				<div className="row" style={{ marginTop: 20, gap: 12 }}>
					<button
						type="button"
						className="btn primary"
						disabled={!dirty || assign.isPending}
						onClick={() =>
							act(async () => {
								await assign.mutateAsync({ host: host.trim(), https, certificateType: cert, letsEncryptEmail: cert === "letsencrypt" ? email.trim() : "" });
								await refetch();
							}, "Dashboard domain updated")
						}
					>
						Save Domain
					</button>
					{data?.host && <a className="rwws-ulink muted" href={`${data.https ? "https" : "http"}://${data.host}`} target="_blank" rel="noreferrer">{data.host} ↗</a>}
				</div>
				{data?.host && certFor(certs, data.host) && (
					<p className="rwws-crt-foot">The uploaded certificate <b>{certFor(certs, data.host)!.name}</b> also covers this domain.</p>
				)}
			</div>
		</section>
	);
}
