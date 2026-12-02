import { useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogHead } from "@/components/rw/ui";
import { authClient } from "@/lib/auth-client";
import { api } from "@/utils/api";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const switchWorkspace = async (organizationId: string) => {
	await authClient.organization.setActive({ organizationId });
	window.location.assign("/dashboard");
};

export function NewWorkspaceDialog({ onClose }: { onClose: () => void }) {
	const create = api.organization.create.useMutation();
	const [name, setName] = useState("");
	const submit = async () => {
		if (!name.trim()) return;
		try {
			const org = (await create.mutateAsync({ name: name.trim() })) as { id?: string } | undefined;
			toast.success(`${name.trim()} created`);
			if (org?.id) await switchWorkspace(org.id);
			else onClose();
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title="New workspace" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>A workspace has its own projects, people, Git providers and settings. You can switch between workspaces from this menu.</p>
				<label className="rwx-field">
					<span className="field-label">Name</span>
					<input className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
				</label>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!name.trim() || create.isPending} onClick={() => void submit()}>Create workspace</button>
			</div>
		</Dialog>
	);
}

export function DeleteWorkspaceDialog({ org, fallbackId, onClose }: { org: { id: string; name: string }; fallbackId: string; onClose: () => void }) {
	const remove = api.organization.delete.useMutation();
	const [typed, setTyped] = useState("");
	const submit = async () => {
		try {
			await remove.mutateAsync({ organizationId: org.id });
			toast.success(`${org.name} deleted`);
			await switchWorkspace(fallbackId);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title={`Delete ${org.name}`} danger onClose={onClose} />
			<div className="dialog-body">
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>This deletes the workspace with all its projects, services and settings. It cannot be undone.</p>
				<label className="rwx-field">
					<span className="field-label">Type <b>{org.name}</b> to confirm</span>
					<input className="input sm" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus />
				</label>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn danger" disabled={typed !== org.name || remove.isPending} onClick={() => void submit()}>Delete workspace</button>
			</div>
		</Dialog>
	);
}
