import {
	Archive,
	ArrowLeft,
	Bell,
	Box,
	ChevronDown,
	ChevronRight,
	Database,
	Layers,
	Link as LinkIcon,
	Package,
	Plus,
	RefreshCw,
	Search,
	Server,
	Settings,
	SquareFunction,
	SquareTerminal,
} from "lucide-react";
import type { GetServerSidePropsContext } from "next";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { CommandPalette } from "@/components/rw/command-palette";
import { cx } from "@/components/rw/lib";
import { pixelArt } from "@/components/rw/pixel-art";
import { Avatar, Logo, ServerPill, useMe } from "@/components/rw/shell";
import { rwServerSideProps } from "@/components/rw/ssr";
import { Menu, MenuProvider } from "@/components/rw/ui";
import { randomName } from "@/lib/rw-features";
import { api } from "@/utils/api";

type Step = "server" | "root" | "repo" | "db" | "tpl" | "image";
type Item = {
	key: string;
	label: string;
	icon: ReactNode;
	desc?: string;
	chev?: boolean;
	cfg?: boolean;
	run: () => void;
};

const STEPS: Record<Step, { ph: string; chip?: string }> = {
	server: { ph: "Where should it run?", chip: "Server" },
	root: { ph: "Search or paste a repo link" },
	repo: { ph: "Search repositories, or paste a URL…", chip: "GitHub Repository" },
	db: { ph: "Choose a database…", chip: "Database" },
	tpl: { ph: "Search templates…", chip: "Template" },
	image: { ph: "kennethreitz/httpbin", chip: "Docker Image" },
};

const DBS = [
	["postgres", "PostgreSQL", "postgresql", "postgres:18"],
	["redis", "Redis", "redis", "redis:8"],
	["mongo", "MongoDB", "mongodb", "mongo:8"],
	["mysql", "MySQL", "mysql", "mysql:8"],
	["mariadb", "MariaDB", "mariadb", "mariadb:11"],
] as const;
type DbType = (typeof DBS)[number][0];

const EXAMPLES = ["hello-world", "ghcr.io/username/repo:latest", "quay.io/username/repo:tag", "registry.gitlab.com/username/repo:tag", "mcr.microsoft.com/username/repo:tag"];

const WHALE = (
	<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<path d="M13.6 10.6h2.2V8.5h-2.2zm-2.6 0h2.2V8.5H11zm-2.6 0h2.2V8.5H8.4zm-2.6 0H8V8.5H5.8zm-2.6 0h2.2V8.5H3.2zm5.2-2.5h2.2V6H8.4zm2.6 0h2.2V6H11zm2.6 0h2.2V6h-2.2zm0-2.5h2.2V3.5h-2.2zM23.7 9.8c-.5-.3-1.6-.4-2.5-.3-.1-.9-.7-1.6-1.3-2.1l-.4-.3-.3.4c-.4.6-.6 1.4-.5 2.1 0 .3.1.8.4 1.2-.3.2-.8.4-1.6.4H.3l-.1.5c-.1 1.6.1 3.2.8 4.6.8 1.4 2 2.4 3.6 2.9 1.8.6 4.7.5 7.4-.5 2.1-.8 3.9-2.2 5.2-4.3 1-.1 2.6-.2 3.6-2 .3-.6.6-1.3.8-2l.1-.4z" />
	</svg>
);

const GH = (
	<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
		<path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
	</svg>
);

