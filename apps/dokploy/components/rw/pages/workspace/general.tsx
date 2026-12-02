import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/rw/shell";
import { api } from "@/utils/api";
import { DeleteWorkspaceDialog } from "./workspace-dialogs";
import { useAct, WsHead } from "./common";

export function GeneralPage() {
	const utils = api.useUtils();
	const { data: org } = api.organization.active.useQuery();
	const { data: orgs } = api.organization.all.useQuery();
	const [deleting, setDeleting] = useState(false);
	const fallback = orgs?.find((o) => o.id !== org?.id);
	const update = api.organization.update.useMutation();
	const act = useAct();
	const [name, setName] = useState("");
	const [logo, setLogo] = useState("");
	useEffect(() => {
		if (!org) return;
		setName(org.name);
		setLogo(org.logo ?? "");
	}, [org]);

	const dirty = !!org && (name.trim() !== org.name || logo.trim() !== (org.logo ?? ""));
	const save = () =>
		org &&
		act(async () => {
			await update.mutateAsync({ organizationId: org.id, name: name.trim(), logo: logo.trim() || undefined });
			await Promise.all([utils.organization.active.invalidate(), utils.organization.all.invalidate()]);
		}, "Workspace profile updated");

	const validLogo = /^https?:\/\/.+/.test(logo.trim());

	return (
		<main className="rwws-wsp rwws-root">
			<WsHead title="General" />

			<section className="rwws-sec" style={{ paddingTop: 48 }}>
				<h2 className="rwws-h2 sm">Workspace Info</h2>
				<form className="rwws-gen-grid" onSubmit={(e) => { e.preventDefault(); if (dirty) save(); }}>
					<div>
						<label className="rwws-label" htmlFor="ws-name">Name</label>
						<input className="input" id="ws-name" placeholder="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
					</div>
					<div>
						<label className="rwws-label" htmlFor="ws-avatar">Avatar URL</label>
						<div className="row" style={{ gap: 12 }}>
							<input className="input" id="ws-avatar" placeholder="https://avatar-url.png" value={logo} onChange={(e) => setLogo(e.target.value)} autoComplete="off" />
							<Avatar size={32} image={validLogo ? logo.trim() : null} initial={(name || "?").slice(0, 1).toUpperCase()} />
						</div>
					</div>
				</form>
				<button type="button" className="btn primary rwws-md" style={{ marginTop: 24 }} disabled={!dirty || !name.trim() || update.isPending} onClick={save}>
					Update Profile
				</button>
			</section>

			<section className="rwws-sec nb">
				{(orgs?.length ?? 0) <= 1 ? (
					<p className="rwws-ban-red">
						<TriangleAlert className="lucide" />
						<span>You cannot delete your last workspace. To delete your account, visit <Link href="/account">Account Settings</Link></span>
					</p>
				) : (
					<div className="rwws-ban-red" style={{ alignItems: "center" }}>
						<TriangleAlert className="lucide" />
						<span style={{ flex: 1 }}>Deleting a workspace removes all of its projects.</span>
						{org && (
							<button type="button" className="btn danger sm" onClick={() => setDeleting(true)}>Delete workspace</button>
						)}
					</div>
				)}
			</section>
		{deleting && org && fallback && <DeleteWorkspaceDialog org={{ id: org.id, name: org.name }} fallbackId={fallback.id} onClose={() => setDeleting(false)} />}
		</main>
	);
}
