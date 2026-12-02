import { KeyRound } from "lucide-react";
import Link from "next/link";
import { ago } from "@/components/rw/lib";
import { api } from "@/utils/api";
import { LoadingRows, useAct, WsHead } from "./common";

export function WorkspaceTokensPage() {
	const { data: org } = api.organization.active.useQuery();
	const tokens = api.rw.apiTokens.useQuery({ scope: "workspace" });
	const del = api.user.deleteApiKey.useMutation();
	const utils = api.useUtils();
	const act = useAct();
	const list = tokens.data ?? [];
	const wsName = org?.name ?? "this workspace";

	return (
		<main className="rwws-wsp rwws-root">
			<WsHead title="Tokens" />
			<section style={{ paddingTop: 48 }} aria-labelledby="wt">
				<h2 className="rwws-h2" id="wt" style={{ fontWeight: 500 }}>Workspace tokens <span className="rwws-cnt">{list.length}</span></h2>
				<p className="rwws-desc" style={{ marginTop: 12 }}>API tokens created by workspace members scoped to {wsName}. Create new tokens from <Link className="rwws-ulink" href="/account/tokens">Account → Tokens</Link>.</p>
				{tokens.isLoading ? (
					<div style={{ marginTop: 24 }}><LoadingRows n={2} h={56} /></div>
				) : list.length ? (
					<div className="list rwws-tk-list">
						{list.map((t) => {
							const owner = `${t.user?.firstName ?? ""} ${t.user?.lastName ?? ""}`.trim() || t.user?.email || "Unknown";
							const expired = t.expiresAt && new Date(t.expiresAt).getTime() < Date.now();
							return (
								<div key={t.id} className="list-row">
									<KeyRound className="lucide" style={{ color: "var(--gray-500)" }} />
									<div className="grow" style={{ minWidth: 0 }}>
										<div className="t">{t.name || "Unnamed token"} <span className="mono muted" style={{ fontSize: 12, fontWeight: 400 }}>{t.start ?? t.prefix ?? ""}…</span></div>
										<div className="s">
											{owner} · Created {ago(t.createdAt)}
											{t.lastRequest ? ` · Last used ${ago(t.lastRequest)}` : " · Never used"}
											{t.expiresAt ? (expired ? " · Expired" : ` · Expires ${new Date(t.expiresAt).toLocaleDateString("en-US")}`) : ""}
										</div>
									</div>
									{t.isMine && (
										<button
											type="button"
											className="btn sm danger-outline"
											disabled={del.isPending}
											onClick={() => act(async () => { await del.mutateAsync({ apiKeyId: t.id }); await utils.rw.apiTokens.invalidate(); await utils.user.get.invalidate(); }, "Token revoked")}
										>
											Revoke
										</button>
									)}
								</div>
							);
						})}
					</div>
				) : (
					<div className="rwws-dash rwws-tk-empty">
						<KeyRound className="lucide" />
						<h3>No workspace tokens</h3>
						<p>There are no API tokens scoped to {wsName}.</p>
						<Link className="rwws-ulink" href="/account/tokens">Create one in Account → Tokens</Link>
					</div>
				)}
				{tokens.isError && <p className="rwws-err">{tokens.error.message}</p>}
			</section>
		</main>
	);
}
