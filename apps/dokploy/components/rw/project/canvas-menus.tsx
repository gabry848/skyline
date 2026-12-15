import { BarChart3, Braces, Check, ChevronRight, CirclePause, Copy, Group as GroupIcon, ImageUp, Network, Play, Plus, X, Settings2, SlidersHorizontal, Spline, Trash2, Zap } from "lucide-react";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { api } from "@/utils/api";
import { type CanvasService, canStart, canStop, cx, isDatabase } from "../lib";
import { useProject } from "./context";
import type { CanvasGroup } from "./canvas-groups";
import { useServicePower } from "./service-power";

export type CanvasMenuTarget = { x: number; y: number } & ({ kind: "service"; key: string } | { kind: "volume"; mountId: string });

export function useOutside(onClose: () => void) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const down = (e: PointerEvent) => {
			if (!ref.current?.contains(e.target as Node)) onClose();
		};
		const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		window.addEventListener("pointerdown", down, true);
		window.addEventListener("keydown", key);
		window.addEventListener("wheel", onClose, { passive: true });
		return () => {
			window.removeEventListener("pointerdown", down, true);
			window.removeEventListener("keydown", key);
			window.removeEventListener("wheel", onClose);
		};
	}, [onClose]);
	return ref;
}

/** Right-click menus of service cards and volumes (Railway's layout, limited to what Skyline can do). */
export type CardActions = {
	groups: CanvasGroup[];
	/** groupId null = leave the current group; "new" = start a new group with this card. */
	onGroup: (key: string, groupId: string | null | "new") => void;
	onDuplicate: (s: CanvasService) => void;
	onIcon: (s: CanvasService) => void;
	onDelete: (s: CanvasService) => void;
};

