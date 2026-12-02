import { Copy, Eye, EyeOff, Key } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ago, cx } from "@/components/rw/lib";
import { Dialog, DialogHead, useCopy } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { useAct } from "../workspace/common";
import { AccountTitle, Select } from "./layout";

const EXPIRY: [string, string][] = [
	["0", "Never expires"],
	["7", "7 days"],
	["30", "30 days"],
	["90", "90 days"],
	["365", "1 year"],
];

export function AccountTokensPage() {
	const utils = api.useUtils();
	const { data: orgs } = api.organization.all.useQuery();
	const { data: active } = api.organization.active.useQuery();
	const tokens = api.rw.apiTokens.useQuery({ scope: "mine" });
	const create = api.user.createApiKey.useMutation();
	const del = api.user.deleteApiKey.useMutation();
	const act = useAct();
	const copy = useCopy();
	const [name, setName] = useState("");
	const [org, setOrg] = useState("");
	const [days, setDays] = useState("0");
	const [created, setCreated] = useState<string | null>(null);
	const [reveal, setReveal] = useState(false);
	useEffect(() => {
		if (!org && active?.id) setOrg(active.id);
	}, [active?.id, org]);

	const refresh = () => Promise.all([utils.rw.apiTokens.invalidate(), utils.user.get.invalidate()]);
	const submit = async () => {
		const r = await act(() =>
			create.mutateAsync({ name: name.trim(), metadata: { organizationId: org }, expiresIn: Number(days) ? Number(days) * 86400 : undefined }),
		);
		if (!r) return;
		setName("");
		setReveal(false);
		setCreated(r.key);
		await refresh();
	};
	const list = tokens.data ?? [];
	const orgOptions: [string, string][] = (orgs ?? []).map((o) => [o.id, o.name]);

	return (
		<>
			<AccountTitle>Tokens</AccountTitle>
			<div className="rwac-w768">
				<section className="rwac-sec">
					<h2 className="rwac-h2">New Token</h2>
					<form className="rwac-tok-form" onSubmit={(e) => { e.preventDefault(); if (name.trim() && org) submit(); }}>
						<div><label className="rwac-flabel" htmlFor="t-name">Name</label><input className="input" id="t-name" placeholder="API Token" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></div>
						<div><label className="rwac-flabel" htmlFor="t-ws">Workspace</label><Select label="Workspace" value={org} onChange={setOrg} options={orgOptions} /></div>
						<button type="submit" className={cx("btn rwac-f16", name.trim() ? "primary" : "rwac-pout")} disabled={!name.trim() || !org || create.isPending}>Create</button>
					</form>
					<div className="row" style={{ marginTop: 12, gap: 12 }}>
						<span className="rwac-flabel" style={{ margin: 0 }}>Expiration</span>
						<Select label="Expiration" value={days} onChange={setDays} options={EXPIRY} style={{ width: 200 }} />
					</div>
				</section>

				<section className="rwac-sec">
					<h2 className="rwac-h2">API Tokens</h2>
					<p className="rwac-desc" style={{ marginTop: 24 }}>
						API tokens allow you to programmatically access your account. The API is described at <a className="link" href="/swagger">/swagger</a>.
					</p>
					<div style={{ marginTop: 24 }}>
						{tokens.isLoading ? (
							<div className="skeleton" style={{ height: 64 }} />
						) : list.length ? (
							<div className="rwac-card" style={{ borderRadius: 8 }}>
								{list.map((t) => {
									const expired = t.expiresAt && new Date(t.expiresAt).getTime() < Date.now();
									return (
										<div key={t.id} className="rwac-tok-row">
											<span className="rwac-ico-box sm"><Key className="lucide" /></span>
											<div className="grow">
												<div className="t">{t.name || "Unnamed token"} <span className="mono muted" style={{ fontSize: 12, fontWeight: 400 }}>{t.start ?? ""}…</span></div>
												<div className="s">
													{t.organizationName ?? "No workspace"} · Created {ago(t.createdAt)}
													{t.lastRequest ? ` · Used ${ago(t.lastRequest)}` : ""}
													{t.expiresAt ? (expired ? " · Expired" : ` · Expires ${new Date(t.expiresAt).toLocaleDateString("en-US")}`) : ""}
												</div>
											</div>
											<button type="button" className="btn sm danger-outline" disabled={del.isPending} onClick={() => act(async () => { await del.mutateAsync({ apiKeyId: t.id }); await refresh(); }, "Token revoked")}>Revoke</button>
										</div>
									);
								})}
							</div>
						) : (
							<div className="rwac-empty-dash">You have no tokens yet</div>
						)}
					</div>
				</section>
			</div>

			<Dialog open={!!created} onClose={() => setCreated(null)}>
				<DialogHead title="Token created" onClose={() => setCreated(null)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: "0 0 12px" }}>Copy this token now. For security reasons it will not be shown again.</p>
					<div className="row" style={{ gap: 8 }}>
						<input className="input sm mono" readOnly value={reveal ? (created ?? "") : "•".repeat(40)} onFocus={(e) => reveal && e.target.select()} />
						<button type="button" className="icon-btn" aria-label={reveal ? "Hide token" : "Reveal token"} onClick={() => setReveal((v) => !v)}>{reveal ? <EyeOff className="lucide" /> : <Eye className="lucide" />}</button>
						<button type="button" className="btn" onClick={() => { if (created) copy(created); toast.success("Copied to clipboard"); }}><Copy className="lucide" />Copy</button>
					</div>
					<p className="muted" style={{ margin: "12px 0 0", fontSize: 13 }}>Send it as the <code>x-api-key</code> header.</p>
				</div>
				<div className="dialog-foot"><button type="button" className="btn primary" onClick={() => setCreated(null)}>Done</button></div>
			</Dialog>
		</>
	);
}
