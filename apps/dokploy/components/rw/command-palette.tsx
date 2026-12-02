import {
	Box,
	ChartNoAxesColumn,
	FileText,
	Folder,
	LayoutGrid,
	Network,
	PanelsTopLeft,
	Plus,
	Search,
	Settings,
	User,
	Users,
} from "lucide-react";
import { useRouter } from "next/router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/utils/api";
import { cx } from "./lib";
import { Dialog } from "./ui";

type Item = { group: string; label: string; icon: ReactNode; run: () => void; right?: string };

export function CommandPalette() {
	const router = useRouter();
	const [open, setOpen] = useState(false);
	const [q, setQ] = useState("");
	const [sel, setSel] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const { data: projects } = api.project.all.useQuery(undefined, { enabled: open });
	const projectId = typeof router.query.projectId === "string" ? router.query.projectId : null;

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				setOpen((v) => !v);
			}
		};
		const onOpen = () => setOpen(true);
		window.addEventListener("keydown", onKey);
		window.addEventListener("rw:cmdk", onOpen);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("rw:cmdk", onOpen);
		};
	}, []);
	useEffect(() => {
		if (open) {
			setQ("");
			setSel(0);
			setTimeout(() => input.current?.focus(), 10);
		}
	}, [open]);

	const items = useMemo<Item[]>(() => {
		const go = (href: string) => () => {
			setOpen(false);
			router.push(href);
		};
		const ic = (I: typeof Folder) => <I className="lucide" />;
		const list: Item[] = [];
		if (projectId) {
			const env = typeof router.query.environmentId === "string" ? `?environmentId=${router.query.environmentId}` : "";
			const base = `/project/${projectId}`;
			list.push(
				{ group: "Project", label: "New Service", icon: ic(Plus), run: () => { setOpen(false); window.dispatchEvent(new CustomEvent("rw:add")); } },
				{ group: "Project", label: "Go to Architecture", icon: ic(Network), run: go(`${base}${env}`) },
				{ group: "Project", label: "Go to Observability", icon: ic(ChartNoAxesColumn), run: go(`${base}/observability${env}`) },
				{ group: "Project", label: "Go to Logs", icon: ic(FileText), run: go(`${base}/logs${env}`) },
				{ group: "Project", label: "Project Settings", icon: ic(Settings), run: go(`${base}/settings${env}`) },
			);
		}
		for (const p of projects ?? []) list.push({ group: "Projects", label: p.name, icon: ic(Folder), run: go(`/project/${p.projectId}`) });
		list.push(
			{ group: "General", label: "New Project", icon: ic(Plus), run: go("/new"), right: "⌘/" },
			{ group: "General", label: "Go to Dashboard", icon: ic(LayoutGrid), run: go("/dashboard") },
			{ group: "General", label: "Go to Templates", icon: ic(PanelsTopLeft), run: go("/workspace/templates") },
			{ group: "General", label: "Go to Sandboxes", icon: ic(Box), run: go("/workspace/sandboxes") },
			{ group: "General", label: "Go to People", icon: ic(Users), run: go("/workspace/people") },
			{ group: "General", label: "Workspace", icon: ic(Settings), run: go("/workspace") },
			{ group: "General", label: "Account", icon: ic(User), run: go("/account") },
		);
		const f = q.trim().toLowerCase();
		return f ? list.filter((i) => i.label.toLowerCase().includes(f)) : list;
	}, [projects, projectId, q, router]);

	let lastGroup = "";
	return (
		<Dialog open={open} onClose={() => setOpen(false)} palette>
			<div className="pal-input">
				<Search className="lucide" style={{ color: "var(--gray-500)" }} />
				<input
					ref={input}
					value={q}
					placeholder={projectId ? "What can we help with?" : "Search projects..."}
					onChange={(e) => { setQ(e.target.value); setSel(0); }}
					onKeyDown={(e) => {
						if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
						if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
						if (e.key === "Enter") items[sel]?.run();
					}}
				/>
			</div>
			<div className="pal-list">
				{items.map((it, i) => {
					const head = it.group !== lastGroup ? <div className="pal-group">{it.group}</div> : null;
					lastGroup = it.group;
					return (
						<div key={`${it.group}-${it.label}`}>
							{head}
							<div className={cx("pal-item", i === sel && "sel")} onMouseEnter={() => setSel(i)} onClick={it.run}>
								{it.icon}
								{it.label}
								{it.right && <span className="right">{it.right}</span>}
							</div>
						</div>
					);
				})}
				{!items.length && <div className="pal-group">No results</div>}
			</div>
		</Dialog>
	);
}