const rand = (n = 6) => Math.random().toString(36).slice(2, 2 + n);
const pw = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "service";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function NewProjectPage() {
	const router = useRouter();
	const me = useMe();
	const projects = api.project.all.useQuery();
	const [step, setStep] = useState<Step>("root");
	const [target, setTarget] = useState<{ serverId: string; name: string } | null>(null);
	const regions = api.rw.regions.useQuery(undefined, { staleTime: 60_000, retry: false });
	const deployTargets = (regions.data ?? []).filter((r) => r.serverType !== "build");
	const multi = deployTargets.length > 1;
	const remoteServerId = target && target.serverId !== "local" ? target.serverId : null;
	useEffect(() => {
		if (multi && !target && step === "root") setStep("server");
	}, [multi, target, step]);
	const [q, setQ] = useState("");
	const [sel, setSel] = useState(0);
	const [busy, setBusy] = useState<string | null>(null);
	const input = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const art = useRef<HTMLCanvasElement>(null);

	const providers = api.github.githubProviders.useQuery(undefined, { enabled: step === "repo" || step === "root" });
	const githubId = providers.data?.[0]?.githubId;
	const repos = api.github.getGithubRepositories.useQuery({ githubId: githubId ?? "" }, { enabled: !!githubId && (step === "repo" || step === "root") });
	const templates = api.compose.templates.useQuery({}, { enabled: step === "tpl" });

	const projectCreate = api.project.create.useMutation();
	const appCreate = api.application.create.useMutation();
	const saveDocker = api.application.saveDockerProvider.useMutation();
	const saveGithub = api.application.saveGithubProvider.useMutation();
	const saveGit = api.application.saveGitProvider.useMutation();
	const appDeploy = api.application.deploy.useMutation();
	const deployTemplate = api.compose.deployTemplate.useMutation();
	const db = {
		postgres: api.postgres.create.useMutation(),
		redis: api.redis.create.useMutation(),
		mongo: api.mongo.create.useMutation(),
		mysql: api.mysql.create.useMutation(),
		mariadb: api.mariadb.create.useMutation(),
	};
	const dbDeploy = {
		postgres: api.postgres.deploy.useMutation(),
		redis: api.redis.deploy.useMutation(),
		mongo: api.mongo.deploy.useMutation(),
		mysql: api.mysql.deploy.useMutation(),
		mariadb: api.mariadb.deploy.useMutation(),
	};

	useEffect(() => (art.current ? pixelArt(art.current, { px: 4, horizon: 0.86, seed: 11 }) : undefined), []);

	useEffect(() => {
		const h = window.location.hash.slice(1) as Step;
		if (h in STEPS) setStep(h);
		input.current?.focus();
	}, []);

	const go = (s: Step) => {
		setStep(s);
		setQ("");
		setSel(s === "repo" ? 1 : 0);
		setTimeout(() => input.current?.focus(), 0);
	};

	/* New projects get two random words as name; the service then lands in its production environment. */
	const withProject = async (label: string, fn: (environmentId: string, projectId: string) => Promise<string | undefined>) => {
		if (busy) return;
		setBusy(label);
		try {
			const r = await projectCreate.mutateAsync({ name: randomName() });
			const projectId = r.project.projectId;
			const environmentId = r.environment?.environmentId;
			if (!environmentId) throw new Error("The project has no environment");
			const path = await fn(environmentId, projectId);
			toast.success(label);
			await router.push(`/project/${projectId}${path ?? ""}`);
		} catch (e) {
			toast.error(errMsg(e));
			setBusy(null);
		}
	};

	const createApp = async (environmentId: string, name: string) => {
		const app = (await appCreate.mutateAsync({ name, appName: `${slug(name)}-${rand()}`, environmentId, serverId: remoteServerId })) as { applicationId?: string } | undefined;
		if (!app?.applicationId) throw new Error("Service was not created");
		return app.applicationId;
	};
	const deployRepo = (r: { name: string; owner: { login: string }; default_branch?: string }) =>
		withProject(`Deploying ${r.owner.login}/${r.name}`, async (env) => {
			const id = await createApp(env, r.name);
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
			await appDeploy.mutateAsync({ applicationId: id });
			return `/service/application/${id}/deployments`;
		});
	const deployGitUrl = (url: string) =>
		withProject(`Deploying ${url.replace(/^https?:\/\//, "")}`, async (env) => {
			const id = await createApp(env, url.replace(/\.git$/, "").split("/").pop() || "service");
			await saveGit.mutateAsync({
				applicationId: id,
				customGitUrl: url,
				customGitBranch: "main",
				customGitBuildPath: "/",
				watchPaths: null,
				enableSubmodules: false,
				customGitSSHKeyId: null,
			});
			await appDeploy.mutateAsync({ applicationId: id });
			return `/service/application/${id}/deployments`;
		});
	const deployImage = (image: string) =>
		withProject(`Deploying ${image}`, async (env) => {
			const id = await createApp(env, image.split("/").pop()!.split(":")[0]!);
			await saveDocker.mutateAsync({ applicationId: id, dockerImage: image, username: null, password: null, registryUrl: null });
			await appDeploy.mutateAsync({ applicationId: id });
			return `/service/application/${id}/deployments`;
		});
	const createDb = (type: DbType, label: string, image: string) =>
		withProject(`${label} created`, async (environmentId) => {
			const common = { name: label, appName: `${type}-${rand()}`, dockerImage: image, environmentId, description: "", serverId: remoteServerId };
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
			if (!id) return undefined;
			await (dbDeploy[type].mutateAsync as (i: Record<string, string>) => Promise<unknown>)({ [`${type}Id`]: id });
			return `/service/${type}/${id}/deployments`;
		});
	const deployTpl = (id: string, name: string) =>
		withProject(`Deploying ${name}`, async (environmentId) => {
			await deployTemplate.mutateAsync({ environmentId, id, serverId: remoteServerId ?? undefined });
			return undefined;
		});
	const handOff = (key: "fn" | "bucket" | "sandbox" | "empty", label: string) =>
		withProject(label, async () => (key === "empty" ? undefined : `?add=${key}`));

	type Repo = { name: string; owner: { login: string }; default_branch?: string };
	const repoList = (repos.data ?? []) as Repo[];
	const tplList = (templates.data ?? []) as { id: string; name: string; description?: string }[];

	const items = useMemo<Item[]>(() => {
		const text = q.trim();
		const t = text.toLowerCase();
		const has = (s: string) => s.toLowerCase().includes(t);
		if (step === "server") {
			return deployTargets
				.map((r) => {
					const name = r.serverId === "local" ? "This VM" : r.name;
					const flag = r.region?.country ? String.fromCodePoint(...[...r.region.country].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
					return {
						key: r.serverId,
						label: name,
						desc: [r.region ? `${flag} ${r.region.name}`.trim() : "No location", r.serverId === "local" ? "runs Skyline" : r.ipAddress].filter(Boolean).join(" · "),
						icon: <Server className="lucide" />,
						chev: true,
						run: () => {
							setTarget({ serverId: r.serverId, name });
							go("root");
						},
					};
				})
				.filter((it) => !t || has(it.label));
		}
		if (step === "root") {
			const gh = text.match(/github\.com\/([\w.-]+)\/([\w.-]+)/i);
			if (gh) {
				const [owner, name] = [gh[1]!, gh[2]!.replace(/\.git$/, "")];
				const known = repoList.find((r) => r.owner.login.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase());
				return [{ key: "gh", label: `Deploy ${owner}/${name}`, icon: <span className="ic">{GH}</span>, run: () => (known ? deployRepo(known) : deployGitUrl(`https://github.com/${owner}/${name}.git`)) }];
			}
			if (/^https?:\/\/\S+\.git$/i.test(text)) return [{ key: "git", label: `Deploy ${text}`, icon: <LinkIcon className="lucide" />, run: () => deployGitUrl(text) }];
			const root: Item[] = [
				{ key: "repo", label: "GitHub Repository", icon: <span className="ic">{GH}</span>, chev: true, run: () => go("repo") },
				{ key: "db", label: "Database", icon: <Database className="lucide" />, chev: true, run: () => go("db") },
				{ key: "tpl", label: "Template", icon: <Layers className="lucide" />, chev: true, run: () => go("tpl") },
				{ key: "image", label: "Docker Image", icon: <span className="ic">{WHALE}</span>, chev: true, run: () => go("image") },
				...(remoteServerId ? [] : [{ key: "fn", label: "Function", icon: <SquareFunction className="lucide" />, run: () => handOff("fn", "Creating project with a Bun function…") }]),
				...(remoteServerId ? [] : [{ key: "bucket", label: "Bucket", icon: <Archive className="lucide" />, run: () => handOff("bucket", "Creating project with a bucket…") }]),
				...(remoteServerId ? [] : [{ key: "sandbox", label: "SSH Sandbox", icon: <Box className="lucide" />, run: () => handOff("sandbox", "Creating project with an SSH sandbox…") }]),
				{ key: "empty", label: "Empty Project", icon: <SquareTerminal className="lucide" />, run: () => handOff("empty", "Empty project created") },
			];
			return root.filter((x) => has(x.label));
		}
		if (step === "repo") {
			const out: Item[] = [
				{ key: "cfg", label: githubId ? "Configure GitHub App" : "Connect a GitHub App", icon: <Settings className="lucide" />, cfg: true, run: () => void router.push("/workspace/developer") },
			];
			if (/^https?:\/\//.test(text)) out.push({ key: "url", label: `Deploy ${text}`, icon: <LinkIcon className="lucide" />, run: () => deployGitUrl(text) });
			for (const r of repoList.filter((x) => has(`${x.owner.login}/${x.name}`)))
				out.push({ key: `${r.owner.login}/${r.name}`, label: `${r.owner.login}/${r.name}`, icon: <span className="ic">{GH}</span>, chev: true, run: () => deployRepo(r) });
			return out;
		}
		if (step === "db")
			return DBS.filter(([, l]) => has(l)).map(([k, l, ic, img]) => ({
				key: k,
				label: l,
				icon: <span className="ic"><img src={`/rw/icons/${ic}.svg`} alt="" /></span>,
				run: () => createDb(k, l, img),
			}));
		if (step === "tpl")
			return tplList
				.filter((x) => has(x.name) || has(x.description ?? ""))
				.slice(0, 80)
				.map((x) => ({ key: x.id, label: x.name, desc: x.description, icon: <Package className="lucide" />, run: () => deployTpl(x.id, x.name) }));
		return text ? [{ key: "img", label: `Deploy ${text}`, icon: <span className="ic">{WHALE}</span>, run: () => deployImage(text) }] : [];
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [step, q, repoList, tplList, githubId, regions.data, remoteServerId]);

	useEffect(() => {
		if (sel >= items.length) setSel(Math.max(0, items.length - 1));
	}, [items.length, sel]);
	useEffect(() => {
		list.current?.querySelector(".rwx-np-item.sel")?.scrollIntoView({ block: "nearest" });
	}, [sel]);

	const loading = (step === "repo" && (providers.isLoading || repos.isLoading)) || (step === "tpl" && templates.isLoading);
	const st = STEPS[step];

	return (
		<MenuProvider>
			<Head>
				<title>New Project</title>
				<link rel="icon" type="image/svg+xml" href="/rw/favicon.svg" />
			</Head>
			<div className="rw" style={{ height: "100vh" }}>
				<div className="rwx-np">
					<header className="rwx-np-top">
						<Link href="/dashboard" aria-label="Dashboard"><Logo /></Link>
						<span className="v-sep" style={{ marginRight: 16 }} />
						<Menu label="Switch project" triggerClassName="crumb" width={260} trigger={<><Avatar size={20} initial={me.orgName.slice(0, 1)} />New project<ChevronDown className="lucide" /></>}>
							<div className="mlabel">{me.orgName}</div>
							{projects.data?.map((p) => (
								<Link key={p.projectId} className="mi" href={`/project/${p.projectId}`}>
									{p.name}
								</Link>
							))}
							<div className="msep" />
							<Link className="mi sel" href="/new"><Plus className="lucide" />New Project</Link>
						</Menu>
						<nav className="rwx-np-right">
							<Link className="icon-btn" href="/account/notifications" aria-label="Notifications"><Bell className="lucide" /></Link>
							<span className="v-sep" />
							<ServerPill />
							<Link href="/account" aria-label="Account" style={{ borderRadius: 99 }}><Avatar size={24} image={me.image} initial={me.initial} /></Link>
						</nav>
					</header>
					<main className="rwx-np-main">
						<canvas ref={art} className="rwx-np-art" />
						<div className="rwx-np-wrap">
							{(target || st.chip) && step !== "server" ? (
								<div className="rwx-np-chip">{target && multi ? `On ${target.name}` : ""}{target && multi && st.chip ? " · " : ""}{st.chip ?? ""}</div>
							) : step === "server" ? (
								<div className="rwx-np-chip">{st.chip}</div>
							) : null}
							<div className="rwx-np-card" role="dialog" aria-label="Create">
								<label className="rwx-np-input">
									{step === "server" || (step === "root" && !multi) ? (
										<Search className="lucide" />
									) : (
										<button type="button" className="back" aria-label="Back" onClick={() => go(step === "root" ? "server" : "root")}>
											<ArrowLeft className="lucide" style={{ width: 16, height: 16 }} />
										</button>
									)}
									<input
										ref={input}
										role="combobox"
										aria-controls="rwx-np-list"
										aria-expanded="true"
										autoComplete="off"
										spellCheck={false}
										disabled={!!busy}
										value={q}
										placeholder={st.ph}
										onChange={(e) => {
											setQ(e.target.value);
											setSel(0);
										}}
										onKeyDown={(e) => {
											if (e.key === "ArrowDown" || e.key === "ArrowUp") {
												e.preventDefault();
												if (items.length) setSel((s) => (s + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
											} else if (e.key === "Enter") {
												e.preventDefault();
												items[sel]?.run();
											} else if ((e.key === "Escape" || (e.key === "Backspace" && !q)) && step !== "root" && step !== "server") {
												e.preventDefault();
												e.stopPropagation();
												go("root");
											} else if ((e.key === "Escape" || (e.key === "Backspace" && !q)) && step === "root" && multi) {
												e.preventDefault();
												go("server");
											}
										}}
									/>
									{(busy || loading) && <RefreshCw className="lucide rwx-spin" />}
								</label>
								<div className="rwx-np-list" id="rwx-np-list" role="listbox" aria-label="Suggestions" ref={list}>
									{busy ? (
										<div className="rwx-np-empty">{busy}</div>
									) : step === "image" && !q.trim() ? (
										<div className="rwx-np-hint">
											Enter a Docker image from a supported registry
											<div style={{ marginTop: 12, fontSize: 13 }}>Examples</div>
											<ul>
												{EXAMPLES.map((x) => (
													<li key={x} onClick={() => { setQ(x); input.current?.focus(); }}>{x}</li>
												))}
											</ul>
										</div>
									) : items.length ? (
										items.map((it, i) => (
											<div
												key={it.key}
												role="option"
												tabIndex={-1}
												aria-selected={i === sel}
												className={cx("rwx-np-item", i === sel && "sel", it.desc && "two")}
												onMouseMove={() => i !== sel && setSel(i)}
												onClick={it.run}
											>
												{it.icon}
												{it.desc ? (
													<span className="t">
														<span className="tt">{it.label}</span>
														<span className="d">{it.desc}</span>
													</span>
												) : (
													<span className="t">{it.label}</span>
												)}
													{it.cfg && (
													<button type="button" className="rf" onClick={(e) => { e.stopPropagation(); void repos.refetch(); }}>
														<RefreshCw className="lucide" />Refresh
													</button>
												)}
												{it.chev && <ChevronRight className="lucide chev" />}
											</div>
										))
									) : (
										<div className="rwx-np-empty">{loading ? "Loading…" : "No results"}</div>
									)}
								</div>
							</div>
						</div>
					</main>
				</div>
				<CommandPalette />
				<div id="rw-layer" />
			</div>
		</MenuProvider>
	);
}

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	return rwServerSideProps(ctx);
}
