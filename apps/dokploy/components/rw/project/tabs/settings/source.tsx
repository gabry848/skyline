import { Box, Check, FileCode, GitBranch, Github, Package, Pencil, Plus, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { cx } from "../../../lib";
import { Dialog, DialogHead } from "../../../ui";
import {
	GIT_FIELDS,
	hasRepo,
	ICO,
	InlineForm,
	type SecDef,
	type SetDef,
	SelectMenu,
	type SettingsCtx,
	useSettings,
	ValueSetting,
} from "./kit";

export function sourceSection(x: SettingsCtx): SecDef {
	const { s, d } = x;
	const sets: SetDef[] = [];
	const env = (d.environment?.name as string | undefined) ?? "production";
	if (x.isDb) {
		sets.push({ id: "image", title: "Source Image", k: `docker image ${d.dockerImage ?? ""}`, body: <SourceImage /> });
	} else if (s.type === "application" && d.sourceType === "docker") {
		sets.push({ id: "image", title: "Source Image", k: `docker image registry ${d.dockerImage ?? ""}`, body: <SourceImage /> });
	} else if (s.type === "application" && d.sourceType === "drop") {
		sets.push({ id: "drop", title: "Source Archive", k: "drop upload zip archive", body: <DropSource /> });
	} else if (s.type === "compose" && d.sourceType === "raw") {
		sets.push({ id: "compose", title: "Compose File", k: "docker compose yml raw source file editor", body: <ComposeFile /> });
	} else if (hasRepo(d)) {
		const f = GIT_FIELDS[d.sourceType as string]!;
		const repo = f.owner ? `${d[f.owner]}/${d[f.repo]}` : String(d[f.repo]);
		sets.push({ id: "repo", title: "Source Repo", k: `${f.label} git repository disconnect ${repo}`, body: <SourceRepo /> });
		sets.push({
			id: "rootdir",
			tight: true,
			k: s.type === "compose" ? "compose path docker-compose.yml file monorepo" : "root directory build path monorepo",
			body: s.type === "compose" ? <ComposePath /> : <RootDirectory field={f.path!} />,
		});
		sets.push({
			id: "branch",
			title: `Branch connected to ${env}`,
			desc: `Changes made to this ${f.label} branch will be automatically pushed to this environment.`,
			k: "branch git auto deploy trigger",
			body: <Branch />,
		});
	} else {
		sets.push({ id: "connect", title: "Source", desc: "Connect a repository or an image to deploy this service.", k: "connect repo image git docker", body: <ConnectSource /> });
	}
	return { id: "source", title: "Source", icon: ICO.source, sets };
}

function SourceImage() {
	const x = useSettings();
	const [editing, setEditing] = useState(false);
	const [disc, setDisc] = useState(false);
	const real = (x.d.dockerImage as string | null) ?? "";
	const img = x.draft("Source Image", real);
	const staged = x.staged("Source Image");
	const discStaged = x.staged("Source");
	const commit = (v: string) => {
		setEditing(false);
		if (v === real) return x.unstage("Source Image");
		x.stageSet({ name: "Source Image", from: real, to: v, value: v, fresh: true, apply: () => x.update({ dockerImage: v }) });
	};
	if (editing) return <InlineForm initial={img} placeholder="nginx:latest" onSubmit={commit} onCancel={() => setEditing(false)} />;
	return (
		<>
			<div className={cx("rws-box", (staged || discStaged) && "rws-dom", staged && "staged", discStaged && "removed")}>
				<span className="lead"><Box className="lucide" /></span>
				<span className="main">
					<span className="l1" title={img}>{img || "—"}</span>
					<span className="l2">
						{discStaged ? "Will be disconnected on deploy" : "Docker image"}
					</span>
				</span>
				{!discStaged && (
					<button type="button" className="rws-ibtn" aria-label="Edit image" onClick={() => setEditing(true)}>
						<Pencil className="lucide" />
					</button>
				)}
				{x.s.type === "application" &&
					(discStaged ? (
						<button type="button" className="rws-btn xs" onClick={() => x.unstage("Source")}>Undo</button>
					) : (
						<button type="button" className="rws-btn xs" onClick={() => setDisc(true)}>Disconnect</button>
					))}
			</div>
			<DisconnectDialog open={disc} onClose={() => setDisc(false)} what={img} />
		</>
	);
}

function DisconnectDialog({ open, onClose, what }: { open: boolean; onClose: () => void; what: string }) {
	const x = useSettings();
	const go = () => {
		x.stageSet({
			name: "Source",
			from: what,
			to: "disconnected",
			value: true,
			redeploy: false,
			apply: () =>
				x.s.type === "compose"
					? x.c.compose.disconnectGitProvider.mutate({ composeId: x.s.id })
					: x.c.application.disconnectGitProvider.mutate({ applicationId: x.s.id }),
		});
		onClose();
	};
	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="Disconnect source" danger onClose={onClose} />
			<div className="dialog-body">
				<p className="muted" style={{ margin: 0 }}>
					New commits will no longer trigger deployments for <b style={{ color: "var(--fg)" }}>{x.s.name}</b>. The current deployment keeps running.
				</p>
			</div>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn danger" onClick={go}>Disconnect</button>
			</div>
		</Dialog>
	);
}

