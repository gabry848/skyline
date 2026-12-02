import {
	Activity,
	Bell,
	BellOff,
	BookOpen,
	Box,
	Check,
	ChartNoAxesColumn,
	ChevronDown,
	EllipsisVertical,
	FileText,
	LayoutGrid,
	Network,
	PanelLeft,
	PanelsTopLeft,
	Plus,
	Power,
	Search,
	Server,
	Settings,
	Settings2,
	User,
	Users,
} from "lucide-react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { motion } from "motion/react";
import { type ReactNode, useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { api } from "@/utils/api";
import { NewWorkspaceDialog, switchWorkspace } from "./pages/workspace/workspace-dialogs";
import { CommandPalette } from "./command-palette";
import { ago, cx, PRODUCT_NAME, SPRING } from "./lib";
import { Menu, MenuProvider } from "./ui";

export function useMe() {
	const { data } = api.user.get.useQuery();
	const { data: org } = api.organization.active.useQuery();
	const u = data?.user;
	const name = u ? `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email : "";
	return {
		user: u,
		role: data?.role,
		name,
		initial: (name || "?").slice(0, 1).toUpperCase(),
		image: u?.image || null,
		orgName: org?.name ?? "Workspace",
	};
}

export function Avatar({ size = 24, image, initial }: { size?: number; image?: string | null; initial: string }) {
	return (
		<span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.45) }}>
			{image ? <img src={image} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : initial}
		</span>
	);
}

export const Logo = ({ size = 24 }: { size?: number }) => (
	<img src="/rw/logo.svg" alt="" className="logo-mark" style={{ width: size, height: size }} draggable={false} />
);

function RwRoot({ children, title }: { children: ReactNode; title?: string }) {
	return (
		<MenuProvider>
			<Head>
				<title>{title ? `${title} · ${PRODUCT_NAME}` : PRODUCT_NAME}</title>
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<link rel="icon" type="image/svg+xml" href="/rw/favicon.svg" />
			</Head>
			<div className="rw" style={{ height: "100vh" }}>
				{children}
				<CommandPalette />
				<div id="rw-layer" />
			</div>
		</MenuProvider>
	);
}

function UserMenu({ trigger, triggerClassName }: { trigger: ReactNode; triggerClassName?: string }) {
	const me = useMe();
	const router = useRouter();
	const { data: orgs } = api.organization.all.useQuery(undefined, { staleTime: 60_000, retry: false });
	const { data: activeOrg } = api.organization.active.useQuery(undefined, { staleTime: 60_000, retry: false });
	const [newWs, setNewWs] = useState(false);
	const role = me.role === "owner" ? "Workspace Owner" : me.role === "admin" ? "Admin" : "Member";
	return (
		<>
			<Menu label={me.name} width={300} className="um" triggerClassName={triggerClassName} trigger={trigger}>
				{(close) => (
					<>
						<div className="um-card">
							<Avatar size={48} image={me.image} initial={me.initial} />
							<b>{me.name}</b>
							<span>{role}</span>
						</div>
						<Link className="mi" href="/account" onClick={close}><User className="lucide" />Account Settings</Link>
						<Link className="mi" href="/workspace" onClick={close}><Settings className="lucide" />Workspace Settings</Link>
						<Link className="mi" href="/workspace/server" onClick={close}><Server className="lucide" />Server</Link>
						<div className="msep" />
						{(orgs ?? [{ id: "current", name: me.orgName }]).map((o) =>
							o.id === activeOrg?.id || (!activeOrg && o.name === me.orgName) ? (
								<Link key={o.id} className="mi" href="/dashboard" onClick={close}>
									<Avatar size={20} initial={o.name.slice(0, 1)} />
									<span className="um-ws">{o.name}</span>
									<Check className="lucide um-check" />
								</Link>
							) : (
								<button key={o.id} type="button" className="mi" onClick={() => void switchWorkspace(o.id)}>
									<Avatar size={20} initial={o.name.slice(0, 1)} />
									<span className="um-ws">{o.name}</span>
								</button>
							),
						)}
						<button type="button" className="mi" onClick={() => { close(); setNewWs(true); }}><Plus className="lucide" />New Workspace</button>
						<div className="msep" />
						<Link className="mi" href="/swagger" onClick={close}><BookOpen className="lucide" />API Reference</Link>
						<div className="msep" />
						<button
							type="button"
							className="mi um-logout"
							onClick={async () => {
								await authClient.signOut();
								router.push("/");
							}}
						>
							Log out
							<Power className="lucide" />
						</button>
					</>
				)}
			</Menu>
			{newWs && <NewWorkspaceDialog onClose={() => setNewWs(false)} />}
		</>
	);
}

function NotificationsMenu() {
	return (
		<Menu
			label="Notifications"
			triggerClassName="icon-btn"
			trigger={<Bell className="lucide" />}
			align="right"
			width={380}
			className="rw-notif"
		>
			<div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: "1px solid var(--gray-200)", margin: -4, marginBottom: 0 }}>
				<b style={{ fontWeight: 600 }}>Notifications</b>
				<Menu nested label="Notification actions" triggerClassName="icon-btn sm" trigger={<EllipsisVertical className="lucide" style={{ transform: "rotate(90deg)" }} />} align="right" width={180}>
					<Link className="mi" href="/account/notifications"><Settings2 className="lucide" />Edit preferences</Link>
				</Menu>
			</div>
			<RecentDeploys />
		</Menu>
	);
}

const DEPLOY_LABEL: Record<string, string> = { done: "Deployed", error: "Failed", running: "Deploying", queued: "Queued", cancelled: "Cancelled" };

function RecentDeploys() {
	const q = api.deployment.allCentralized.useQuery(undefined, { retry: false, refetchInterval: 30_000 });
	const rows = (q.data ?? []).slice(0, 15);
	if (q.isLoading) return <div className="muted" style={{ padding: "32px 24px", textAlign: "center" }}>Loading…</div>;
	if (q.isError || !rows.length)
		return (
			<div className="muted" style={{ padding: "40px 24px", textAlign: "center" }}>
				<BellOff className="lucide" style={{ width: 20, height: 20, marginBottom: 8 }} />
				<div style={{ color: "var(--fg)", fontWeight: 500 }}>{q.isError ? "Could not load recent deployments" : "No deployments yet"}</div>
				<div style={{ marginTop: 4, fontSize: 13 }}>Deploys of every project show up here. Email, Slack and webhook alerts are set up in your preferences.</div>
			</div>
		);
	return (
		<div style={{ maxHeight: 420, overflowY: "auto", padding: "4px 0" }}>
			{rows.map((d) => {
				const svc = d.application ?? d.compose;
				const proj = svc?.environment?.project;
				const failed = d.status === "error";
				const href = proj ? `/project/${proj.projectId}?environmentId=${svc?.environment?.environmentId ?? ""}` : "/dashboard";
				return (
					<Link key={d.deploymentId} className="mi" href={href} style={{ alignItems: "flex-start", gap: 10, padding: "8px 16px" }}>
						<span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, flex: "none", background: failed ? "var(--red, #e5484d)" : d.status === "done" ? "var(--green, #30a46c)" : "var(--gray-500)" }} />
						<span style={{ minWidth: 0, flex: 1 }}>
							<span style={{ display: "block", color: "var(--fg)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
								{DEPLOY_LABEL[d.status ?? ""] ?? d.status} · {svc?.name ?? "Service"}
							</span>
							<span className="muted" style={{ display: "block", fontSize: 12 }}>
								{proj?.name ?? "—"}
								{svc?.environment?.name ? ` / ${svc.environment.name}` : ""} · {ago(d.createdAt)}
							</span>
						</span>
					</Link>
				);
			})}
		</div>
	);
}

export function ServerPill() {
	const { data: version } = api.settings.getDokployVersion.useQuery();
	const { data: ip } = api.settings.getIp.useQuery();
	return (
		<Menu
			label="Server"
			triggerClassName="status-pill neutral"
			trigger={<><span className="dot" />{ip || "server"}</>}
			align="right"
			width={300}
		>
			<div style={{ padding: 12 }}>
				<div className="row" style={{ justifyContent: "space-between", marginBottom: 10 }}><span className="muted">Server</span><b style={{ fontWeight: 600 }}>{ip || "—"}</b></div>
				<div className="row" style={{ justifyContent: "space-between" }}><span className="muted">{PRODUCT_NAME}</span><span>{version || "—"}</span></div>
			</div>
		</Menu>
	);
}

const SETTINGS_ITEMS: [string, string][] = [
	["", "General"],
	["server", "Server"],
	["docker", "Docker"],
	["backups", "Backups"],
	["domains", "Domains"],
	["tokens", "Tokens"],
	["audit-logs", "Audit Logs"],
	["developer", "Developer"],
	["ssh-keys", "SSH Keys"],
];

export function WorkspaceShell({
	active,
	sub,
	title,
	children,
}: {
	active: "projects" | "templates" | "sandboxes" | "people" | "settings" | "account" | "none";
	sub?: string;
	title?: string;
	children: ReactNode;
}) {
	const me = useMe();
	const [settingsOpen, setSettingsOpen] = useState(active === "settings");
	const { data: orgs } = api.organization.all.useQuery(undefined, { staleTime: 60_000, retry: false });
	const { data: activeOrg } = api.organization.active.useQuery(undefined, { staleTime: 60_000, retry: false });
	const [newWs, setNewWs] = useState(false);
	const [navOpen, setNavOpen] = useState(false);
	useEffect(() => {
		if (!navOpen) return;
		document.querySelector<HTMLElement>("#ws-sidebar a[href]")?.focus();
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !document.querySelector(".menu.open, .overlay.open")) setNavOpen(false);
		};
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("keydown", onKey);
			document.querySelector<HTMLElement>(".ws-nav-btn")?.focus();
		};
	}, [navOpen]);
	const item = (href: string, Icon: typeof LayoutGrid, label: string, key: string) => (
		<Link className={cx("side-item", active === key && "active")} href={href}>
			<Icon className="lucide" />
			<span>{label}</span>
		</Link>
	);
	return (
		<RwRoot title={title}>
			<div className={cx("ws", navOpen && "nav-open")}>
				<button type="button" className="ws-scrim" aria-label="Close navigation" tabIndex={-1} onClick={() => setNavOpen(false)} />
				<aside
					className="sidebar"
					id="ws-sidebar"
					onClick={(e) => {
						if ((e.target as HTMLElement).closest("a[href]")) setNavOpen(false);
					}}
				>
					<Link className="logo" href="/dashboard" aria-label={`${PRODUCT_NAME} dashboard`}><Logo /></Link>
					<Menu
						label={me.orgName}
						triggerClassName="ws-switch"
						width={260}
						trigger={
							<>
								<Avatar initial={me.orgName.slice(0, 1)} />
								<span style={{ flex: 1, minWidth: 0 }}>
									<span className="name" style={{ display: "block" }}>{me.orgName}</span>
								</span>
								<ChevronDown className="lucide" style={{ width: 14, height: 14, color: "var(--gray-500)" }} />
							</>
						}
					>
						{(orgs ?? [{ id: "current", name: me.orgName }]).map((o) =>
							o.name === me.orgName || o.id === activeOrg?.id ? (
								<Link key={o.id} className="mi sel" href="/dashboard"><Avatar size={20} initial={o.name.slice(0, 1)} />{o.name}<Check className="lucide" style={{ marginLeft: "auto", width: 14, height: 14 }} /></Link>
							) : (
								<button key={o.id} type="button" className="mi" onClick={() => void switchWorkspace(o.id)}><Avatar size={20} initial={o.name.slice(0, 1)} />{o.name}</button>
							),
						)}
						<div className="msep" />
						<button type="button" className="mi" onClick={() => setNewWs(true)}><Plus className="lucide" />New Workspace</button>
					</Menu>
					<div className="side-sep" />
					<nav className="side-nav">
						{item("/dashboard", LayoutGrid, "Projects", "projects")}
						{item("/workspace/templates", PanelsTopLeft, "Templates", "templates")}
						{item("/workspace/sandboxes", Box, "Sandboxes", "sandboxes")}
					</nav>
					<div className="side-sep" />
					<nav className="side-nav">
						{item("/workspace/people", Users, "People", "people")}
						<button type="button" className={cx("side-item", settingsOpen && "open")} onClick={() => setSettingsOpen((v) => !v)}>
							<Settings className="lucide" />
							<span>Settings</span>
							<ChevronDown className="lucide chev" />
						</button>
						{settingsOpen && (
							<div className="side-sub">
								{SETTINGS_ITEMS.map(([k, l]) => (
									<Link key={k} className={cx("side-item", active === "settings" && (sub ?? "") === k && "active")} href={`/workspace${k ? `/${k}` : ""}`}>
										{l}
									</Link>
								))}
							</div>
						)}
					</nav>
					<div className="side-user">
						<UserMenu trigger={<><Avatar image={me.image} initial={me.initial} /><span>{me.name}</span><EllipsisVertical className="lucide more" /></>} />
					</div>
				</aside>
				<div className="ws-right">
					<header className="ws-header">
						<button type="button" className="icon-btn ws-nav-btn" aria-label="Open navigation" aria-controls="ws-sidebar" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>
							<PanelLeft className="lucide" />
						</button>
						<NotificationsMenu />
						<span className="v-sep" />
						<ServerPill />
					</header>
					<div className="ws-main">{children}</div>
				</div>
			</div>
		{newWs && <NewWorkspaceDialog onClose={() => setNewWs(false)} />}
		</RwRoot>
	);
}

export type ProjectSection = "architecture" | "observability" | "logs" | "settings";
const RAIL: [ProjectSection, string, typeof Network, string][] = [
	["architecture", "", Network, "Architecture"],
	["observability", "/observability", ChartNoAxesColumn, "Observability"],
	["logs", "/logs", FileText, "Logs"],
	["settings", "/settings", Settings, "Settings"],
];

export function ProjectShell({
	projectId,
	projectName,
	environmentId,
	section,
	children,
	activityOpen,
	onToggleActivity,
}: {
	projectId: string;
	projectName: string;
	environmentId?: string;
	section: ProjectSection;
	children: ReactNode;
	activityOpen: boolean;
	onToggleActivity: () => void;
}) {
	const me = useMe();
	const { data: projects } = api.project.all.useQuery();
	const { data: envs } = api.environment.byProjectId.useQuery({ projectId });
	const env = envs?.find((e) => e.environmentId === environmentId) ?? envs?.find((e) => e.isDefault) ?? envs?.[0];
	const q = env ? `?environmentId=${env.environmentId}` : "";
	return (
		<RwRoot title={projectName}>
			<div className={cx("proj", activityOpen && "activity-open")}>
				<header className="proj-top">
					<Link href="/dashboard" aria-label={`${PRODUCT_NAME} dashboard`}><Logo /></Link>
					<span className="v-sep" style={{ marginRight: 16 }} />
					<Menu
						label="Switch project"
						triggerClassName="crumb"
						width={260}
						trigger={<><Avatar size={20} initial={me.orgName.slice(0, 1)} />{projectName}<ChevronDown className="lucide" /></>}
					>
						<div className="mlabel">{me.orgName}</div>
						{projects?.map((p) => (
							<Link key={p.projectId} className={cx("mi", p.projectId === projectId && "sel")} href={`/project/${p.projectId}`}>
								{p.name}
							</Link>
						))}
						<div className="msep" />
						<Link className="mi" href="/new"><Plus className="lucide" />New Project</Link>
					</Menu>
					<span className="crumb-sep">/</span>
					<Menu
						label="Switch environment"
						triggerClassName="crumb"
						width={240}
						trigger={<>{env?.name ?? "…"}<ChevronDown className="lucide" /></>}
					>
						<div className="mlabel">Environments</div>
						{envs?.map((e) => (
							<Link key={e.environmentId} className={cx("mi", e.environmentId === env?.environmentId && "sel")} href={`/project/${projectId}?environmentId=${e.environmentId}`}>
								{e.name}
								{e.environmentId === env?.environmentId && <Check className="lucide" style={{ marginLeft: "auto", width: 14, height: 14 }} />}
							</Link>
						))}
						<div className="msep" />
						<Link className="mi" href={`/project/${projectId}/settings/environments${q}`}><Plus className="lucide" />New Environment</Link>
					</Menu>
					<div className="right">
						<button type="button" className={cx("icon-btn", activityOpen && "on")} aria-label="Toggle activity" onClick={onToggleActivity} style={activityOpen ? { background: "var(--gray-100)", color: "var(--fg)" } : undefined}>
							<Activity className="lucide" />
						</button>
						<NotificationsMenu />
						<span className="v-sep" />
						<ServerPill />
					</div>
				</header>
				<nav className="rail" aria-label="Project navigation">
					{RAIL.map(([key, path, Icon, label]) => (
						<Link key={key} href={`/project/${projectId}${path}${q}`} shallow data-tip={label} aria-label={label} className={cx(section === key && "active")}>
							{section === key && (
								<motion.span layoutId="rw-rail-ind" className="rail-ind" style={{ top: 0, left: 0, zIndex: -1 }} transition={SPRING.rail} />
							)}
							<Icon className="lucide" />
						</Link>
					))}
					<div style={{ marginTop: "auto" }}>
						<UserMenu trigger={<Avatar size={32} image={me.image} initial={me.initial} />} />
					</div>
				</nav>
				<div className="proj-body" id="proj-body">{children}</div>
			</div>
		</RwRoot>
	);
}

export function SearchButton({ placeholder = "Search projects..." }: { placeholder?: string }) {
	return (
		<button type="button" className="search" style={{ width: 224 }} onClick={() => window.dispatchEvent(new CustomEvent("rw:cmdk"))}>
			<Search className="lucide" />
			<span style={{ flex: 1, textAlign: "left" }}>{placeholder}</span>
			<span className="kbd">⌘</span>
			<span className="kbd">K</span>
		</button>
	);
}

export function useHydrated() {
	const [h, setH] = useState(false);
	useEffect(() => setH(true), []);
	return h;
}
