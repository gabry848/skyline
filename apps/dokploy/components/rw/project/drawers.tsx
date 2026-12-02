import { ChevronDown, CircleCheck, CircleX, Loader, Plus } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { ago, cx, SPRING } from "../lib";
import { Menu } from "../ui";
import { useProject } from "./context";

const FILTERS = [
	["all", "All activity"],
	["deploys", "Deployments"],
	["services", "Services"],
] as const;

export function ActivityDrawer({ open }: { open: boolean }) {
	const { services, go } = useProject();
	const [filter, setFilter] = useState<(typeof FILTERS)[number][0]>("all");
	const events = useMemo(() => {
		const ev: { key: string; when: string; svc: (typeof services)[number]; kind: "deploy" | "created"; status?: string | null; title?: string }[] = [];
		for (const s of services) {
			if (s.lastDeployment) ev.push({ key: `d-${s.lastDeployment.deploymentId}`, when: s.lastDeployment.createdAt, svc: s, kind: "deploy", status: s.lastDeployment.status, title: s.lastDeployment.title });
			ev.push({ key: `c-${s.type}-${s.id}`, when: s.createdAt, svc: s, kind: "created" });
		}
		return ev
			.filter((e) => filter === "all" || (filter === "deploys" ? e.kind === "deploy" : e.kind === "created"))
			.sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());
	}, [services, filter]);
	return (
		<AnimatePresence>
			{open && (
				<motion.aside
					className="act-panel rw-act"
					aria-label="Activity"
					initial={{ x: 336, opacity: 0 }}
					animate={{ x: 0, opacity: 1 }}
					exit={{ x: 336, opacity: 0 }}
					transition={SPRING.pane}
				>
					<div className="act-head">
						<h2>Activity</h2>
						<Menu label="Filter activity" triggerClassName="act-filter" width={200} trigger={<>{FILTERS.find(([k]) => k === filter)?.[1]}<ChevronDown className="lucide" /></>}>
							{FILTERS.map(([k, l]) => (
								<button key={k} type="button" className={cx("mi", filter === k && "sel")} onClick={() => setFilter(k)}>{l}</button>
							))}
						</Menu>
					</div>
					<ul className="act-list">
						{events.map((e) => (
							<li key={e.key} className="act-item" onClick={() => go(`/service/${e.svc.type}/${e.svc.id}/deployments`)}>
								<span className="act-ico">
									{e.kind === "created" ? <Plus className="lucide" style={{ color: "var(--blue)" }} /> : e.status === "error" ? <CircleX className="lucide" style={{ color: "var(--red-text)" }} /> : e.status === "running" ? <Loader className="lucide" style={{ color: "var(--blue)" }} /> : <CircleCheck className="lucide" style={{ color: "var(--green-text)" }} />}
								</span>
								<div style={{ minWidth: 0 }}>
									<div className="t1">{e.svc.name}</div>
									<div className="t2" style={{ color: e.kind === "deploy" && e.status === "done" ? "var(--green-text)" : undefined }}>
										{e.kind === "created" ? "Service created" : e.status === "error" ? "Deployment failed" : e.status === "running" ? "Deploying" : "Deployment successful"}
									</div>
									<div className="t3">{ago(e.when)}</div>
								</div>
							</li>
						))}
						{!events.length && <li className="muted" style={{ padding: 16 }}>No activity yet</li>}
					</ul>
				</motion.aside>
			)}
		</AnimatePresence>
	);
}