function SourceRepo() {
	const x = useSettings();
	const { d } = x;
	const [disc, setDisc] = useState(false);
	const f = GIT_FIELDS[d.sourceType as string]!;
	const repo = f.owner ? `${d[f.owner]}/${d[f.repo]}` : String(d[f.repo]);
	const url =
		d.sourceType === "github"
			? `${(d.github?.githubUrl as string | undefined) ?? "https://github.com"}/${repo}`
			: d.sourceType === "gitlab" && d.gitlab?.gitlabUrl
				? `${d.gitlab.gitlabUrl}/${d.gitlabPathNamespace ?? repo}`
				: d.sourceType === "gitea" && d.gitea?.giteaUrl
					? `${d.gitea.giteaUrl}/${repo}`
					: d.sourceType === "bitbucket"
						? `https://bitbucket.org/${repo}`
						: /^https?:\/\//.test(repo)
							? repo
							: undefined;
	const staged = x.staged("Source");
	return (
		<>
			<div className={cx("rws-box", staged && "rws-dom removed")}>
				<span className="lead">{d.sourceType === "github" ? <Github className="lucide" /> : <GitBranch className="lucide" />}</span>
				<span className="main">
					{url ? (
						<a className="l1" href={url} target="_blank" rel="noreferrer">{repo}</a>
					) : (
						<span className="l1">{repo}</span>
					)}
					{staged && <span className="l2">Will be disconnected on deploy</span>}
				</span>
				{staged ? (
					<button type="button" className="rws-btn xs" onClick={() => x.unstage("Source")}>Undo</button>
				) : (
					<button type="button" className="rws-btn xs" onClick={() => setDisc(true)}>Disconnect</button>
				)}
			</div>
			<DisconnectDialog open={disc} onClose={() => setDisc(false)} what={repo} />
		</>
	);
}

function RootDirectory({ field }: { field: string }) {
	const x = useSettings();
	const real = (x.d[field] as string | null) ?? "";
	return (
		<ValueSetting
			name="Root Directory"
			real={real === "/" ? "" : real}
			placeholder="/"
			add="Root Directory"
			link={
				<>
					<Plus className="lucide" />
					<u>Add Root Directory</u>
					<span>(used for build and deploy steps)</span>
				</>
			}
			apply={(v) => x.update({ [field]: v || "/" })}
			display={(v) => <>Root directory: {v}</>}
		/>
	);
}

function ComposePath() {
	const x = useSettings();
	const real = (x.d.composePath as string | null) ?? "";
	return (
		<ValueSetting
			name="Compose Path"
			real={real === "./docker-compose.yml" ? "" : real}
			placeholder="./docker-compose.yml"
			add="Compose Path"
			link={
				<>
					<Plus className="lucide" />
					<u>Set Compose Path</u>
					<span>(defaults to ./docker-compose.yml)</span>
				</>
			}
			apply={(v) => x.update({ composePath: v || "./docker-compose.yml" })}
			display={(v) => <>Compose file: {v}</>}
		/>
	);
}