export function CanvasMenu({ target, onClose, actions }: { target: CanvasMenuTarget; onClose: () => void; actions: CardActions }) {
	const { services, go } = useProject();
	const power = useServicePower();
	const ref = useOutside(onClose);
	const [sub, setSub] = useState<"config" | "group" | null>(null);
	const style: CSSProperties = { left: Math.min(target.x, window.innerWidth - 240), top: Math.min(target.y, window.innerHeight - 400), width: 220 };
	const nav = (path: string) => {
		onClose();
		go(path);
	};

	if (target.kind === "volume") {
		return (
			<div ref={ref} className="menu open" style={style} role="menu">
				<button type="button" className="mi" onClick={() => nav(`/volume/${target.mountId}/metrics`)}><BarChart3 className="lucide" />View Metrics</button>
				<button type="button" className="mi" onClick={() => nav(`/volume/${target.mountId}/settings`)}><Settings2 className="lucide" />View Settings</button>
			</div>
		);
	}

	const s = services.find((x) => `${x.type}:${x.id}` === target.key) as CanvasService | undefined;
	if (!s) return null;
	const base = `/service/${s.type}/${s.id}`;
	// Like Railway: no confirmation here, the deletion is only staged and the card shows it until Deploy.
	const remove = () => {
		onClose();
		actions.onDelete(s);
	};
	const inGroup = actions.groups.find((g) => g.members.includes(target.key));
	const group = (id: string | null | "new") => {
		onClose();
		actions.onGroup(target.key, id);
	};

	return (
		<div ref={ref} className="menu open" style={style} role="menu">
			<div className="cvm-sub" onMouseEnter={() => setSub("group")} onMouseLeave={() => setSub(null)}>
				<button type="button" className={cx("mi", sub === "group" && "sel")} onClick={() => setSub("group")}>
					<GroupIcon className="lucide" />Group<ChevronRight className="lucide right" />
				</button>
				{sub === "group" && (
					<div className="menu open cvm-flyout" role="menu">
						<button type="button" className="mi" onClick={() => group("new")}><Plus className="lucide" />New Group</button>
						{actions.groups.length > 0 && <div className="msep" />}
						{actions.groups.map((g) => (
							<button key={g.id} type="button" className={cx("mi", inGroup?.id === g.id && "sel")} onClick={() => group(g.id)}>
								<span className={cx("cv-swatch", `c-${g.color}`)} />
								<span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.name}</span>
								{inGroup?.id === g.id && <Check className="lucide right" />}
							</button>
						))}
						{inGroup && (
							<>
								<div className="msep" />
								<button type="button" className="mi" onClick={() => group(null)}><X className="lucide" />Remove from group</button>
							</>
						)}
					</div>
				)}
			</div>
			<div className="cvm-sub" onMouseEnter={() => setSub("config")} onMouseLeave={() => setSub(null)}>
				<button type="button" className={cx("mi", sub === "config" && "sel")} onClick={() => setSub("config")}>
					<SlidersHorizontal className="lucide" />Config<ChevronRight className="lucide right" />
				</button>
				{sub === "config" && (
					<div className="menu open cvm-flyout" role="menu">
						<button type="button" className="mi" onClick={() => nav(`${base}/settings`)}>Name</button>
						<div className="msep" />
						<button type="button" className="mi" onClick={() => nav(`${base}/variables`)}>Add Variable</button>
						{!isDatabase(s.type) && (
							<>
								<button type="button" className="mi" onClick={() => { onClose(); go(`${base}/settings`); window.setTimeout(() => { location.hash = "deploy"; }, 50); }}>Start command</button>
								<button type="button" className="mi" onClick={() => { onClose(); go(`${base}/settings`); window.setTimeout(() => { location.hash = "deploy"; }, 50); }}>Healthcheck path</button>
							</>
						)}
					</div>
				)}
			</div>
			<div className="msep" />
			{s.lastDeployment && (
				<button type="button" className="mi" onClick={() => nav(`${base}/deployments`)}><Zap className="lucide" />Latest deploy</button>
			)}
			<button type="button" className="mi" onClick={() => nav(`${base}/variables`)}><Braces className="lucide" />View Variables</button>
			<button type="button" className="mi" onClick={() => nav(`${base}/metrics`)}><BarChart3 className="lucide" />View Metrics</button>
			<button type="button" className="mi" onClick={() => nav(`${base}/settings`)}><Settings2 className="lucide" />View Settings</button>
			<div className="msep" />
			<button type="button" className="mi" onClick={() => { onClose(); actions.onIcon(s); }}><ImageUp className="lucide" />Change Icon</button>
			<button type="button" className="mi" onClick={() => { onClose(); actions.onDuplicate(s); }}><Copy className="lucide" />Duplicate</button>
			<div className="msep" />
			{!power.busyOf(s) && canStart(s) && (
				<button type="button" className="mi" onClick={() => { onClose(); void power.start(s); }}><Play className="lucide" />Start Service</button>
			)}
			{!power.busyOf(s) && canStop(s) && (
				<button type="button" className="mi" onClick={() => { onClose(); power.askStop(s); }}><CirclePause className="lucide" />Stop Service</button>
			)}
			<button type="button" className="mi danger" onClick={remove}><Trash2 className="lucide" />Delete Service</button>
		</div>
	);
}

export type CanvasLayer = "traffic" | "variables";
const LAYER_KEY = "rw:canvas-layer";

export function useCanvasLayer() {
	const [layer, setLayer] = useState<CanvasLayer>(() => {
		try {
			return (localStorage.getItem(LAYER_KEY) as CanvasLayer | null) ?? "variables";
		} catch {
			return "variables";
		}
	});
	const set = (l: CanvasLayer) => {
		setLayer(l);
		try {
			localStorage.setItem(LAYER_KEY, l);
		} catch {}
	};
	return [layer, set] as const;
}

export const LAYERS: { key: CanvasLayer; label: string; desc: string; icon: typeof Network }[] = [
	{ key: "traffic", label: "Network Traffic", desc: "Show traffic between services", icon: Network },
	{ key: "variables", label: "Variable References", desc: "Show variable connections", icon: Spline },
];

export type Box = { x: number; y: number; w: number; h: number };

