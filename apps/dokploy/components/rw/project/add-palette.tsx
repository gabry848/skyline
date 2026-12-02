import {
	Archive,
	ArrowLeft,
	ChevronRight,
	Container,
	Database,
	FileCode,
	Github,
	Layers,
	Package,
	RefreshCw,
	SquareFunction,
	SquareTerminal,
	Terminal,
	Server,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { useStageNewService } from "./staged";
import { cx } from "../lib";
import { Dialog } from "../ui";
import { useProject } from "./context";

/** Buckets, functions and sandboxes are built by Skyline itself and only run on this VM for now. */
const LOCAL_ONLY = new Set(["fn", "bucket", "sandbox"]);

export const ADD_ROOT = [
	{ key: "repo", label: "GitHub Repository", icon: Github, sub: true },
	{ key: "db", label: "Database", icon: Database, sub: true },
	{ key: "tpl", label: "Template", icon: Layers, sub: true },
	{ key: "image", label: "Docker Image", icon: Container, sub: true },
	{ key: "compose", label: "Docker Compose", icon: FileCode, sub: false },
	{ key: "fn", label: "Function", icon: SquareFunction, sub: false },
	{ key: "bucket", label: "Bucket", icon: Archive, sub: false },
	{ key: "sandbox", label: "SSH Sandbox", icon: SquareTerminal, sub: false },
	{ key: "empty", label: "Empty Service", icon: Terminal, sub: false },
] as const;

const DBS = [
	["postgres", "PostgreSQL", "postgresql", "postgres:18"],
	["redis", "Redis", "redis", "redis:8"],
	["mongo", "MongoDB", "mongodb", "mongo:8"],
	["mysql", "MySQL", "mysql", "mysql:8"],
	["mariadb", "MariaDB", "mariadb", "mariadb:11"],
] as const;

const rand = (n = 6) => Math.random().toString(36).slice(2, 2 + n);
const pw = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "service";

export const gitUrlOf = (input: string) => {
	const v = input.trim();
	if (/^(https?:\/\/|ssh:\/\/|git@)\S+$/.test(v)) return v;
	if (/^(github\.com|gitlab\.com|bitbucket\.org)\/\S+\/\S+$/.test(v)) return `https://${v}`;
	return null;
};

export const repoNameOf = (url: string) => url.replace(/\/+$/, "").replace(/\.git$/, "").split(/[/:]/).pop() || "service";

/** A public GitHub repository tells its default branch; anything else (or a failed lookup) gets "main". */
const defaultBranchOf = async (url: string) => {
	const m = url.match(/github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/);
	if (!m) return "main";
	try {
		const r = await fetch(`https://api.github.com/repos/${m[1]}/${m[2]}`, { signal: AbortSignal.timeout(5000) });
		const j = (await r.json()) as { default_branch?: string };
		return (r.ok && j.default_branch) || "main";
	} catch {
		return "main";
	}
};

export function AddPalette({ step, onClose, onStep }: { step: false | string; onClose: () => void; onStep: (s: string) => void }) {
	const { environmentId, refetch, go } = useProject();
	const [q, setQ] = useState("");
	const [sel, setSel] = useState(0);
	const [busy, setBusy] = useState(false);
	const input = useRef<HTMLInputElement>(null);
	const utils = api.useUtils();
	const open = step !== false;
	const regions = api.rw.regions.useQuery(undefined, { enabled: open, staleTime: 60_000, retry: false });
	const [target, setTarget] = useState<{ serverId: string; name: string } | null>(null);
	const remoteServerId = target && target.serverId !== "local" ? target.serverId : null;
	useEffect(() => {
		if (!open) setTarget(null);
	}, [open]);

	const providers = api.github.githubProviders.useQuery(undefined, { enabled: step === "repo" });
	const githubId = providers.data?.[0]?.githubId;
	const repos = api.github.getGithubRepositories.useQuery({ githubId: githubId ?? "" }, { enabled: step === "repo" && !!githubId });
	const templates = api.compose.templates.useQuery({}, { enabled: step === "tpl" });

	const appCreate = api.application.create.useMutation();
	const saveDocker = api.application.saveDockerProvider.useMutation();
	const saveGithub = api.application.saveGithubProvider.useMutation();
	const saveGit = api.application.saveGitProvider.useMutation();
	const stageNew = useStageNewService();
	const deployTemplate = api.compose.deployTemplate.useMutation();
	const db = {
		postgres: api.postgres.create.useMutation(),
		redis: api.redis.create.useMutation(),
		mongo: api.mongo.create.useMutation(),
		mysql: api.mysql.create.useMutation(),
		mariadb: api.mariadb.create.useMutation(),
	};

	useEffect(() => {
		setQ("");
		setSel(0);
		if (open) setTimeout(() => input.current?.focus(), 10);
	}, [step, open]);

	useEffect(() => {
		if (step === "fn" || step === "bucket" || step === "sandbox") {
			onClose();
			window.dispatchEvent(new CustomEvent(`rw:create-${step}`));
		}
		if (step === "compose") {
			onClose();
			window.dispatchEvent(new CustomEvent("rw:create-compose", { detail: { serverId: remoteServerId } }));
		}
		if (step === "empty") void createEmpty();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [step]);

	const finish = async (path?: string) => {
		await utils.rw.canvas.invalidate();
		refetch();
		onClose();
		if (path) go(path);
	};
	const run = async (label: string, fn: () => Promise<string | undefined>) => {
		if (busy || !environmentId) return;
		setBusy(true);
		try {
			const path = await fn();
			toast.success(label);
			await finish(path);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const createApp = async (name: string) => {
		const app = (await appCreate.mutateAsync({ name, appName: `${slug(name)}-${rand()}`, environmentId: environmentId!, serverId: remoteServerId })) as { applicationId?: string } | undefined;
		if (!app?.applicationId) throw new Error("Service was not created");
		return app.applicationId;
	};
	async function createEmpty() {
		await run("Empty service created", async () => {
			const id = await createApp(`service-${rand(4)}`);
			return `/service/application/${id}/settings`;
		});
	}
	const createImage = (image: string) =>
		run(`${image} staged: press Deploy to start it`, async () => {
			const name = image.split("/").pop()!.split(":")[0]!;
			const id = await createApp(name);
			await saveDocker.mutateAsync({ applicationId: id, dockerImage: image, username: null, password: null, registryUrl: null });
			stageNew("application", id, name);
			return `/service/application/${id}/settings`;
		});
	const createRepo = (r: { name: string; owner: { login: string }; default_branch?: string }) =>
		run(`${r.owner.login}/${r.name} staged: press Deploy to start it`, async () => {
			const id = await createApp(r.name);
			await saveGithub.mutateAsync({
				applicationId: id,
				repository: r.name,
				owner: r.owner.login,
				branch: r.default_branch ?? "main",
				buildPath: "/",
				githubId: githubId!,
				triggerType: "push",
				watchPaths: null,
				enableSubmodules: false,
			});
			stageNew("application", id, r.name);
			return `/service/application/${id}/settings`;
		});
	const createGitUrl = (url: string) => {
		const name = repoNameOf(url);
		return run(`${name} staged: press Deploy to start it`, async () => {
			const id = await createApp(name);
			await saveGit.mutateAsync({
				applicationId: id,
				customGitUrl: url,
				customGitBranch: await defaultBranchOf(url),
				customGitBuildPath: "/",
				watchPaths: [],
				enableSubmodules: false,
				customGitSSHKeyId: null,
			});
			stageNew("application", id, name);
			return `/service/application/${id}/settings`;
		});
	};
	const createDb = (type: (typeof DBS)[number][0], label: string, image: string) =>
		run(`${label} staged: press Deploy to start it`, async () => {
			const appName = `${type}-${rand()}`;
			const common = { name: label, appName, dockerImage: image, environmentId: environmentId!, description: "", serverId: remoteServerId };
			const user = type === "postgres" ? "postgres" : type;
			const created =
				type === "redis"
					? await db.redis.mutateAsync({ ...common, databasePassword: pw() })
					: type === "mongo"
						? await db.mongo.mutateAsync({ ...common, databasePassword: pw(), databaseUser: user, replicaSets: false })
						: type === "postgres"
							? await db.postgres.mutateAsync({ ...common, databasePassword: pw(), databaseName: "skyline", databaseUser: user })
							: await db[type].mutateAsync({ ...common, databasePassword: pw(), databaseRootPassword: pw(), databaseName: "skyline", databaseUser: user });
			const id = (created as unknown as Record<string, string> | undefined)?.[`${type}Id`];
			if (id) {
				stageNew(type, id, label);
				return `/service/${type}/${id}/variables`;
			}
			return undefined;
		});
	const createTemplate = (id: string, name: string) =>
		run(`${name} staged: press Deploy to start it`, async () => {
			const compose = (await deployTemplate.mutateAsync({ environmentId: environmentId!, id, serverId: remoteServerId ?? undefined })) as { composeId?: string } | undefined;
			if (compose?.composeId) stageNew("compose", compose.composeId, name);
			return compose?.composeId ? `/service/compose/${compose.composeId}/settings` : undefined;
		});

	const back = (
		<button type="button" className="icon-btn sm pal-back" aria-label="Back" onClick={() => onStep("root")}>
			<ArrowLeft className="lucide" />
		</button>
	);
	const f = q.trim().toLowerCase();
	let items: { key: string; label: string; icon: React.ReactNode; right?: React.ReactNode; run: () => void; sub?: string }[] = [];
	let placeholder = target ? `What would you like to create on ${target.name}?` : "What would you like to create?";
	let extra: React.ReactNode = null;
	const deployTargets = (regions.data ?? []).filter((r) => r.serverType !== "build");
	const pickServer = deployTargets.length > 1 && !!step && ["root", "repo", "db", "tpl", "image"].includes(step) && !target;
	if (pickServer) {
		placeholder = "Where should it run?";
		items = deployTargets.map((r) => {
			const name = r.serverId === "local" ? "This VM" : r.name;
			const flag = r.region?.country ? String.fromCodePoint(...[...r.region.country].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
			return {
				key: r.serverId,
				label: name,
				sub: [r.region ? `${flag} ${r.region.name}`.trim() : "No location", r.serverId === "local" ? "runs Skyline" : r.ipAddress].filter(Boolean).join(" · "),
				icon: <Server className="lucide" />,
				right: <ChevronRight className="lucide" style={{ width: 16, height: 16 }} />,
				run: () => {
					setTarget({ serverId: r.serverId, name });
					setQ("");
					setSel(0);
				},
			};
		});
	} else if (step === "root") {
		items = ADD_ROOT.filter((r) => !remoteServerId || !LOCAL_ONLY.has(r.key)).map((r) => ({ key: r.key, label: r.label, icon: <r.icon className="lucide" />, right: r.sub ? <ChevronRight className="lucide" style={{ width: 16, height: 16 }} /> : undefined, run: () => onStep(r.key) }));
	} else if (step === "db") {
		placeholder = "Choose a database…";
		items = DBS.map(([k, l, ic, img]) => ({ key: k, label: l, icon: <img src={`/rw/icons/${ic}.svg`} alt="" style={{ width: 16, height: 16 }} />, run: () => createDb(k, l, img) }));
	} else if (step === "repo") {
		placeholder = "Search repositories, or paste a URL…";
		extra = (
			<div className="row" style={{ padding: "4px 8px 8px", gap: 8 }}>
				<a className="btn sm" href="/workspace/developer"><Github className="lucide" />Configure GitHub App</a>
				<button type="button" className="btn sm ghost" onClick={() => repos.refetch()}><RefreshCw className="lucide" />Refresh</button>
			</div>
		);
		const list = (repos.data ?? []) as { name: string; owner: { login: string }; default_branch?: string }[];
		items = list.map((r) => ({ key: `${r.owner.login}/${r.name}`, label: `${r.owner.login}/${r.name}`, icon: <Github className="lucide" />, run: () => createRepo(r) }));
		if (!githubId && !providers.isLoading) extra = <div className="pal-group" style={{ padding: 12 }}>No GitHub app connected. <a className="link" href="/workspace/developer">Configure GitHub App</a></div>;
	} else if (step === "tpl") {
		placeholder = "Search templates…";
		const list = (templates.data ?? []) as { id: string; name: string; description?: string; logo?: string }[];
		items = list.map((t) => ({ key: t.id, label: t.name, sub: t.description, icon: <Package className="lucide" />, run: () => createTemplate(t.id, t.name) }));
	} else if (step === "image") {
		placeholder = "kennethreitz/httpbin";
		const img = q.trim();
		items = img ? [{ key: "img", label: `Deploy ${img}`, icon: <Container className="lucide" />, run: () => createImage(img) }] : [];
		extra = !img ? (
			<div style={{ padding: 16 }}>
				<p className="muted" style={{ margin: "0 0 8px" }}>Enter a Docker image from a supported registry</p>
				<p className="muted" style={{ margin: "0 0 6px", fontSize: 12 }}>Examples</p>
				{["hello-world", "ghcr.io/username/repo:latest", "quay.io/username/repo:tag", "registry.gitlab.com/username/repo:tag"].map((x) => (
					<div key={x} className="code" style={{ color: "var(--gray-600)", padding: "3px 0" }}>{x}</div>
				))}
			</div>
		) : null;
	}
	if (f && step !== "image") items = items.filter((i) => i.label.toLowerCase().includes(f));
	const pastedUrl = step === "repo" ? gitUrlOf(q) : null;
	if (pastedUrl) items = [{ key: "git-url", label: `Deploy ${pastedUrl}`, icon: <Github className="lucide" />, run: () => createGitUrl(pastedUrl) }, ...items];
	const shown = items.slice(0, 80);

	return (
		<Dialog open={open && step !== "fn" && step !== "bucket" && step !== "sandbox" && step !== "compose" && step !== "empty"} onClose={onClose} palette>
			<div className="pal-input">
				{step !== "root" && back}
				{step === "root" && target && (
					<button type="button" className="icon-btn sm pal-back" aria-label="Choose another server" onClick={() => setTarget(null)}>
						<ArrowLeft className="lucide" />
					</button>
				)}
				<input
					ref={input}
					value={q}
					placeholder={placeholder}
					onChange={(e) => { setQ(e.target.value); setSel(0); }}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(shown.length - 1, s + 1)); }
						if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
						if (e.key === "Enter") shown[sel]?.run();
						if (e.key === "Backspace" && !q && step !== "root") onStep("root");
						else if (e.key === "Backspace" && !q && step === "root" && target) setTarget(null);
					}}
				/>
				{busy && <RefreshCw className="lucide" style={{ animation: "r-spin 1s linear infinite", color: "var(--gray-500)" }} />}
			</div>
			<div className="pal-list" style={step === "root" ? { minHeight: 340 } : undefined}>
				{extra}
				{(repos.isLoading && step === "repo") || (templates.isLoading && step === "tpl") ? <div className="pal-group">Loading…</div> : null}
				{shown.map((it, i) => (
					<div key={it.key} className={cx("pal-item", i === sel && "sel")} style={it.sub ? { height: "auto", padding: "8px 12px" } : undefined} onMouseEnter={() => setSel(i)} onClick={it.run}>
						{it.icon}
						{it.sub ? <span><span style={{ display: "block", color: "var(--fg)" }}>{it.label}</span><span className="muted" style={{ fontSize: 12 }}>{it.sub}</span></span> : it.label}
						{it.right && <span className="right">{it.right}</span>}
					</div>
				))}
			</div>
		</Dialog>
	);
}