function Branch() {
	const x = useSettings();
	const { d } = x;
	const f = GIT_FIELDS[d.sourceType as string]!;
	const real = (d[f.branch] as string | null) ?? "";
	const branch = x.draft("Branch", real);
	const auto = x.draft<boolean>("Auto Deploy", d.autoDeploy !== false);
	const isGithub = d.sourceType === "github" && !!d.githubId;
	const branches = api.github.getGithubBranches.useQuery(
		{ owner: d.owner ?? "", repo: d.repository ?? "", githubId: d.githubId ?? undefined },
		{ enabled: isGithub && !!d.owner && !!d.repository, staleTime: 60_000 },
	);
	const [editing, setEditing] = useState(false);
	const pick = (v: string) => {
		setEditing(false);
		if (v === real) return x.unstage("Branch");
		x.stageSet({ name: "Branch", from: real, to: v, value: v, fresh: true, apply: () => x.update({ [f.branch]: v }) });
	};
	const setAuto = (on: boolean) => {
		if (on === (d.autoDeploy !== false)) return x.unstage("Auto Deploy");
		x.stageSet({ name: "Auto Deploy", from: d.autoDeploy !== false ? "on" : "off", to: on ? "on" : "off", value: on, redeploy: false, apply: () => x.update({ autoDeploy: on }) });
	};
	if (!auto)
		return (
			<div className="rws-row" style={{ flexWrap: "nowrap" }}>
				<div className={cx("rws-select", x.staged("Auto Deploy") && "staged")} style={{ flex: 1, minWidth: 0, color: "var(--gray-500)" }}>
					<GitBranch className="lucide" />
					<span>No branch connected · auto deploys are off</span>
				</div>
				<button type="button" className="rws-btn" style={{ height: 42 }} onClick={() => setAuto(true)}>Connect</button>
			</div>
		);
	return (
		<div className="rws-row" style={{ flexWrap: "nowrap" }}>
			{isGithub ? (
				<SelectMenu
					label="Branch"
					className={cx("rws-select", x.staged("Branch") && "staged")}
					trigger={<><GitBranch className="lucide" /><span>{branch}</span></>}
				>
					<div className="mlabel">Branches</div>
					<div className="rws-menu-scroll">
						{(branches.data ?? [{ name: branch }]).map((b: { name: string }) => (
							<button key={b.name} type="button" className={cx("mi", b.name === branch && "sel")} onClick={() => pick(b.name)}>
								<GitBranch className="lucide" />
								{b.name}
								{b.name === branch && <Check className="lucide" style={{ marginLeft: "auto", width: 14, height: 14 }} />}
							</button>
						))}
						{branches.isLoading && <div className="mlabel">Loading…</div>}
					</div>
				</SelectMenu>
			) : editing ? (
				<div style={{ flex: 1, minWidth: 0 }}>
					<InlineForm initial={branch} placeholder="main" onSubmit={pick} onCancel={() => setEditing(false)} />
				</div>
			) : (
				<button type="button" className={cx("rws-select", x.staged("Branch") && "staged")} style={{ flex: 1, minWidth: 0 }} onClick={() => setEditing(true)}>
					<GitBranch className="lucide" />
					<span>{branch}</span>
					<Pencil className="lucide chev" style={{ width: 16, height: 16 }} />
				</button>
			)}
			<button type="button" className="rws-btn" style={{ height: 42 }} onClick={() => setAuto(false)}>Disconnect</button>
		</div>
	);
}

function DropSource() {
	const x = useSettings();
	const drop = api.application.dropDeployment.useMutation();
	const input = useRef<HTMLInputElement>(null);
	const buildPath = (x.d.dropBuildPath as string | null) || "";
	const upload = async (file: File) => {
		const form = new FormData();
		form.append("applicationId", x.s.id);
		form.append("zip", file);
		if (buildPath) form.append("dropBuildPath", buildPath);
		try {
			await drop.mutateAsync(form as never);
			toast.success(`${file.name} uploaded, deploying`);
			await x.refresh();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			if (input.current) input.current.value = "";
		}
	};
	return (
		<div className="rws-box">
			<span className="lead"><Upload className="lucide" /></span>
			<span className="main">
				<span className="l1">Uploaded archive</span>
				<span className="l2">Build path: {buildPath || "/"} · uploading a new .zip deploys it right away</span>
			</span>
			<input
				ref={input}
				type="file"
				accept=".zip,application/zip"
				hidden
				onChange={(e) => {
					const f = e.target.files?.[0];
					if (f) void upload(f);
				}}
			/>
			<button type="button" className="rws-btn" style={{ height: 42 }} disabled={drop.isPending} onClick={() => input.current?.click()}>
				{drop.isPending ? "Uploading…" : "Upload new archive"}
			</button>
		</div>
	);
}

