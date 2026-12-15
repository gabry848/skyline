import { ChevronDown, LayoutGrid, List, Plus, Star } from "lucide-react";
import type { GetServerSidePropsContext } from "next";
import Link from "next/link";
import { useMemo, useState } from "react";
import { ago, cx, type RouterOutputs } from "@/components/rw/lib";
import { SearchButton, WorkspaceShell } from "@/components/rw/shell";
import { rwServerSideProps } from "@/components/rw/ssr";
import { Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";

type Project = RouterOutputs["project"]["all"][number];
type Env = Project["environments"][number];
const SERVICE_KEYS = ["applications", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"] as const;
const DB_ICON: Record<string, string> = { postgres: "postgresql", mysql: "mysql", mariadb: "mariadb", mongo: "mongodb", redis: "redis", libsql: "sqlite" };

function envServices(env?: Env) {
	if (!env) return [];
	const e = env as unknown as Record<string, { name: string; applicationStatus?: string; composeStatus?: string }[] | undefined>;
	return SERVICE_KEYS.flatMap((k) =>
		(e[k] ?? []).map((s) => ({ key: k, name: s.name, status: s.applicationStatus ?? s.composeStatus ?? "idle" })),
	);
}
const iconSrc = (k: string) => `/rw/icons/${DB_ICON[k] ?? "docker"}.svg`;

/** Services stopped on purpose do not count as a problem. */
function summary(svcs: { status: string }[]) {
	const online = svcs.filter((s) => s.status === "done").length;
	const stopped = svcs.filter((s) => s.status === "stopped").length;
	return {
		dot: online && online + stopped === svcs.length ? "green" : online ? "yellow" : "gray",
		text: svcs.length
			? `${online}/${svcs.length} ${svcs.length === 1 ? "service" : "services"} online${stopped ? ` · ${stopped} stopped` : ""}`
			: "No services",
	};
}

const SORTS = [
	["updated", "Recent Activity"],
	["created", "Creation Date"],
	["alpha", "Alphabetical"],
] as const;

export default function Dashboard() {
	const { data: projects, isLoading } = api.project.all.useQuery();
	const [view, setView] = useState<"grid" | "list">("grid");
	const [sort, setSort] = useState<(typeof SORTS)[number][0]>("updated");
	const [fav, setFav] = useState<Record<string, boolean>>({});

	const list = useMemo(() => {
		const l = [...(projects ?? [])];
		if (sort === "alpha") l.sort((a, b) => a.name.localeCompare(b.name));
		else l.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
		return l.sort((a, b) => Number(!!fav[b.projectId]) - Number(!!fav[a.projectId]));
	}, [projects, sort, fav]);

	const defaultEnv = (p: Project) => p.environments.find((e) => e.isDefault) ?? p.environments[0];
	const count = projects?.length ?? 0;

	return (
		<WorkspaceShell active="projects" title="Dashboard">
			<main className="page">
				<div className="page-head">
					<h1>Projects</h1>
					<SearchButton />
					<Link className="btn primary" href="/new" style={{ width: 80 }}><Plus className="lucide" />New</Link>
				</div>
				<div className="row" style={{ marginBottom: 32 }}>
					<span className="row" style={{ gap: 8 }}><LayoutGrid className="lucide" style={{ color: "var(--gray-500)" }} />{count} {count === 1 ? "Project" : "Projects"}</span>
					<span className="v-sep" />
					<Menu
						label="Project sort"
						triggerClassName="row muted"
						width={220}
						trigger={<span className="row" style={{ gap: 6 }}>Sort By: {SORTS.find(([k]) => k === sort)?.[1]}<ChevronDown className="lucide" style={{ width: 14, height: 14 }} /></span>}
					>
						{SORTS.map(([k, l]) => (
							<button key={k} type="button" className={cx("mi", sort === k && "sel")} onClick={() => setSort(k)}>Sort By: {l}</button>
						))}
					</Menu>
					<span className="grow" />
					<div className="seg" role="radiogroup" aria-label="View display">
						<button type="button" className={cx(view === "grid" && "on")} onClick={() => setView("grid")} aria-label="Grid"><LayoutGrid className="lucide" /></button>
						<button type="button" className={cx(view === "list" && "on")} onClick={() => setView("list")} aria-label="List"><List className="lucide" /></button>
					</div>
				</div>

				{isLoading && <div className="proj-grid">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 288 }} />)}</div>}

				{!isLoading && !count && (
					<div className="empty" style={{ padding: 64 }}>
						<p style={{ margin: "0 0 16px" }}>No projects yet</p>
						<Link className="btn primary" href="/new"><Plus className="lucide" />New Project</Link>
					</div>
				)}

				{view === "grid" ? (
					<div className="proj-grid">
						{list.map((p) => {
							const env = defaultEnv(p);
							const svcs = envServices(env);
							const { dot, text } = summary(svcs);
							return (
								<div key={p.projectId} className="proj-card-wrap">
								<Link className="proj-card" href={`/project/${p.projectId}`} aria-label={`${p.name} · ${env?.name ?? "production"} · ${text}`}>
									<div className="pc-head">
										<span>{p.name}</span>
									</div>
									<div className="pc-canvas">
										{svcs.slice(0, 8).map((s) => (
											<span key={`${s.key}-${s.name}`} className="pc-ico" title={s.name}><img src={iconSrc(s.key)} alt="" draggable={false} /></span>
										))}
										<div className="pc-foot">
											<span className={cx("dot", dot)} />
											{env?.name ?? "production"}<span>·</span>
											{text}
										</div>
									</div>
								</Link>
								<button type="button" className="icon-btn sm pc-fav" aria-label={fav[p.projectId] ? `Remove ${p.name} from favorites` : `Add ${p.name} to favorites`} aria-pressed={!!fav[p.projectId]} onClick={() => setFav((f) => ({ ...f, [p.projectId]: !f[p.projectId] }))}>
									<Star className="lucide" style={fav[p.projectId] ? { fill: "var(--yellow-text)", color: "var(--yellow-text)" } : undefined} />
								</button>
								</div>
							);
						})}
					</div>
				) : (
					<div className="proj-list"><div className="list">
						{list.map((p) => {
							const env = defaultEnv(p);
							const svcs = envServices(env);
							const { dot, text } = summary(svcs);
							return (
								<Link key={p.projectId} className="proj-row" href={`/project/${p.projectId}`} aria-label={`${p.name} · ${env?.name ?? "production"} · ${text}`}>
									<b style={{ fontWeight: 600, width: 220 }}>{p.name}</b>
									<span className="row" style={{ gap: 6 }}>{svcs.slice(0, 6).map((s) => <img key={`${s.key}-${s.name}`} src={iconSrc(s.key)} alt="" style={{ width: 16, height: 16 }} />)}</span>
									<span className="grow" />
									<span className="row muted" style={{ gap: 8, fontSize: 13 }}><span className={cx("dot", dot)} />{env?.name} · {text}</span>
									<span className="muted" style={{ fontSize: 13, width: 120, textAlign: "right" }}>{ago(p.createdAt)}</span>
								</Link>
							);
						})}
					</div></div>
				)}
			</main>
		</WorkspaceShell>
	);
}

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	return rwServerSideProps(ctx);
}