/** Curve from the facing side of `a` to the facing side of `b`, its end dot and its label anchor. */
export function linkGeometry(a: Box, b: Box) {
	const leftToRight = a.x + a.w / 2 <= b.x + b.w / 2;
	const x1 = leftToRight ? a.x + a.w : a.x;
	const x2 = leftToRight ? b.x : b.x + b.w;
	const y1 = a.y + a.h / 2;
	const y2 = b.y + b.h / 2;
	const dx = Math.max(60, Math.abs(x2 - x1) / 2) * (leftToRight ? 1 : -1);
	return { d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, ex: x2, ey: y2, lx: (x1 + x2) / 2, ly: (y1 + y2) / 2 - 8 };
}

/** Redraws, in place, the links touching `key` from where the cards are on screen right now (also mid-transition). */
export function redrawLinks(root: HTMLElement, key: string, boxOf: (key: string) => Box | null) {
	const k = CSS.escape(key);
	for (const g of root.querySelectorAll<SVGGElement>(`.cv-links g[data-from="${k}"], .cv-links g[data-to="${k}"]`)) {
		const a = boxOf(g.dataset.from!);
		const b = boxOf(g.dataset.to!);
		if (!a || !b) continue;
		const geo = linkGeometry(a, b);
		for (const path of g.querySelectorAll(":scope > path")) path.setAttribute("d", geo.d);
		const end = g.querySelector("circle");
		end?.setAttribute("cx", String(geo.ex));
		end?.setAttribute("cy", String(geo.ey));
		const lbl = g.querySelector("text");
		lbl?.setAttribute("x", String(geo.lx));
		lbl?.setAttribute("y", String(geo.ly));
	}
}

/** Curved links between cards, drawn in canvas coordinates under the cards. */
export function CanvasLinks({ layer, boxOf, environmentId }: { layer: CanvasLayer; boxOf: (key: string) => Box | null; environmentId?: string }) {
	const links = api.rw.canvasLinks.useQuery(
		{ environmentId: environmentId ?? "" },
		{ enabled: !!environmentId, refetchInterval: layer === "traffic" ? 60_000 : false, staleTime: 30_000, retry: false },
	);
	const { services } = useProject();
	const nameOf = (k: string) => services.find((x) => `${x.type}:${x.id}` === k)?.name ?? k;
	const edges =
		layer === "traffic"
			? (links.data?.traffic ?? []).map((t) => ({ from: t.from, to: t.to, label: `${t.connections} conn · :${t.ports.join(", :")}`, title: `${nameOf(t.from)} → ${nameOf(t.to)}: ${t.connections} connections in the last 15 minutes` }))
			: (links.data?.variables ?? []).map((v) => ({
					from: v.from,
					to: v.to,
					label: v.names.join(", "),
					title: `${nameOf(v.from)} → ${nameOf(v.to)}: ${v.names.join(", ")} in ${nameOf(v.from)} points to ${nameOf(v.to)}, so ${nameOf(v.from)} connects to it.`,
				}));
	if (!edges.length) return null;
	return (
		<svg className={cx("cv-links", layer)} aria-hidden="true">
			<defs>
				<marker id="cv-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
					<path d="M 0 1 L 9 5 L 0 9 z" className="arrow" />
				</marker>
			</defs>
			{edges.map((e) => {
				const a = boxOf(e.from);
				const b = boxOf(e.to);
				if (!a || !b) return null;
				const g = linkGeometry(a, b);
				return (
					<g key={`${e.from}>${e.to}`} data-from={e.from} data-to={e.to}>
						<title>{e.title}</title>
						<path className="hit" d={g.d} />
						<path className="edge" d={g.d} markerEnd="url(#cv-arrow)" />
						<circle className="end" cx={g.ex} cy={g.ey} r={3.5} />
						<text className="lbl" x={g.lx} y={g.ly} textAnchor="middle">{e.label}</text>
					</g>
				);
			})}
		</svg>
	);
}
