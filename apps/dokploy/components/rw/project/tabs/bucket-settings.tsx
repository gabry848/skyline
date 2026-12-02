import { Flame, Server } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { BUCKET_IMAGE } from "@/lib/rw-features";
import { api } from "@/utils/api";
import { Dialog, DialogHead, useCopy } from "../../ui";
import { useProject } from "../context";
import type { TabProps } from ".";

export function BucketSettingsTab({ service: s }: TabProps) {
	const { go, refetch } = useProject();
	const info = api.rw.bucketInfo.useQuery({ composeId: s.id });
	const remove = api.compose.delete.useMutation();
	const utils = api.useUtils();
	const copy = useCopy();
	const [open, setOpen] = useState(false);
	const [typed, setTyped] = useState("");
	const name = info.data?.bucket ?? s.name;

	const del = async () => {
		try {
			await remove.mutateAsync({ composeId: s.id, deleteVolumes: true });
			toast.success(`Deleted bucket ${name}`);
			setOpen(false);
			await utils.rw.canvas.invalidate();
			refetch();
			go("");
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div className="tl" style={{ gridTemplateColumns: "1fr" }}>
			<div className="tl-sections">
				<section className="tl-sec" id="endpoint">
					<span className="tl-ico"><Server className="lucide" /></span>
					<h2>Endpoint</h2>
					<div className="setting">
						<h3>S3 API</h3>
						<p className="desc">Public, path-style S3 endpoint served through Traefik.</p>
						<div className="setting-box">
							<span className="mono grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{info.data?.endpoint ?? "No domain"}</span>
							{info.data?.endpoint && (
								<button type="button" className="btn sm" onClick={async () => { await copy(info.data!.endpoint!); toast.success("Endpoint copied"); }}>Copy</button>
							)}
						</div>
					</div>
					<div className="setting">
						<h3>Storage engine</h3>
						<p className="desc">MinIO server running as a compose service with a persistent volume.</p>
						<div className="setting-box"><span className="mono grow">{BUCKET_IMAGE}</span></div>
					</div>
				</section>

				<section className="tl-sec rwx-danger" id="danger">
					<span className="tl-ico danger"><Flame className="lucide" /></span>
					<div className="setting" style={{ marginBottom: 0 }}>
						<h3>Delete Bucket</h3>
						<p className="desc">
							Deleting this bucket will <b>permanently delete</b> all its contents and remove it from <b>this environment</b>. This cannot be undone.
						</p>
						<button type="button" className="btn danger" onClick={() => setOpen(true)}>Delete Bucket</button>
					</div>
				</section>
			</div>

			<Dialog open={open} onClose={() => setOpen(false)}>
				<DialogHead title="Delete bucket" danger onClose={() => setOpen(false)} />
				<div className="dialog-body">
					<p style={{ margin: "0 0 14px" }}>
						This permanently deletes <b>{name}</b>, every object in it and its volume.
					</p>
					<label className="field-label" htmlFor="rwx-del-bucket">Type <span className="mono">{name}</span> to confirm</label>
					<input id="rwx-del-bucket" className="input sm" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
					<button type="button" className="btn danger" disabled={typed !== name || remove.isPending} onClick={() => void del()}>
						{remove.isPending ? "Deleting…" : "Delete Bucket"}
					</button>
				</div>
			</Dialog>
		</div>
	);
}
