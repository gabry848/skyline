import {
	CircleAlert,
	CirclePause,
	Database,
	Grip,
	HardDrive,
	Layers,
	Maximize,
	Minus,
	Play,
	Plus,
	Redo2,
	Undo2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, type CanvasService, cx, type IconSource, iconFor, STATUS_LABEL, statusOf } from "../lib";
import { pixelArt } from "../pixel-art";
import { Menu } from "../ui";
import { AddPalette, ADD_ROOT } from "./add-palette";
import { CARD_H, CARD_W, GRID, layoutCards, type Pos, snapPos, VOL_H } from "./canvas-layout";
import {
	type CanvasGroup,
	GroupFrame,
	GroupMenu,
	groupBox,
	newGroupId,
	useCanvasHistory,
	useGroups,
	withMember,
} from "./canvas-groups";
import { type CardActions, CanvasLinks, CanvasMenu, type CanvasMenuTarget, LAYERS, redrawLinks, useCanvasLayer, useOutside } from "./canvas-menus";
import { useProject } from "./context";
import { CreateDialogs } from "./create-dialogs";
import { useServiceIcon } from "./service-icon";
import { useServicePower } from "./service-power";
import { deletionId, StagedBar, useStaged, useStageDelete, useStageNewService } from "./staged";

const clampZoom = (z: number) => Math.min(2, Math.max(0.25, z));

export function ServiceIcon({ s, size = 24 }: { s: IconSource; size?: number }) {
	const ic = iconFor(s);
	if (ic.kind === "img") return <img className="svc-ico" src={ic.src} alt="" draggable={false} style={{ width: size, height: size }} />;
	// Inline size and stroke: `.rw svg.lucide` would otherwise shrink it to the 16px UI icon size.
	if (ic.kind === "database") return <Database className="svc-ico" style={{ width: size, height: size, strokeWidth: 1.75 }} aria-hidden="true" />;
	return (
		<svg className="svc-ico" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
			<path d="M9 18c-4.51 2-5-2-7-2" />
		</svg>
	);
}

function usePositions(environmentId: string | undefined, services: CanvasService[]) {
	const key = `rw-canvas-pos-${environmentId ?? "none"}`;
	const [saved, setSaved] = useState<Record<string, Pos>>({});
	const [loadedKey, setLoadedKey] = useState<string | null>(null);
	// Before paint, so the first centring already uses the saved positions.
	useLayoutEffect(() => {
		try {
			setSaved(JSON.parse(localStorage.getItem(key) || "{}"));
		} catch {
			setSaved({});
		}
		setLoadedKey(key);
	}, [key]);
	const positions = useMemo(
		() => layoutCards(services.map((s) => ({ key: `${s.type}:${s.id}`, h: CARD_H + s.volumes.length * VOL_H })), saved),
		[services, saved],
	);
	const save = useCallback(
		(next: Record<string, Pos>) => {
			setSaved(next);
			try {
				localStorage.setItem(key, JSON.stringify(next));
			} catch {
				/* storage unavailable: positions kept for this visit only */
			}
		},
		[key],
	);
	return { positions, save, reset: () => save({}), ready: loadedKey === key };
}