function ComposeFile() {
	const x = useSettings();
	const [open, setOpen] = useState(false);
	const real = (x.d.composeFile as string | null) ?? "";
	const file = x.draft("Compose File", real);
	const staged = x.staged("Compose File");
	const [text, setText] = useState(file);
	const lines = (t: string) => `${t.split("\n").length} lines`;
	const show = () => {
		setText(file);
		setOpen(true);
	};
	const save = () => {
		setOpen(false);
		if (text === real) return x.unstage("Compose File");
		x.stageSet({
			name: "Compose File",
			from: lines(real),
			to: lines(text),
			value: text,
			apply: () => x.c.compose.update.mutate({ composeId: x.s.id, composeFile: text, composePath: "./docker-compose.yml", sourceType: "raw" }),
		});
	};
	return (
		<>
			<div className={cx("rws-box", staged && "rws-dom staged")}>
				<span className="lead"><FileCode className="lucide" /></span>
				<span className="main">
					<span className="l1">docker-compose.yml <span className="path">(raw · {lines(file)})</span></span>
					<button type="button" className="l2" onClick={show}>{staged ? "Edited · will be applied on deploy" : "Edit compose file"}</button>
				</span>
				<button type="button" className="rws-ibtn" aria-label="Edit compose file" onClick={show}><Pencil className="lucide" /></button>
			</div>
			<Dialog open={open} onClose={() => setOpen(false)} size="wide">
				<DialogHead title="docker-compose.yml" onClose={() => setOpen(false)} />
				<div className="dialog-body">
					<textarea className="rws-textarea" style={{ minHeight: 360 }} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} aria-label="docker-compose.yml" />
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
					<button type="button" className="btn primary" onClick={save}>Save</button>
				</div>
			</Dialog>
		</>
	);
}

function ConnectSource() {
	const x = useSettings();
	const [mode, setMode] = useState<"repo" | "image" | null>(null);
	const [branch, setBranch] = useState("main");
	const pending = x.staged("Connect Source");
	const isCompose = x.s.type === "compose";
	const stageRepo = (url: string) => {
		setMode(null);
		x.stageSet({
			name: "Connect Source",
			label: "Source",
			to: `${url}#${branch}`,
			value: url,
			fresh: true,
			apply: () =>
				isCompose
					? x.c.compose.update.mutate({ composeId: x.s.id, sourceType: "git", customGitUrl: url, customGitBranch: branch, composePath: "./docker-compose.yml" })
					: x.c.application.saveGitProvider.mutate({
							applicationId: x.s.id,
							customGitUrl: url,
							customGitBranch: branch,
							customGitBuildPath: "/",
							watchPaths: [],
							enableSubmodules: false,
							customGitSSHKeyId: null,
						}),
		});
	};
	const stageImage = (img: string) => {
		setMode(null);
		x.stageSet({
			name: "Connect Source",
			label: "Source",
			to: img,
			value: img,
			fresh: true,
			apply: () =>
				isCompose
					? x.c.compose.update.mutate({ composeId: x.s.id, sourceType: "raw" })
					: x.c.application.saveDockerProvider.mutate({ applicationId: x.s.id, dockerImage: img, username: null, password: null, registryUrl: null }),
		});
	};
	return (
		<>
			{pending && (
				<div className="rws-box rws-dom staged">
					<span className="lead"><Package className="lucide" /></span>
					<span className="main">
						<span className="l1">{x.draft("Connect Source", "")}</span>
						<span className="l2">Source will be connected on deploy</span>
					</span>
					<button type="button" className="rws-btn xs" onClick={() => x.unstage("Connect Source")}>Undo</button>
				</div>
			)}
			{mode === "repo" && (
				<InlineForm
					placeholder="https://github.com/owner/repo.git"
					onSubmit={stageRepo}
					onCancel={() => setMode(null)}
					extra={<input className="rws-input mono path" value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" placeholder="main" />}
				/>
			)}
			{mode === "image" && !isCompose && <InlineForm placeholder="nginx:latest" onSubmit={stageImage} onCancel={() => setMode(null)} />}
			<div className="rws-row">
				<button type="button" className="rws-btn pur" onClick={() => setMode("repo")}><GitBranch className="lucide" />Connect Repo</button>
				{isCompose ? (
					<button type="button" className="rws-btn pur" onClick={() => stageImage("docker-compose.yml (raw)")}><FileCode className="lucide" />Raw Compose File</button>
				) : (
					<button type="button" className="rws-btn pur" onClick={() => setMode("image")}><Box className="lucide" />Connect Image</button>
				)}
			</div>
		</>
	);
}
