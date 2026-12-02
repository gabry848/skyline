import { ArrowLeft, ArrowUp, ChevronRight, Container, Download, EllipsisVertical, File, FilePlus2, FileText, Folder, Network, RefreshCw, Save, Search, Trash2, TriangleAlert, Upload } from "lucide-react";
import dynamic from "next/dynamic";
import { type ChangeEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { cx } from "@/components/rw/lib";
import { langOf } from "@/components/rw/project/code-editor";
import { Dialog, DialogHead, Menu, Tabs } from "@/components/rw/ui";
import { api } from "@/utils/api";

const CodeEditor = dynamic(() => import("@/components/rw/project/code-editor"), {
	ssr: false,
	loading: () => <div className="skeleton" style={{ height: 360 }} />,
});

type Entry = { name: string; isDirectory: boolean; size?: number | null; modified?: number | null };
type Mount = { Type?: string; Name?: string; Source?: string; Destination?: string };

const join = (dir: string, name: string) => `${dir.replace(/\/$/, "")}/${name}`;
const parentOf = (p: string) => p.replace(/\/[^/]+\/?$/, "") || "/";

export const fmtBytes = (n: number | null | undefined) => {
	if (n === null || n === undefined) return "—";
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

const ago = (ms: number | null | undefined) => {
	if (!ms) return "—";
	const s = Math.max(0, (Date.now() - ms) / 1000);
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.round(s / 60)} min ago`;
	if (s < 86400) return `${Math.round(s / 3600)} hour${Math.round(s / 3600) === 1 ? "" : "s"} ago`;
	const d = Math.round(s / 86400);
	return d < 14 ? `${d} day${d === 1 ? "" : "s"} ago` : d < 60 ? `${Math.round(d / 7)} weeks ago` : `${Math.round(d / 30)} months ago`;
};

function decode(b64: string) {
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	return { bytes, binary: bytes.includes(0), text: new TextDecoder().decode(bytes) };
}

function download(name: string, bytes: Uint8Array<ArrayBuffer>) {
	const url = URL.createObjectURL(new Blob([bytes]));
	const a = document.createElement("a");
	a.href = url;
	a.download = name;
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Crumbs({ path, onGo }: { path: string; onGo: (p: string) => void }) {
	const parts = path.split("/").filter(Boolean);
	return (
		<nav className="rwx-crumbs" aria-label="Path">
			<button type="button" className={cx(!parts.length && "cur")} onClick={() => onGo("/")}>/</button>
			{parts.map((p, i) => (
				<span key={`${i}-${p}`} style={{ display: "contents" }}>
					<ChevronRight className="lucide" />
					<button type="button" className={cx(i === parts.length - 1 && "cur")} onClick={() => onGo(`/${parts.slice(0, i + 1).join("/")}`)}>{p}</button>
				</span>
			))}
		</nav>
	);
}

function FileTable({ path, entries, filter, loading, error, onOpen, onGo, menu }: { path: string; entries: Entry[] | undefined; filter: string; loading: boolean; error?: string; onOpen: (e: Entry) => void; onGo: (p: string) => void; menu?: (e: Entry) => ReactNode }) {
	if (error) return <div className="rwx-empty"><span className="ico"><TriangleAlert className="lucide" /></span><p style={{ margin: 0 }}>{error}</p></div>;
	if (loading && !entries) return <div className="skeleton" style={{ height: 180 }} />;
	const f = filter.trim().toLowerCase();
	const rows = (entries ?? []).filter((e) => !f || e.name.toLowerCase().includes(f));
	return (
		<div className="rwx-table">
			<div className="rwx-row head"><span>Name</span><span>Size</span><span>Last modified</span><span /></div>
			{path !== "/" && (
				<div className="rwx-row dir up" onClick={() => onGo(parentOf(path))}>
					<span className="nm"><ArrowUp className="lucide" /><span>..</span></span><span /><span /><span />
				</div>
			)}
			{rows.map((e) => (
				<div key={e.name} className={cx("rwx-row", e.isDirectory ? "dir" : "rwdk-file")} onClick={(ev) => { if (!(ev.target as HTMLElement).closest("button")) onOpen(e); }}>
					<span className="nm">{e.isDirectory ? <Folder className="lucide" /> : <File className="lucide" />}<span>{e.name}</span></span>
					<span className="sz">{e.isDirectory ? "—" : fmtBytes(e.size)}</span>
					<span className="dt">{ago(e.modified)}</span>
					{!e.isDirectory && menu ? menu(e) : <span />}
				</div>
			))}
			{!rows.length && <div className="rwx-row"><span className="nm muted">{f ? "No matching files" : "This folder is empty"}</span><span /><span /><span /></div>}
		</div>
	);
}

function FileEditor({ containerId, path, isNew, onBack }: { containerId: string; path: string; isNew: boolean; onBack: () => void }) {
	const utils = api.useUtils();
	const q = api.docker.readContainerFile.useQuery({ containerId, path }, { enabled: !isNew, retry: false, refetchOnWindowFocus: false });
	const file = useMemo(() => (q.data ? decode(q.data.content) : null), [q.data]);
	const [text, setText] = useState<string | null>(isNew ? "" : null);
	const [confirmDel, setConfirmDel] = useState(false);
	const write = api.docker.writeContainerFile.useMutation();
	const del = api.docker.deleteContainerFile.useMutation();
	const saved = file?.text ?? "";
	const value = text ?? saved;
	const dirty = isNew || (text !== null && text !== saved);
	const readOnly = !!q.data?.truncated || !!file?.binary;
	const name = path.split("/").pop() ?? path;
	const save = async () => {
		try {
			await write.mutateAsync({ containerId, path, content: value });
			toast.success(`${name} saved`);
			setText(null);
			await Promise.all([utils.docker.readContainerFile.invalidate({ containerId, path }), utils.rw.containerFolder.invalidate()]);
			if (isNew) onBack();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const remove = async () => {
		try {
			await del.mutateAsync({ containerId, path });
			toast.success(`${name} deleted`);
			await utils.rw.containerFolder.invalidate();
			onBack();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<div className="rwdk-src">
			<div className="rwx-src-bar">
				<button type="button" className="icon-btn sm" aria-label="Back to the folder" onClick={onBack}><ArrowLeft className="lucide" /></button>
				<span className="file">{path}</span>
				{dirty && <span className="edited">{isNew ? "New" : "Edited"}</span>}
				<span className="brk" />
				<span className="grow" />
				{confirmDel ? (
					<>
						<span className="rwdk-del-q">Delete {name}?</span>
						<button type="button" className="btn sm" onClick={() => setConfirmDel(false)}>Cancel</button>
						<button type="button" className="btn sm danger" disabled={del.isPending} onClick={() => void remove()}>Delete</button>
					</>
				) : (
					<>
						{file && <span className="sz">{q.data?.truncated ? "> 512 KB" : fmtBytes(file.bytes.length)}</span>}
						{file && <button type="button" className="icon-btn" aria-label="Download" onClick={() => download(name, file.bytes)}><Download className="lucide" /></button>}
						{!isNew && <button type="button" className="icon-btn" aria-label="Delete file" onClick={() => setConfirmDel(true)}><Trash2 className="lucide" /></button>}
						{dirty && !isNew && <button type="button" className="btn sm" onClick={() => setText(null)}>Discard</button>}
						<button type="button" className="btn sm primary" disabled={!dirty || readOnly || write.isPending} onClick={() => void save()}><Save className="lucide" />{write.isPending ? "Saving…" : "Save"}</button>
					</>
				)}
			</div>
			{q.error ? (
				<div className="rwdk-msg bad"><TriangleAlert className="lucide" />{q.error.message}</div>
			) : q.isLoading && !isNew ? (
				<div className="skeleton" style={{ height: 320, margin: 12 }} />
			) : file?.binary ? (
				<div className="rwdk-msg"><FileText className="lucide" />Binary file: download it to look at it.</div>
			) : (
				<>
					{q.data?.truncated && <div className="rwdk-msg warn"><TriangleAlert className="lucide" />Opened read-only: the file is over 512 KB and only its start is shown.</div>}
					<div className="rwx-src-editor rwdk-cm">
						<CodeEditor value={value} onChange={readOnly ? undefined : setText} lang={langOf(path)} readOnly={readOnly} label={path} />
					</div>
				</>
			)}
		</div>
	);
}

function NewFileDialog({ dir, onClose, onCreate }: { dir: string; onClose: () => void; onCreate: (path: string) => void }) {
	const [name, setName] = useState("");
	const ok = !!name.trim() && !name.includes("/");
	return (
		<Dialog open onClose={onClose}>
			<DialogHead title="New file" onClose={onClose} />
			<div className="dialog-body">
				<label className="field-label" htmlFor="rwdk-new-file">File name</label>
				<input id="rwdk-new-file" className="input sm" value={name} placeholder="settings.json" autoComplete="off" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && ok && onCreate(join(dir, name.trim()))} />
				<p className="rwdk-help">Created in <span className="mono">{dir}</span> when you save it.</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={!ok} onClick={() => onCreate(join(dir, name.trim()))}>Create</button>
			</div>
		</Dialog>
	);
}

function ContainerFiles({ containerId, mounts, running }: { containerId: string; mounts: Mount[]; running: boolean }) {
	const utils = api.useUtils();
	const start = mounts.find((m) => m.Type === "volume" && m.Destination)?.Destination ?? "/";
	const [path, setPath] = useState(start);
	const [filter, setFilter] = useState("");
	const [open, setOpen] = useState<{ path: string; isNew: boolean } | null>(null);
	const [newFile, setNewFile] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const list = api.rw.containerFolder.useQuery({ containerId, path }, { enabled: running && !open, retry: false });
	const upload = api.docker.uploadFileToContainer.useMutation();
	const del = api.docker.deleteContainerFile.useMutation();
	const go = (p: string) => {
		setPath(p);
		setFilter("");
	};
	const onUpload = async (e: ChangeEvent<HTMLInputElement>) => {
		const f = e.target.files?.[0];
		e.target.value = "";
		if (!f) return;
		const form = new FormData();
		form.append("containerId", containerId);
		form.append("file", f);
		form.append("destinationPath", join(path, f.name));
		try {
			await upload.mutateAsync(form as never);
			toast.success(`${f.name} uploaded`);
			await utils.rw.containerFolder.invalidate();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : String(err));
		}
	};
	if (!running) return <div className="rwx-empty"><span className="ico"><Container className="lucide" /></span><p style={{ margin: 0 }}>The container is stopped: start it to browse its files.</p></div>;
	if (open) return <FileEditor containerId={containerId} path={open.path} isNew={open.isNew} onBack={() => setOpen(null)} />;
	return (
		<div className="rwx-files">
			<div className="rwx-files-head">
				<Crumbs path={path} onGo={go} />
				<label className="rwx-search"><Search className="lucide" /><input placeholder="Filter this folder" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter files" /></label>
				<button type="button" className="icon-btn" aria-label="Refresh" onClick={() => void list.refetch()}><RefreshCw className={cx("lucide", list.isFetching && "rwx-spin")} /></button>
				{!list.error && (
					<>
						<button type="button" className="btn sm" onClick={() => setNewFile(true)}><FilePlus2 className="lucide" />New File</button>
						<button type="button" className="btn sm primary" disabled={upload.isPending} onClick={() => input.current?.click()}><Upload className="lucide" />{upload.isPending ? "Uploading…" : "Upload"}</button>
					</>
				)}
				<input ref={input} type="file" hidden onChange={(e) => void onUpload(e)} />
			</div>
			<FileTable
				path={path}
				entries={list.data}
				filter={filter}
				loading={list.isLoading}
				error={list.error?.message}
				onGo={go}
				onOpen={(e) => (e.isDirectory ? go(join(path, e.name)) : setOpen({ path: join(path, e.name), isNew: false }))}
				menu={(e) => (
					<Menu label="File actions" triggerClassName="icon-btn sm" align="right" width={180} trigger={<EllipsisVertical className="lucide" />}>
						<button type="button" className="mi" onClick={() => setOpen({ path: join(path, e.name), isNew: false })}><FileText className="lucide" />Open</button>
						<div className="msep" />
						<button
							type="button"
							className="mi danger"
							onClick={async () => {
								try {
									await del.mutateAsync({ containerId, path: join(path, e.name) });
									toast.success(`${e.name} deleted`);
									await list.refetch();
								} catch (err) {
									toast.error(err instanceof Error ? err.message : String(err));
								}
							}}
						>
							<Trash2 className="lucide" />Delete
						</button>
					</Menu>
				)}
			/>
			{newFile && <NewFileDialog dir={path} onClose={() => setNewFile(false)} onCreate={(p) => { setNewFile(false); setOpen({ path: p, isNew: true }); }} />}
		</div>
	);
}

type Inspect = {
	Config?: { Image?: string; Env?: string[] };
	State?: { Status?: string; StartedAt?: string };
	HostConfig?: { RestartPolicy?: { Name?: string } };
	NetworkSettings?: { Networks?: Record<string, unknown>; Ports?: Record<string, { HostPort?: string }[] | null> };
	Mounts?: Mount[];
};

function Overview({ containerId }: { containerId: string }) {
	const q = api.docker.getConfig.useQuery({ containerId }, { retry: false });
	const [raw, setRaw] = useState(false);
	if (q.isLoading) return <div className="skeleton" style={{ height: 220 }} />;
	if (q.error) return <p className="rwws-err">{q.error.message}</p>;
	const c = (q.data ?? {}) as Inspect;
	const ports = Object.entries(c.NetworkSettings?.Ports ?? {}).map(([k, v]) => (v?.length ? `${v[0]?.HostPort} → ${k}` : `${k}, not published`));
	const item = (k: string, v: ReactNode, mono = false) => (
		<div className="it" key={k}>
			<div className="k">{k}</div>
			<div className={cx("v", mono && "mono")}>{v}</div>
		</div>
	);
	return (
		<>
			<div className="dpd-cfg rwdk-ov">
				<div className="dpd-card">
					<div className="ct"><span className="ci"><Container className="lucide" /></span>Container</div>
					{item("Image", c.Config?.Image ?? "—", true)}
					{item("State", `${c.State?.Status ?? "unknown"}${c.State?.StartedAt ? ` · since ${new Date(c.State.StartedAt).toLocaleString()}` : ""}`)}
					{item("Restart policy", c.HostConfig?.RestartPolicy?.Name || "no")}
					{item("Environment", `${c.Config?.Env?.length ?? 0} variables, values hidden`)}
				</div>
				<div className="dpd-card">
					<div className="ct"><span className="ci"><Network className="lucide" /></span>Network and storage</div>
					{item("Networks", Object.keys(c.NetworkSettings?.Networks ?? {}).join(", ") || "—", true)}
					{item("Ports", ports.join(" · ") || "—")}
					{item("Mounts", (c.Mounts ?? []).map((m) => `${m.Name ?? m.Source} → ${m.Destination}`).join(", ") || "—", true)}
				</div>
			</div>
			<button type="button" className="btn sm" style={{ marginTop: 16 }} onClick={() => setRaw((v) => !v)}><FileText className="lucide" />{raw ? "Hide docker inspect" : "docker inspect"}</button>
			{raw && <pre className="rwdk-raw">{JSON.stringify(q.data, null, 2)}</pre>}
		</>
	);
}

export function ContainerDialog({ c, onClose, tab: initialTab = "files" }: { c: { containerId: string; name: string; state: string }; onClose: () => void; tab?: "overview" | "files" }) {
	const [tab, setTab] = useState<"overview" | "files">(initialTab);
	const cfg = api.docker.getConfig.useQuery({ containerId: c.containerId }, { retry: false });
	const mounts = ((cfg.data as Inspect | undefined)?.Mounts ?? []) as Mount[];
	const running = c.state === "running";
	return (
		<Dialog open onClose={onClose} size="xl">
			<DialogHead
				title={
					<span className="row" style={{ gap: 10, minWidth: 0 }}>
						<span className="mono rwdk-dname">{c.name}</span>
						<span className={cx("badge", running ? "active" : "removed")}>{running ? "Running" : c.state}</span>
					</span>
				}
				onClose={onClose}
			/>
			<div className="rwsb-dtabs">
				<Tabs layoutId="rwdk-ctab" value={tab} onChange={setTab} items={[{ key: "overview", label: "Overview" }, { key: "files", label: "Files" }]} />
			</div>
			<div className="dialog-body rwsb-dbody rwdk-dbody">
				{tab === "overview" ? <Overview containerId={c.containerId} /> : cfg.isLoading ? <div className="skeleton" style={{ height: 220 }} /> : <ContainerFiles containerId={c.containerId} mounts={mounts} running={running} />}
			</div>
		</Dialog>
	);
}

/* Volumes are browsed read-only: writing into one from outside its container is easy to get wrong. */
export function VolumeFilesDialog({ volumeName, onClose }: { volumeName: string; onClose: () => void }) {
	const [path, setPath] = useState("/");
	const [open, setOpen] = useState<string | null>(null);
	const list = api.dockerVolume.listVolumeFiles.useQuery({ volumeName, path }, { enabled: !open, retry: false });
	const read = api.dockerVolume.readVolumeFile.useQuery({ volumeName, path: open ?? "/" }, { enabled: !!open, retry: false });
	const file = useMemo(() => (read.data ? decode(read.data.content) : null), [read.data]);
	return (
		<Dialog open onClose={onClose} size="xl">
			<DialogHead title={<span className="row" style={{ gap: 10, minWidth: 0 }}><span className="mono rwdk-dname">{volumeName}</span><span className="badge removed">Read-only</span></span>} onClose={onClose} />
			<div className="dialog-body rwsb-dbody rwdk-dbody">
				{open ? (
					<div className="rwdk-src">
						<div className="rwx-src-bar">
							<button type="button" className="icon-btn sm" aria-label="Back to the folder" onClick={() => setOpen(null)}><ArrowLeft className="lucide" /></button>
							<span className="file">{open}</span>
							<span className="brk" />
							<span className="grow" />
							{file && <span className="sz">{fmtBytes(file.bytes.length)}</span>}
							{file && <button type="button" className="icon-btn" aria-label="Download" onClick={() => download(open.split("/").pop() ?? "file", file.bytes)}><Download className="lucide" /></button>}
						</div>
						{read.error ? (
							<div className="rwdk-msg bad"><TriangleAlert className="lucide" />{read.error.message}</div>
						) : read.isLoading ? (
							<div className="skeleton" style={{ height: 320, margin: 12 }} />
						) : file?.binary ? (
							<div className="rwdk-msg"><FileText className="lucide" />Binary file: download it to look at it.</div>
						) : (
							<div className="rwx-src-editor rwdk-cm"><CodeEditor value={file?.text ?? ""} lang={langOf(open)} readOnly label={open} /></div>
						)}
					</div>
				) : (
					<div className="rwx-files">
						<div className="rwx-files-head"><Crumbs path={path} onGo={setPath} /></div>
						<FileTable path={path} entries={list.data} filter="" loading={list.isLoading} error={list.error?.message} onGo={setPath} onOpen={(e) => (e.isDirectory ? setPath(join(path, e.name)) : setOpen(join(path, e.name)))} />
					</div>
				)}
			</div>
		</Dialog>
	);
}