export function ProjectCanvas() {
	const { services, route, environmentId, go, serviceHref, canvas } = useProject();
	const { positions, save, reset, ready } = usePositions(environmentId, services);
	const { deleting, discard } = useStaged();
	const stageDelete = useStageDelete();
	const stageNew = useStageNewService();
	const utils = api.useUtils();
	const duplicate = api.rw.duplicateService.useMutation();
	const serviceKeys = useMemo(() => services.map((s) => `${s.type}:${s.id}`), [services]);
	const { groups, saveGroups } = useGroups(environmentId, serviceKeys);
	const groupsRef = useRef(groups);
	groupsRef.current = groups;
	const history = useCanvasHistory(environmentId);
	const [renaming, setRenaming] = useState<string | null>(null);
	const [groupMenu, setGroupMenu] = useState<null | { id: string; x: number; y: number }>(null);
	const closeGroupMenu = useCallback(() => setGroupMenu(null), []);
	const groupMenuRef = useOutside(closeGroupMenu);
	const cv = useRef<HTMLDivElement>(null);
	const inner = useRef<HTMLDivElement>(null);
	const view = useRef({ z: 1, tx: 0, ty: 0 });
	// The environment the view was first centred for; the canvas stays mounted when the environment changes.
	const fittedFor = useRef<string | null>(null);
	const envKey = environmentId ?? "none";
	// Size of the part of the canvas the view was last centred in (left of the pane when one is open).
	const frame = useRef({ w: 0, h: 0 });
	const paneOpen = useRef(false);
	paneOpen.current = route.pane.kind !== "none";
	const [addOpen, setAddOpen] = useState<false | string>(false);
	const [ctx, setCtx] = useState<null | { x: number; y: number }>(null);
	const [cardMenu, setCardMenu] = useState<CanvasMenuTarget | null>(null);
	const closeCardMenu = useCallback(() => setCardMenu(null), []);
	useEffect(() => {
		if (!ctx && !groupMenu) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key !== "Escape") return;
			setCtx(null);
			setGroupMenu(null);
		};
		document.addEventListener("keydown", onKey);
		return () => document.removeEventListener("keydown", onKey);
	}, [ctx, groupMenu]);
	const [layer, setLayer] = useCanvasLayer();
	const posRef = useRef(positions);
	posRef.current = positions;
	// positions being dragged, before they are saved
	const overrides = useRef<Record<string, Pos>>({});
	const posOf = useCallback((k: string): Pos => overrides.current[k] ?? posRef.current[k] ?? { x: 0, y: 0 }, []);

	const selected =
		route.pane.kind === "service"
			? `${route.pane.type}:${route.pane.id}`
			: route.pane.kind === "volume"
				? (() => {
						const pane = route.pane;
						const owner = services.find((s) => s.volumes.some((v) => v.mountId === pane.mountId));
						return owner ? `${owner.type}:${owner.id}` : null;
					})()
				: null;

	const apply = useCallback((animate = false) => {
		const el = inner.current;
		const c = cv.current;
		if (!el || !c) return;
		const { z, tx, ty } = view.current;
		if (animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
			el.classList.add("r-centering");
			c.classList.add("r-centering");
			window.clearTimeout((el as unknown as { _t?: number })._t);
			(el as unknown as { _t?: number })._t = window.setTimeout(() => {
				el.classList.remove("r-centering");
				c.classList.remove("r-centering");
			}, 600);
		}
		el.style.transform = `translate(${tx}px,${ty}px) scale(${z})`;
		// The dots are the snap points, so they pan and zoom with the cards; zoomed far out, every other dot is skipped.
		let step = GRID * z;
		while (step < 12) step *= 2;
		c.style.backgroundSize = `${step}px ${step}px`;
		// radial-gradient draws each dot in the middle of its tile
		c.style.backgroundPosition = `${tx - step / 2}px ${ty - step / 2}px`;
	}, []);

	const heightOf = (s: CanvasService) => CARD_H + s.volumes.length * VOL_H;

	const visibleWidth = useCallback(() => {
		const c = cv.current;
		if (!c) return 0;
		// A closed pane stays in the DOM while it slides out, so the route decides whether it counts.
		const pane = paneOpen.current ? document.getElementById("rw-main-pane") : null;
		// On a phone the pane covers the whole canvas, so there is no visible part to centre in.
		return pane && pane.offsetLeft > 240 ? pane.offsetLeft : c.clientWidth;
	}, []);

	const takeFrame = useCallback(() => {
		frame.current = { w: visibleWidth(), h: cv.current?.clientHeight ?? 0 };
		return frame.current;
	}, [visibleWidth]);

	// Keeps what was in the middle of the visible canvas in the middle when that area changes size.
	const keepMiddle = useCallback(
		(animate: boolean) => {
			const { w, h } = frame.current;
			if (!w) return;
			const next = takeFrame();
			if (next.w === w && next.h === h) return;
			view.current.tx += (next.w - w) / 2;
			view.current.ty += (next.h - h) / 2;
			apply(animate);
		},
		[apply, takeFrame],
	);

	const fit = useCallback((animate = false) => {
		const c = cv.current;
		if (!c || !services.length) return;
		const ps = services.map((s) => ({ s, p: posOf(`${s.type}:${s.id}`) }));
		const minX = Math.min(...ps.map(({ p }) => p.x));
		const minY = Math.min(...ps.map(({ p }) => p.y));
		const maxX = Math.max(...ps.map(({ p }) => p.x + CARD_W));
		const maxY = Math.max(...ps.map(({ p, s }) => p.y + heightOf(s)));
		const { w, h } = takeFrame();
		const z = Math.min(1, (w - 160) / (maxX - minX), (h - 160) / (maxY - minY));
		view.current = { z, tx: (w - (maxX - minX) * z) / 2 - minX * z, ty: (h - (maxY - minY) * z) / 2 - minY * z };
		apply(animate);
	}, [services, apply, posOf, takeFrame]);

	const centerOn = useCallback(
		(key: string, animate: boolean) => {
			const c = cv.current;
			const s = services.find((x) => `${x.type}:${x.id}` === key);
			const p = posOf(key);
			if (!c || !s) return;
			const { w, h } = takeFrame();
			const { z } = view.current;
			view.current = { z, tx: w / 2 - (p.x + CARD_W / 2) * z, ty: h / 2 - (p.y + heightOf(s) / 2) * z };
			apply(animate);
		},
		[services, apply, posOf, takeFrame],
	);

	const lastSelected = useRef<string | null>(null);
	// Centre the cards once their saved positions are known, so a cached canvas does not open off-centre.
	useLayoutEffect(() => {
		if (!ready || !services.length || fittedFor.current === envKey) return;
		fittedFor.current = envKey;
		lastSelected.current = selected;
		if (selected && services.some((s) => `${s.type}:${s.id}` === selected)) {
			view.current.z = 0.9;
			requestAnimationFrame(() => centerOn(selected, false));
		} else fit();
	}, [ready, services, selected, fit, centerOn, envKey]);

	useEffect(() => {
		if (fittedFor.current !== envKey) return;
		const prev = lastSelected.current;
		lastSelected.current = selected;
		if (selected && selected !== prev) requestAnimationFrame(() => centerOn(selected, true));
		else if (!selected && prev) keepMiddle(true);
	}, [selected, centerOn, keepMiddle, envKey]);

	// The canvas also changes size with the window and the activity drawer, which opens after the first centring.
	useEffect(() => {
		const c = cv.current;
		if (!c) return;
		const ro = new ResizeObserver(() => keepMiddle(false));
		ro.observe(c);
		return () => ro.disconnect();
	}, [keepMiddle]);

	useEffect(() => {
		const c = cv.current;
		if (!c) return;
		let pan: null | { x: number; y: number } = null;
		let drag: null | { keys: string[]; x0: number; y0: number; p0: Record<string, Pos>; moved: boolean; el: HTMLElement; id: number } = null;
		let swallow = false;
		// Cards ease between grid cells (left/top transition), so links are redrawn every frame from where the card is on screen.
		let follow: null | { keys: string[]; raf: number; until: number } = null;
		const cardEl = (k: string) => inner.current?.querySelector<HTMLElement>(`.svc-card[data-svc="${CSS.escape(k)}"]`);
		const liveBox = (k: string) => {
			const el = cardEl(k);
			return el ? { x: el.offsetLeft, y: el.offsetTop, w: CARD_W, h: CARD_H } : null;
		};
		const liveFullBox = (k: string) => {
			const el = cardEl(k);
			return el ? { x: el.offsetLeft, y: el.offsetTop, w: CARD_W, h: Number(el.dataset.h ?? CARD_H) } : null;
		};
		const redrawFrames = () => {
			for (const g of groupsRef.current) {
				const el = inner.current?.querySelector<HTMLElement>(`.cv-group[data-group="${CSS.escape(g.id)}"]`);
				const b = el && groupBox(g.members, liveFullBox);
				if (!el || !b) continue;
				el.style.left = `${b.x}px`;
				el.style.top = `${b.y}px`;
				el.style.width = `${b.w}px`;
				el.style.height = `${b.h}px`;
			}
		};
		const tick = () => {
			if (!follow) return;
			if (inner.current) for (const k of follow.keys) redrawLinks(inner.current, k, liveBox);
			redrawFrames();
			if (performance.now() > follow.until) follow = null;
			else follow.raf = requestAnimationFrame(tick);
		};
		const startFollow = (keys: string[]) => {
			if (follow) cancelAnimationFrame(follow.raf);
			follow = { keys, raf: requestAnimationFrame(tick), until: Number.POSITIVE_INFINITY };
		};
		const down = (e: PointerEvent) => {
			if (e.button !== 0) return;
			const t = e.target as HTMLElement;
			const card = t.closest<HTMLElement>("[data-svc]");
			const head = card || t.closest("button,input") ? null : t.closest<HTMLElement>("[data-group-drag]");
			const keys = card ? [card.dataset.svc!] : head ? (groupsRef.current.find((g) => g.id === head.dataset.groupDrag)?.members ?? []) : [];
			if (card || head) {
				const el = (card ?? head)!;
				drag = { keys, x0: e.clientX, y0: e.clientY, p0: Object.fromEntries(keys.map((k) => [k, { ...posOf(k) }])), moved: false, el, id: e.pointerId };
				return;
			}
			if ((e.target as HTMLElement).closest("button,a,input,.empty-create,.canvas-tools,.canvas-add,.staged-bar")) return;
			pan = { x: e.clientX - view.current.tx, y: e.clientY - view.current.ty };
			c.style.cursor = "grabbing";
			inner.current?.classList.remove("r-centering");
			c.classList.remove("r-centering");
		};
		const move = (e: PointerEvent) => {
			if (pan) {
				view.current.tx = e.clientX - pan.x;
				view.current.ty = e.clientY - pan.y;
				apply();
				return;
			}
			if (!drag) return;
			if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
			if (!drag.moved) {
				drag.moved = true;
				try {
					drag.el.setPointerCapture(drag.id);
				} catch {
					/* capture is optional */
				}
				inner.current?.classList.remove("r-centering");
				document.body.classList.add("r-dragging-card");
				startFollow(drag.keys);
			}
			const { z } = view.current;
			const dx = (e.clientX - drag.x0) / z;
			const dy = (e.clientY - drag.y0) / z;
			const first = drag.keys[0];
			if (!first) return;
			const p1 = snapPos({ x: drag.p0[first]!.x + dx, y: drag.p0[first]!.y + dy });
			const prev = overrides.current[first];
			if (prev && prev.x === p1.x && prev.y === p1.y) return;
			// the whole group moves by the same snapped step, so its cards keep their spacing
			const sx = p1.x - drag.p0[first]!.x;
			const sy = p1.y - drag.p0[first]!.y;
			for (const k of drag.keys) {
				const p = { x: drag.p0[k]!.x + sx, y: drag.p0[k]!.y + sy };
				overrides.current[k] = p;
				for (const el of inner.current?.querySelectorAll<HTMLElement>(`[data-svc="${CSS.escape(k)}"]`) ?? []) {
					el.classList.add("dragging");
					el.style.left = `${p.x}px`;
					el.style.top = `${p.y + (el.dataset.vi ? CARD_H + Number(el.dataset.vi) * VOL_H : 0)}px`;
				}
			}
		};
		const up = () => {
			if (pan) {
				pan = null;
				c.style.cursor = "";
			}
			if (!drag) return;
			if (drag.moved) {
				swallow = true;
				window.setTimeout(() => (swallow = false), 0);
				for (const el of inner.current?.querySelectorAll<HTMLElement>(".dragging") ?? []) el.classList.remove("dragging");
				document.body.classList.remove("r-dragging-card");
				const before = drag.p0;
				const after = { ...overrides.current };
				save({ ...posRef.current, ...after });
				overrides.current = {};
				if (follow) follow.until = performance.now() + 150;
				const moved = Object.keys(after).some((k) => before[k] && (before[k]!.x !== after[k]!.x || before[k]!.y !== after[k]!.y));
				if (moved) {
					history.push({
						label: drag.keys.length > 1 ? "Move group" : "Move service",
						undo: () => save({ ...posRef.current, ...before }),
						redo: () => save({ ...posRef.current, ...after }),
					});
				}
			}
			drag = null;
		};
		const click = (e: MouseEvent) => {
			if (swallow) {
				e.preventDefault();
				e.stopPropagation();
				swallow = false;
			}
		};
		const zoomAt = (f: number, px: number, py: number) => {
			const { z, tx, ty } = view.current;
			const nz = clampZoom(z * f);
			// keep the canvas point under (px, py) fixed on screen
			view.current = { z: nz, tx: px - ((px - tx) * nz) / z, ty: py - ((py - ty) * nz) / z };
		};
		const wheel = (e: WheelEvent) => {
			e.preventDefault();
			inner.current?.classList.remove("r-centering");
			c.classList.remove("r-centering");
			if (e.ctrlKey || e.metaKey) {
				const r = c.getBoundingClientRect();
				// Pinch sends small pixel deltas, a mouse wheel ~100 per notch (or lines): clamp so one notch is ~10%.
				const dy = Math.max(-25, Math.min(25, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
				zoomAt(Math.exp(-dy * 0.004), e.clientX - r.left, e.clientY - r.top);
			} else {
				view.current.tx -= e.deltaX;
				view.current.ty -= e.deltaY;
			}
			apply();
		};
		const nodrag = (e: DragEvent) => e.preventDefault();
		c.addEventListener("pointerdown", down);
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", up);
		c.addEventListener("click", click, true);
		c.addEventListener("wheel", wheel, { passive: false });
		c.addEventListener("dragstart", nodrag);
		return () => {
			if (follow) cancelAnimationFrame(follow.raf);
			c.removeEventListener("pointerdown", down);
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", up);
			c.removeEventListener("click", click, true);
			c.removeEventListener("wheel", wheel);
			c.removeEventListener("dragstart", nodrag);
		};
	}, [apply, save, posOf, history.push]);

	useEffect(() => {
		const onAdd = (e: Event) => setAddOpen((e as CustomEvent<{ step?: string } | null>).detail?.step ?? "root");
		window.addEventListener("rw:add", onAdd);
		return () => window.removeEventListener("rw:add", onAdd);
	}, []);

	const zoom = (f: number) => {
		const c = cv.current;
		if (!c) return;
		const { z, tx, ty } = view.current;
		const nz = clampZoom(z * f);
		const px = c.clientWidth / 2;
		const py = c.clientHeight / 2;
		view.current = { z: nz, tx: px - ((px - tx) * nz) / z, ty: py - ((py - ty) * nz) / z };
		apply(true);
	};
	const empty = canvas && !services.length;

	const serviceIcon = useServiceIcon();
	const power = useServicePower();
	const changeGroups = (next: CanvasGroup[], label: string) => {
		const before = groupsRef.current;
		saveGroups(next);
		history.push({ label, undo: () => saveGroups(before), redo: () => saveGroups(next) });
	};

	const actions: CardActions = {
		groups,
		onIcon: serviceIcon.pick,
		onGroup: (key, id) => {
			if (id === "new") {
				const gid = newGroupId();
				changeGroups(withMember(groups, gid, key, { name: `Group ${groups.length + 1}` }), "New group");
				setRenaming(gid);
			} else changeGroups(withMember(groups, id, key), id ? "Add to group" : "Remove from group");
		},
		onDuplicate: (s) => {
			if (!environmentId) return;
			const key = `${s.type}:${s.id}`;
			let copy: { type: CanvasService["type"]; id: string; key: string } | null = null;
			const run = async () => {
				const toastId = toast.loading(`Duplicating ${s.name}…`);
				try {
					const c = await duplicate.mutateAsync({ environmentId, serviceKey: key });
					stageNew(c.type, c.id, c.name);
					save({ ...posRef.current, [c.key]: freeSpotNear(key, heightOf(s)) });
					await utils.rw.canvas.invalidate();
					if (c.skipped.length) toast.warning(`${c.name} staged; not copied:`, { id: toastId, description: c.skipped.join("\n") });
					else toast.success(`${c.name} staged`, { id: toastId, description: "It deploys with the other staged changes." });
					copy = c;
				} catch (e) {
					toast.error(`Could not duplicate ${s.name}`, { id: toastId, description: e instanceof Error ? e.message : String(e) });
					throw e;
				}
			};
			run()
				.then(() =>
					history.push({
						label: "Duplicate service",
						// discarding the staged first deploy deletes the undeployed copy
						undo: () => {
							const c = copy as { type: string; id: string } | null;
							if (c) discard(`new:${c.type}:${c.id}`);
						},
						redo: run,
					}),
				)
				.catch(() => {});
		},
		onDelete: (s) => {
			const key = `${s.type}:${s.id}`;
			stageDelete(s);
			history.push({ label: "Delete service", undo: () => discard(deletionId(key)), redo: () => stageDelete(s) });
		},
	};
	/** Right of the original, else below, left or above it: the first spot that overlaps no card. */
	const freeSpotNear = (key: string, h: number): Pos => {
		const p = posOf(key);
		const gap = 2 * GRID;
		const boxes = services.map((x) => fullBoxOf(`${x.type}:${x.id}`)).filter((b): b is NonNullable<typeof b> => !!b);
		const free = (q: Pos) => !boxes.some((b) => q.x < b.x + b.w + GRID && q.x + CARD_W + GRID > b.x && q.y < b.y + b.h + GRID && q.y + h + GRID > b.y);
		for (let ring = 1; ring <= 6; ring++) {
			const d = ring * (CARD_W + gap);
			const dv = ring * (h + gap);
			for (const q of [{ x: p.x + d, y: p.y }, { x: p.x, y: p.y + dv }, { x: p.x - d, y: p.y }, { x: p.x, y: p.y - dv }, { x: p.x + d, y: p.y + dv }]) {
				if (free(q)) return snapPos(q);
			}
		}
		return snapPos({ x: p.x + CARD_W + gap, y: p.y + gap });
	};
	const openGroup = groupMenu ? groups.find((g) => g.id === groupMenu.id) : undefined;
	const fullBoxOf = (k: string) => {
		const s = services.find((x) => `${x.type}:${x.id}` === k);
		if (!s) return null;
		const p = posOf(k);
		return { x: p.x, y: p.y, w: CARD_W, h: heightOf(s) };
	};

	return (
		<>
			<div
				ref={cv}
				className={cx("canvas", empty && "is-empty")}
				onContextMenu={(e) => {
					e.preventDefault();
					const el = (e.target as HTMLElement).closest<HTMLElement>("[data-svc]");
					const frame = el ? null : (e.target as HTMLElement).closest<HTMLElement>("[data-group]");
					setCtx(null);
					setGroupMenu(null);
					if (frame) {
						setCardMenu(null);
						setGroupMenu({ id: frame.dataset.group!, x: e.clientX, y: e.clientY });
					} else if (el?.dataset.deleted) setCardMenu(null);
					else if (el?.dataset.mount) setCardMenu({ kind: "volume", mountId: el.dataset.mount, x: e.clientX, y: e.clientY });
					else if (el) setCardMenu({ kind: "service", key: el.dataset.svc!, x: e.clientX, y: e.clientY });
					else {
						setCardMenu(null);
						setCtx({ x: e.clientX, y: e.clientY });
					}
				}}
			>
				{empty && <EmptyArt />}
				<div ref={inner} className="canvas-inner">
					{groups.map((g) => {
						const b = groupBox(g.members, fullBoxOf);
						return b ? (
							<GroupFrame
								key={g.id}
								group={g}
								box={b}
								renaming={renaming === g.id}
								onMenu={(x, y) => setGroupMenu({ id: g.id, x, y })}
								onRename={(name) => {
									setRenaming(null);
									if (name && name !== g.name) changeGroups(groups.map((x) => (x.id === g.id ? { ...x, name } : x)), "Rename group");
								}}
							/>
						) : null;
					})}
					<CanvasLinks
						layer={layer}
						environmentId={environmentId}
						boxOf={(k) => {
							if (!services.some((x) => `${x.type}:${x.id}` === k)) return null;
							const p = posOf(k);
							return { x: p.x, y: p.y, w: CARD_W, h: CARD_H };
						}}
					/>
					{services.map((s) => {
						const key = `${s.type}:${s.id}`;
						const p = posOf(key);
						const st = statusOf(s.lastDeployment?.status === "running" ? "running" : s.status);
						const busy = power.busyOf(s);
						const stopped = st === "stopped" && !busy;
						const dom = s.domains[0];
						// a staged deletion leaves the card in place, faded and inert, until Deploy
						const del = deleting(key);
						return (
							<div key={key} style={{ display: "contents" }}>
								<a
									href={del ? undefined : serviceHref(s, "deployments")}
									draggable={false}
									data-svc={key}
									data-h={heightOf(s)}
									data-deleted={del || undefined}
									className={cx("svc-card", s.volumes.length > 0 && "has-volume", selected === key && "selected", stopped && "stopped", del && "deleted")}
									style={{ left: p.x, top: p.y }}
									onClick={(e) => {
										e.preventDefault();
										if (!del) go(`/service/${s.type}/${s.id}/deployments`);
									}}
								>
									{del && <span className="svc-removed">Removed</span>}
									<div>
										<div className="svc-name"><ServiceIcon s={s} /><span>{s.name}</span></div>
										{dom && <div className="svc-domain">{dom.host}</div>}
									</div>
									{del ? (
										<div className="svc-status removed"><CircleAlert className="lucide" />Service will be deleted</div>
									) : busy ? (
										<div className="svc-status deploying"><span className="dot blue" style={{ margin: "0 5px" }} />{busy === "starting" ? "Starting" : "Stopping"}</div>
									) : stopped ? (
										<>
											<div className="svc-status muted"><CirclePause className="lucide" />Stopped{s.stoppedAt && ` · ${ago(s.stoppedAt)}`}</div>
											<button
												type="button"
												className="svc-start"
												aria-label={`Start ${s.name}`}
												title={`Start ${s.name}`}
												onClick={(e) => {
													e.preventDefault();
													e.stopPropagation();
													void power.start(s);
												}}
											>
												<Play className="lucide" />
											</button>
										</>
									) : (
										<div className={cx("svc-status", st === "crashed" && "crashed", st === "offline" && "muted", (st === "deploying" || s.lastDeployment?.status === "running") && "deploying")}>
											{st === "online" ? <span className="ring-dot" /> : <span className={cx("dot", st === "deploying" ? "blue" : st === "crashed" ? "red" : "gray")} style={{ margin: "0 5px" }} />}
											{s.lastDeployment?.status === "running" ? "Deploying" : STATUS_LABEL[st]}
										</div>
									)}
								</a>
								{s.volumes.map((v, i) => (
									<a
										key={v.mountId}
										href={del ? undefined : `#volume-${v.mountId}`}
										draggable={false}
										data-svc={key}
										data-vi={i}
										data-mount={v.mountId}
										data-deleted={del || undefined}
										className={cx("vol-row", route.pane.kind === "volume" && route.pane.mountId === v.mountId && "selected", stopped && "stopped", del && "deleted")}
										style={{ left: p.x, top: p.y + CARD_H + i * VOL_H }}
										onClick={(e) => {
											e.preventDefault();
											if (!del) go(`/volume/${v.mountId}`);
										}}
									>
										<span className="vol-ico"><HardDrive className="lucide" /></span>
										<span className="vol-name">{v.volumeName ?? v.mountPath}</span>
									</a>
								))}
							</div>
						);
					})}
				</div>
			</div>

			{empty && <EmptyCreate onPick={(k) => setAddOpen(k)} />}

			<StagedBar />

			<div className="canvas-tools">
				<div className="tool-group">
					<Menu label="Canvas settings" trigger={<Grip className="lucide" />} align="left">
						<button type="button" className="mi" onClick={() => {
								const before = posRef.current;
								overrides.current = {};
								reset();
								history.push({ label: "Auto layout", undo: () => save(before), redo: reset });
								window.setTimeout(() => fit(true), 0);
							}}>Auto Layout</button>
						<button type="button" className="mi" onClick={() => fit(true)}>Reset Canvas</button>
					</Menu>
				</div>
				<div className="tool-group">
					<button type="button" aria-label="Zoom in" onClick={() => zoom(1.2)}><Plus className="lucide" /></button>
					<button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.2)}><Minus className="lucide" /></button>
					<button type="button" aria-label="Center canvas" onClick={() => fit(true)}><Maximize className="lucide" /></button>
				</div>
				<div className="tool-group">
					<button type="button" aria-label="Undo" title={history.undoLabel ? `Undo ${history.undoLabel.toLowerCase()} (⌘Z)` : "Nothing to undo"} disabled={!history.undoLabel} onClick={history.undo}><Undo2 className="lucide" /></button>
					<button type="button" aria-label="Redo" title={history.redoLabel ? `Redo ${history.redoLabel.toLowerCase()} (⇧⌘Z)` : "Nothing to redo"} disabled={!history.redoLabel} onClick={history.redo}><Redo2 className="lucide" /></button>
				</div>
				<div className="tool-group">
					<Menu label="Visibility layers" trigger={<Layers className="lucide" />} width={280}>
							{LAYERS.map((l) => (
								<button key={l.key} type="button" role="menuitemradio" aria-checked={layer === l.key} className="mi" style={{ height: "auto", padding: "8px 10px", alignItems: "flex-start" }} onClick={() => setLayer(l.key)}>
									<span className={cx("radio", layer === l.key && "on")} style={{ marginTop: 2 }} />
									<span><span style={{ display: "block", color: "var(--fg)" }}>{l.label}</span><span className="muted" style={{ fontSize: 12 }}>{l.desc}</span></span>
								</button>
							))}
						</Menu>
				</div>
			</div>
			<div className="canvas-add">
				<button type="button" className="btn secondary" onClick={() => setAddOpen("root")}><Plus className="lucide" />Add</button>
			</div>

			{ctx && (
				<div className="menu open" role="menu" style={{ left: Math.min(ctx.x, window.innerWidth - 228), top: Math.max(8, Math.min(ctx.y, window.innerHeight - 48 - ADD_ROOT.length * 36)), width: 220 }} onMouseLeave={() => setCtx(null)}>
					<div className="mlabel">Add New Service</div>
					{ADD_ROOT.map((r) => (
						<button key={r.key} type="button" role="menuitem" className="mi" onClick={() => { setCtx(null); setAddOpen(r.key); }}>
							<r.icon className="lucide" />{r.label}
						</button>
					))}
				</div>
			)}

			{cardMenu && <CanvasMenu target={cardMenu} onClose={closeCardMenu} actions={actions} />}
			{groupMenu && openGroup && (
				<GroupMenu
					group={openGroup}
					menuRef={groupMenuRef}
					style={{ left: Math.min(groupMenu.x, window.innerWidth - 240), top: Math.min(groupMenu.y, window.innerHeight - 200), width: 220 }}
					onRename={() => {
						setGroupMenu(null);
						setRenaming(openGroup.id);
					}}
					onColor={(color) => {
						setGroupMenu(null);
						changeGroups(groups.map((x) => (x.id === openGroup.id ? { ...x, color } : x)), "Group colour");
					}}
					onRemove={() => {
						setGroupMenu(null);
						changeGroups(groups.filter((x) => x.id !== openGroup.id), "Remove group");
					}}
				/>
			)}

			<AddPalette step={addOpen} onClose={() => setAddOpen(false)} onStep={(s) => setAddOpen(s)} />
			<CreateDialogs />
		</>
	);
}

function EmptyArt() {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => (ref.current ? pixelArt(ref.current, { px: 4, horizon: 0.9, seed: 23 }) : undefined), []);
	return <canvas ref={ref} className="empty-art" aria-hidden="true" />;
}

function EmptyCreate({ onPick }: { onPick: (k: string) => void }) {
	const [q, setQ] = useState("");
	const items = ADD_ROOT.filter((r) => r.label.toLowerCase().includes(q.toLowerCase()));
	return (
		<div className="empty-create">
			<p className="empty-kicker">This project is empty</p>
			<div className="palette">
				<div className="pal-input">
					<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="What would you like to create?" onKeyDown={(e) => e.key === "Enter" && items[0] && onPick(items[0].key)} />
				</div>
				<div className="pal-list">
					{items.map((r, i) => (
						<div key={r.key} className={cx("pal-item", i === 0 && "sel")} onClick={() => onPick(r.key)}>
							<r.icon className="lucide" />{r.label}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
