import { ImageUp, RotateCcw, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type CanvasService, EASE, isDatabase, type ServiceType, SPRING } from "../lib";
import { Menu, Tabs } from "../ui";
import { ServiceIcon } from "./canvas";
import { useProject } from "./context";
import { CronRunsPane, type CronTab } from "./cron-pane";
import { DeploymentPane } from "./deployment-pane";
import { RW_KIND_BODIES, RW_KIND_TABS, rwKindOf } from "./rw-kinds";
import { useServiceIcon } from "./service-icon";
import { PowerButton } from "./service-power";
import { TAB_BODIES } from "./tabs";
import { VolumePane } from "./volume-pane";

export const tabsFor = (type: ServiceType) =>
	isDatabase(type)
		? [
				{ key: "deployments", label: "Deployments" },
				{ key: "database", label: "Database" },
				{ key: "backups", label: "Backups" },
				{ key: "variables", label: "Variables" },
				{ key: "metrics", label: "Metrics" },
				{ key: "logs", label: "Logs" },
				{ key: "console", label: "Console" },
				{ key: "settings", label: "Settings" },
			]
		: [
				{ key: "deployments", label: "Deployments" },
				{ key: "variables", label: "Variables" },
				{ key: "metrics", label: "Metrics" },
				{ key: "logs", label: "Logs" },
				{ key: "console", label: "Console" },
				{ key: "settings", label: "Settings" },
			];

/* Pane geometry and motion: enter from +20% (~180px) with opacity, overdamped spring;
   when a deployment pane opens the service pane steps back 24px left/down keeping its bottom edge. */
const ENTER_X = 180;

export function PaneHost() {
	const { route, go } = useProject();
	const pane = route.pane;
	const dpOpen = pane.kind === "service" && !!route.deploymentId;
	const cronOpen = pane.kind === "service" && !route.deploymentId && !!route.cronId;
	const stacked = dpOpen || cronOpen;

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			if (document.querySelector(".menu.open, .overlay.open")) return;
			if (/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)) return;
			if (pane.kind === "service" && (route.deploymentId || route.cronId)) go(`/service/${pane.type}/${pane.id}/${pane.tab}`);
			else if (pane.kind !== "none") go("");
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [pane, route.deploymentId, route.cronId, go]);

	return (
		<AnimatePresence>
			{pane.kind !== "none" && (
				<motion.section
					key="main"
					id="rw-main-pane"
					className="svc-panel"
					style={{ animation: "none", transition: "none" }}
					initial={{ x: ENTER_X, opacity: 0 }}
					animate={{ x: stacked ? -24 : 0, y: stacked ? 24 : 0, bottom: stacked ? 24 : 0, opacity: 1 }}
					exit={{ x: ENTER_X, opacity: 0, transition: { ...SPRING.pane, visualDuration: 0.24 } }}
					transition={SPRING.pane}
				>
					{pane.kind === "service" ? <ServicePane type={pane.type} id={pane.id} tab={pane.tab} /> : pane.kind === "volume" ? <VolumePane mountId={pane.mountId} tab={pane.tab} /> : null}
				</motion.section>
			)}
			{dpOpen && pane.kind === "service" && (
				<motion.section
					key={`dp-${route.deploymentId}`}
					className="dp-panel"
					style={{ animation: "none" }}
					initial={{ x: 24, y: -24, opacity: 0 }}
					animate={{ x: 0, y: 0, opacity: 1 }}
					exit={{ x: 24, y: -24, opacity: 0 }}
					transition={SPRING.stack}
				>
					<DeploymentPane type={pane.type} id={pane.id} deploymentId={route.deploymentId!} tab={route.deploymentTab ?? "deploy"} />
				</motion.section>
			)}
			{cronOpen && pane.kind === "service" && (
				<motion.section
					key={`cron-${route.cronId}`}
					className="dp-panel"
					style={{ animation: "none" }}
					initial={{ x: 24, y: -24, opacity: 0 }}
					animate={{ x: 0, y: 0, opacity: 1 }}
					exit={{ x: 24, y: -24, opacity: 0 }}
					transition={SPRING.stack}
				>
					<CronRunsPane type={pane.type} id={pane.id} scheduleId={route.cronId!} runId={route.cronRun} tab={(route.cronTab === "details" ? "details" : "logs") as CronTab} />
				</motion.section>
			)}
		</AnimatePresence>
	);
}

function ServicePane({ type, id, tab }: { type: ServiceType; id: string; tab: string }) {
	const { findService, go, href, canvas } = useProject();
	const s = findService(type, id);
	// A service can disappear while its pane is open (e.g. a staged new service is discarded). Wait for one
	// fresh canvas load after opening, so a service created a moment ago is not closed by mistake.
	const seenCanvas = useRef(canvas);
	const [waited, setWaited] = useState(false);
	const left = useRef(false);
	useEffect(() => {
		setWaited(false);
		left.current = false;
		const t = setTimeout(() => setWaited(true), 6000);
		return () => clearTimeout(t);
	}, [type, id]);
	const gone = !s && !!canvas && (canvas !== seenCanvas.current || waited);
	// The pane stays mounted through its exit animation and `go` changes on every navigation, so without
	// the guard each render would push the canvas route again.
	useEffect(() => {
		if (!gone || left.current) return;
		left.current = true;
		toast.warning("Service not found", { description: "It may have been deleted." });
		go("");
	}, [gone, go]);
	const kind = s ? rwKindOf(s) : null;
	const tabs = kind ? RW_KIND_TABS[kind] : tabsFor(type);
	const active = kind && !tabs.some((t) => t.key === tab) ? tabs[0]!.key : tab;
	const Body = (kind && RW_KIND_BODIES[kind][active]) || TAB_BODIES[active];
	return (
		<motion.div
			key={`${type}:${id}`}
			style={{ display: "flex", flexDirection: "column", minHeight: 0, flex: 1 }}
			initial={{ opacity: 0, y: 4 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.18, ease: EASE.out }}
		>
			<div className="svc-panel-head">
				<div className="svc-panel-title">
					{s && <ServiceIconMenu s={s} />}
					<h1>{s?.name ?? "…"}</h1>
					{s && <PowerButton s={s} />}
					<Link className="icon-btn" href={href("")} shallow aria-label="Close" onClick={(e) => { e.preventDefault(); go(""); }}>
						<X className="lucide" />
					</Link>
				</div>
				<Tabs
					items={tabs}
					value={active}
					layoutId="rw-svc-tab"
					renderLink={(k, p) => (
						<Link href={href(`/service/${type}/${id}/${k}`)} shallow scroll={false} className={p.className} style={{ position: "relative" }}>
							{p.children}
						</Link>
					)}
				/>
			</div>
			<div className="svc-panel-body" id="svc-panel-body">
				{s && Body ? <Body service={s} /> : <div className="empty">{gone ? "This service no longer exists" : "Loading…"}</div>}
			</div>
		</motion.div>
	);
}

function ServiceIconMenu({ s }: { s: CanvasService }) {
	const icon = useServiceIcon();
	return (
		<Menu label="Change service icon" triggerClassName="svc-ico-btn" trigger={<ServiceIcon s={s} size={32} />} width={200}>
			<button type="button" className="mi" disabled={icon.busy} onClick={() => icon.pick(s)}>
				<ImageUp className="lucide" />
				Upload Icon…
			</button>
			{s.customIcon && (
				<button type="button" className="mi" disabled={icon.busy} onClick={() => icon.reset(s)}>
					<RotateCcw className="lucide" />
					Use Default Icon
				</button>
			)}
		</Menu>
	);
}
