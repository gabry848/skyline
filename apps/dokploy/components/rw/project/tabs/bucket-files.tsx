import {
	ArrowUp,
	ChevronRight,
	Download,
	EllipsisVertical,
	File,
	Folder,
	FolderPlus,
	Link2,
	RefreshCw,
	Search,
	Trash2,
	Upload,
	UploadCloud,
} from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, cx } from "../../lib";
import { Dialog, DialogHead, Menu, useCopy } from "../../ui";
import type { TabProps } from ".";

export const fmtBytes = (n: number) => {
	if (n < 1024) return `${n} B`;
	const u = ["KB", "MB", "GB", "TB"];
	let v = n / 1024;
	let i = 0;
	while (v >= 1024 && i < u.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
};

const SERVER_UPLOAD_MAX = 25 * 1024 * 1024;

const toBase64 = (f: Blob) =>
	new Promise<string>((resolve, reject) => {
		const r = new FileReader();
		r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
		r.onerror = () => reject(r.error);
		r.readAsDataURL(f);
	});

type Pending = { key: string; size: number; done: number };

export function BucketFilesTab({ service: s }: TabProps) {
	const [prefix, setPrefix] = useState("");
	const [filter, setFilter] = useState("");
	const [drag, setDrag] = useState(0);
	const [pending, setPending] = useState<Pending[]>([]);
	const [folderOpen, setFolderOpen] = useState(false);
	const [folder, setFolder] = useState("");
	const [confirm, setConfirm] = useState<string[] | null>(null);
	const fileInput = useRef<HTMLInputElement>(null);
	const copy = useCopy();
	const utils = api.useUtils();
	const id = { composeId: s.id };

	const info = api.rw.bucketInfo.useQuery(id);
	const files = api.rw.bucketFiles.useQuery({ ...id, prefix }, { retry: false, refetchInterval: (q) => (q.state.error ? 4000 : false) });
	const usage = api.rw.bucketUsage.useQuery(id, { retry: false, refetchInterval: (q) => (q.state.error ? 6000 : false) });
	const uploadUrl = api.rw.bucketUploadUrl.useMutation();
	const uploadSrv = api.rw.bucketUpload.useMutation();
	const downloadUrl = api.rw.bucketDownloadUrl.useMutation();
	const del = api.rw.bucketDelete.useMutation();

	const refresh = async () => {
		await Promise.all([utils.rw.bucketFiles.invalidate(), utils.rw.bucketUsage.invalidate()]);
	};

	const putOne = async (key: string, body: Blob, contentType: string) => {
		const track = (done: number) => setPending((p) => p.map((x) => (x.key === key ? { ...x, done } : x)));
		try {
			const { url } = await uploadUrl.mutateAsync({ ...id, key, contentType: contentType || undefined });
			// XHR rather than fetch: upload progress events
			await new Promise<void>((resolve, reject) => {
				const xhr = new XMLHttpRequest();
				xhr.open("PUT", url);
				if (contentType) xhr.setRequestHeader("content-type", contentType);
				xhr.upload.onprogress = (e) => e.lengthComputable && track(e.loaded);
				xhr.onload = () => (xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status})`)));
				xhr.onerror = () => reject(new Error("The bucket endpoint is not reachable from this browser"));
				xhr.send(body);
			});
		} catch (e) {
			if (body.size > SERVER_UPLOAD_MAX) throw e;
			await uploadSrv.mutateAsync({ ...id, key, contentBase64: await toBase64(body), contentType: contentType || undefined });
		}
		track(body.size);
	};

	const upload = async (list: FileList | File[] | null) => {
		const fs = Array.from(list ?? []);
		if (!fs.length) return;
		const items = fs.map((f) => ({ f, key: `${prefix}${(f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name}` }));
		setPending((p) => [...p, ...items.map(({ f, key }) => ({ key, size: f.size, done: 0 }))]);
		let ok = 0;
		for (const { f, key } of items) {
			try {
				await putOne(key, f, f.type);
				ok++;
			} catch (e) {
				toast.error(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		setPending((p) => p.filter((x) => !items.some((i) => i.key === x.key)));
		if (ok) toast.success(ok === 1 ? `Uploaded ${items[0]!.f.name}` : `Uploaded ${ok} files`);
		await refresh();
	};

	const createFolder = async () => {
		const name = folder.trim().replace(/^\/+|\/+$/g, "");
		if (!name) return;
		try {
			await putOne(`${prefix}${name}/`, new Blob([]), "");
			setFolderOpen(false);
			setFolder("");
			setPrefix(`${prefix}${name}/`);
			await refresh();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	const download = async (key: string) => {
		try {
			const { url } = await downloadUrl.mutateAsync({ ...id, key });
			const a = document.createElement("a");
			a.href = url;
			a.rel = "noreferrer";
			a.click();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	const copyLink = async (key: string) => {
		try {
			const { url } = await downloadUrl.mutateAsync({ ...id, key });
			await copy(url);
			toast.success("Link copied", { description: "Valid for 15 minutes" });
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	const remove = async (keys: string[]) => {
		try {
			const r = await del.mutateAsync({ ...id, keys });
			toast.success(`Deleted ${r.deleted} object${r.deleted === 1 ? "" : "s"}`);
			setConfirm(null);
			await refresh();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	const f = filter.trim().toLowerCase();
	const rel = (k: string) => k.slice(prefix.length);
	const dirs = (files.data?.prefixes ?? []).filter((p) => rel(p).toLowerCase().includes(f));
	const objs = (files.data?.objects ?? []).filter((o) => o.key !== prefix && rel(o.key).toLowerCase().includes(f));
	const parts = prefix.split("/").filter(Boolean);
	const starting = !!files.error && !files.data;
	const bucket = info.data?.bucket ?? s.name;

	return (
		<div
			className="rwx-files"
			onDragEnter={(e) => {
				if (!e.dataTransfer.types.includes("Files")) return;
				e.preventDefault();
				setDrag((d) => d + 1);
			}}
			onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
			onDragLeave={() => setDrag((d) => Math.max(0, d - 1))}
			onDrop={(e) => {
				e.preventDefault();
				setDrag(0);
				void upload(e.dataTransfer.files);
			}}
		>
			<div className="rwx-stats">
				<span><b>{usage.data ? usage.data.objects.toLocaleString("en-US") : "—"}</b> {usage.data?.objects === 1 ? "object" : "objects"}</span>
				<span><b>{usage.data ? fmtBytes(usage.data.bytes) : "—"}</b> stored</span>
				{info.data?.endpoint && <span className="mono" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{info.data.endpoint.replace(/^https?:\/\//, "")}</span>}
			</div>

			<div className="rwx-files-head">
				<nav className="rwx-crumbs" aria-label="Path">
					<button type="button" className={cx(!parts.length && "cur")} onClick={() => setPrefix("")}>{bucket}</button>
					{parts.map((p, i) => (
						<span key={`${i}-${p}`} style={{ display: "contents" }}>
							<ChevronRight className="lucide" />
							<button type="button" className={cx(i === parts.length - 1 && "cur")} onClick={() => setPrefix(`${parts.slice(0, i + 1).join("/")}/`)}>{p}</button>
						</span>
					))}
				</nav>
				<label className="rwx-search">
					<Search className="lucide" />
					<input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter files" />
				</label>
				<button type="button" className="icon-btn" aria-label="Refresh" onClick={() => void refresh()}>
					<RefreshCw className={cx("lucide", files.isFetching && "rwx-spin")} />
				</button>
				<button type="button" className="btn sm" onClick={() => setFolderOpen(true)} disabled={starting}><FolderPlus className="lucide" />New Folder</button>
				<button type="button" className="btn sm primary" onClick={() => fileInput.current?.click()} disabled={starting}><Upload className="lucide" />Upload</button>
				<input ref={fileInput} type="file" multiple hidden onChange={(e) => { void upload(e.target.files); e.target.value = ""; }} />
			</div>

			{starting ? (
				<div className="rwx-empty">
					<span className="ico"><RefreshCw className="lucide rwx-spin" /></span>
					<h3>Bucket is starting</h3>
					<p style={{ margin: 0, maxWidth: 440 }}>{files.error?.message}</p>
				</div>
			) : files.isLoading ? (
				<div className="skeleton" style={{ height: 180 }} />
			) : !dirs.length && !objs.length && !pending.length && !prefix ? (
				<div className="rwx-empty">
					<span className="ico"><UploadCloud className="lucide" /></span>
					<h3>{f ? "No matching files" : "This bucket is empty"}</h3>
					<p style={{ margin: 0 }}>Drag and drop files here, or upload them from your computer.</p>
					<button type="button" className="btn sm" style={{ marginTop: 6 }} onClick={() => fileInput.current?.click()}><Upload className="lucide" />Upload files</button>
				</div>
			) : (
				<div className="rwx-table">
					<div className="rwx-row head"><span>Name</span><span>Size</span><span>Last modified</span><span /></div>
					{prefix && (
						<div className="rwx-row dir up" onClick={() => setPrefix(parts.length > 1 ? `${parts.slice(0, -1).join("/")}/` : "")}>
							<span className="nm"><ArrowUp className="lucide" /><span>..</span></span><span /><span /><span />
						</div>
					)}
					{pending.filter((p) => p.key.startsWith(prefix)).map((p) => (
						<div key={`up-${p.key}`} className="rwx-row">
							<span className="nm"><RefreshCw className="lucide rwx-spin" /><span>{rel(p.key) || p.key}</span></span>
							<span className="sz">{fmtBytes(p.size)}</span>
							<span className="bar"><i style={{ width: `${p.size ? Math.round((p.done / p.size) * 100) : 0}%` }} /></span>
							<span />
						</div>
					))}
					{dirs.map((d) => (
						<div key={d} className="rwx-row dir" onClick={() => setPrefix(d)}>
							<span className="nm"><Folder className="lucide" /><span>{rel(d).replace(/\/$/, "")}</span></span>
							<span className="sz">—</span>
							<span className="dt">—</span>
							<span onClick={(e) => e.stopPropagation()}>
								<Menu label="Folder actions" triggerClassName="icon-btn sm" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
									<button type="button" className="mi danger" onClick={() => setConfirm([d])}><Trash2 className="lucide" />Delete folder</button>
								</Menu>
							</span>
						</div>
					))}
					{objs.map((o) => (
						<div key={o.key} className="rwx-row">
							<span className="nm"><File className="lucide" /><span title={o.key}>{rel(o.key)}</span></span>
							<span className="sz">{fmtBytes(o.size)}</span>
							<span className="dt" title={o.lastModified}>{ago(o.lastModified)}</span>
							<Menu label="File actions" triggerClassName="icon-btn sm" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
								<button type="button" className="mi" onClick={() => void download(o.key)}><Download className="lucide" />Download</button>
								<button type="button" className="mi" onClick={() => void copyLink(o.key)}><Link2 className="lucide" />Copy temporary link</button>
								<div className="msep" />
								<button type="button" className="mi danger" onClick={() => setConfirm([o.key])}><Trash2 className="lucide" />Delete</button>
							</Menu>
						</div>
					))}
					{!dirs.length && !objs.length && !pending.length && (
						<div className="rwx-row"><span className="nm muted">{f ? "No matching files" : "This folder is empty"}</span><span /><span /><span /></div>
					)}
				</div>
			)}

			{drag > 0 && <div className="rwx-drop">Drop files to upload to {bucket}/{prefix}</div>}

			<Dialog open={folderOpen} onClose={() => setFolderOpen(false)}>
				<DialogHead title="New Folder" onClose={() => setFolderOpen(false)} />
				<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void createFolder(); }}>
					<label className="field-label" htmlFor="rwx-folder">Folder name</label>
					<input id="rwx-folder" className="input sm" autoFocus value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="images" />
					<p className="help" style={{ margin: "8px 0 0" }}>Created in <span className="mono">{bucket}/{prefix}</span></p>
				</form>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setFolderOpen(false)}>Cancel</button>
					<button type="button" className="btn primary" disabled={!folder.trim()} onClick={() => void createFolder()}>Create Folder</button>
				</div>
			</Dialog>

			<Dialog open={!!confirm} onClose={() => setConfirm(null)}>
				<DialogHead title={confirm?.[0]?.endsWith("/") ? "Delete folder" : "Delete file"} danger onClose={() => setConfirm(null)} />
				<div className="dialog-body">
					<p style={{ margin: 0 }}>
						<span className="mono">{confirm?.[0]}</span>
						{confirm?.[0]?.endsWith("/") ? " and everything inside it will be permanently deleted." : " will be permanently deleted."}
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setConfirm(null)}>Cancel</button>
					<button type="button" className="btn danger" disabled={del.isPending} onClick={() => confirm && void remove(confirm)}>{del.isPending ? "Deleting…" : "Delete"}</button>
				</div>
			</Dialog>
		</div>
	);
}
