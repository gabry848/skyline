import { useState } from "react";
import { Dialog, DialogHead } from "../../../ui";
import { useStageDelete } from "../../staged";
import { ICO, type SecDef, useFocusOnMount, useSettings } from "./kit";

export function dangerSection(): SecDef {
	return {
		id: "danger",
		title: "Danger",
		icon: ICO.danger,
		red: true,
		noH1: true,
		sets: [
			{
				id: "delete",
				title: "Delete Service",
				descNode: (
					<>
						Deleting this service will <b>permanently delete</b> all its deployments and remove it from <b>this environment</b>. This cannot be undone.
					</>
				),
				desc: "Deleting this service will permanently delete all its deployments and remove it from this environment.",
				k: "delete remove service danger",
				body: <DeleteService />,
			},
		],
	};
}

function DeleteService() {
	const x = useSettings();
	const stageDelete = useStageDelete();
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const [vols, setVols] = useState(false);
	const confirmRef = useFocusOnMount<HTMLInputElement>(open, 80);
	const ok = typed.trim() === x.s.name;
	const close = () => {
		setOpen(false);
		setTyped("");
	};
	// Confirming only stages the deletion (Railway's flow): the service is deleted when the staged changes are deployed.
	const run = () => {
		if (!ok) return;
		stageDelete(x.s, vols);
		close();
	};
	return (
		<>
			<button type="button" className="rws-btn del" onClick={() => setOpen(true)}>Delete service</button>
			<Dialog open={open} onClose={close}>
				<DialogHead title="Delete Service" danger onClose={close} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: "0 0 16px" }}>
						You are <span style={{ color: "var(--red-text)" }}>deleting</span> the service <span style={{ color: "var(--fg)" }}>{x.s.name}</span> from this environment.
					</p>
					<label className="field-label" htmlFor="rws-del-confirm">
						Type <b className="mono" style={{ color: "var(--fg)" }}>{x.s.name}</b> to confirm
					</label>
					<input
						id="rws-del-confirm"
						className="input sm"
						placeholder={x.s.name}
						autoComplete="off"
						ref={confirmRef}
						value={typed}
						onChange={(e) => setTyped(e.target.value)}
						onKeyDown={(e) => e.key === "Enter" && run()}
					/>
					{x.s.type === "compose" && (
						<label className="rws-check">
							<input type="checkbox" checked={vols} onChange={(e) => setVols(e.target.checked)} />
							Also delete the stack&apos;s named volumes
						</label>
					)}
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={close}>Cancel</button>
					<button type="button" className="btn danger" disabled={!ok} style={{ opacity: ok ? 1 : 0.5 }} onClick={run}>
						Delete
					</button>
				</div>
			</Dialog>
		</>
	);
}
