import { ChevronRight, EllipsisVertical, Group as GroupIcon, PenLine, Trash2 } from "lucide-react";
import { type CSSProperties, type Ref, useCallback, useEffect, useRef, useState } from "react";
import { cx } from "../lib";

export type Pos = { x: number; y: number };
export type CanvasGroup = { id: string; name: string; color: GroupColor; members: string[] };

export const GROUP_COLORS = ["gray", "blue", "green", "yellow", "red", "purple"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/* Positions and groups are a per-browser layout of the canvas, kept next to each other in
   localStorage like the positions always were. */
const read = <T,>(key: string, fallback: T): T => {
	try {
		const raw = localStorage.getItem(key);
		return raw ? (JSON.parse(raw) as T) : fallback;
	} catch {
		return fallback;
	}
};
const write = (key: string, value: unknown) => {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		/* storage unavailable: the layout is kept for this visit only */
	}
};

export function useGroups(environmentId: string | undefined, serviceKeys: string[]) {
	const key = `rw-canvas-groups-${environmentId ?? "none"}`;
	const [saved, setSaved] = useState<CanvasGroup[]>([]);
	useEffect(() => setSaved(read<CanvasGroup[]>(key, [])), [key]);
	const live = new Set(serviceKeys);
	// a deleted service leaves its group; a group left empty disappears
	const groups = saved.map((g) => ({ ...g, members: g.members.filter((m) => live.has(m)) })).filter((g) => g.members.length);
	const save = useCallback(
		(next: CanvasGroup[]) => {
			setSaved(next);
			write(key, next);
		},
		[key],
	);
	return { groups, savedGroups: saved, saveGroups: save };
}

export const newGroupId = () => Math.random().toString(36).slice(2, 10);

/** The group a service belongs to moves out of any other group first: a card is in one group at most. */
export function withMember(groups: CanvasGroup[], groupId: string | null, member: string, create?: { name: string }) {
	const out = groups.map((g) => ({ ...g, members: g.members.filter((m) => m !== member) }));
	if (create) out.push({ id: groupId ?? newGroupId(), name: create.name, color: "gray", members: [member] });
	else if (groupId) for (const g of out) if (g.id === groupId) g.members.push(member);
	return out.filter((g) => g.members.length);
}

export type HistoryEntry = { label: string; undo: () => unknown; redo: () => unknown };

/** Undo/Redo of what was done on the canvas in this visit: moves, groups, duplicates, staged deletions. */
export function useCanvasHistory(resetKey: string | undefined) {
	const [state, setState] = useState<{ past: HistoryEntry[]; future: HistoryEntry[] }>({ past: [], future: [] });
	const ref = useRef(state);
	ref.current = state;
	useEffect(() => setState({ past: [], future: [] }), [resetKey]);
	const push = useCallback((e: HistoryEntry) => setState((s) => ({ past: [...s.past.slice(-99), e], future: [] })), []);
	const undo = useCallback(() => {
		const e = ref.current.past.at(-1);
		if (!e) return;
		setState((s) => ({ past: s.past.slice(0, -1), future: [...s.future, e] }));
		void e.undo();
	}, []);
	const redo = useCallback(() => {
		const e = ref.current.future.at(-1);
		if (!e) return;
		setState((s) => ({ past: [...s.past, e], future: s.future.slice(0, -1) }));
		void e.redo();
	}, []);
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			const t = e.target as HTMLElement | null;
			if (t?.closest("input,textarea,select,[contenteditable=true],.cm-editor")) return;
			if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
			const k = e.key.toLowerCase();
			if (k === "z" && !e.shiftKey) {
				e.preventDefault();
				undo();
			} else if ((k === "z" && e.shiftKey) || (k === "y" && e.ctrlKey && !e.metaKey)) {
				e.preventDefault();
				redo();
			}
		};
		window.addEventListener("keydown", key);
		return () => window.removeEventListener("keydown", key);
	}, [undo, redo]);
	return {
		push,
		undo,
		redo,
		undoLabel: state.past.at(-1)?.label,
		redoLabel: state.future.at(-1)?.label,
	};
}

export const GROUP_PAD = 24;
export const GROUP_HEAD = 48;

export type GroupBox = { x: number; y: number; w: number; h: number };

export function groupBox(members: string[], boxOf: (key: string) => GroupBox | null): GroupBox | null {
	const boxes = members.map(boxOf).filter((b): b is GroupBox => !!b);
	if (!boxes.length) return null;
	const x0 = Math.min(...boxes.map((b) => b.x));
	const y0 = Math.min(...boxes.map((b) => b.y));
	const x1 = Math.max(...boxes.map((b) => b.x + b.w));
	const y1 = Math.max(...boxes.map((b) => b.y + b.h));
	return { x: x0 - GROUP_PAD, y: y0 - GROUP_PAD - GROUP_HEAD, w: x1 - x0 + 2 * GROUP_PAD, h: y1 - y0 + 2 * GROUP_PAD + GROUP_HEAD };
}

export function GroupFrame({
	group,
	box,
	renaming,
	onRename,
	onMenu,
}: {
	group: CanvasGroup;
	box: GroupBox;
	renaming: boolean;
	onRename: (name: string | null) => void;
	onMenu: (x: number, y: number) => void;
}) {
	const [name, setName] = useState(group.name);
	useEffect(() => setName(group.name), [group.name, renaming]);
	const done = (ok: boolean) => onRename(ok && name.trim() ? name.trim() : null);
	return (
		<div
			className={cx("cv-group", `c-${group.color}`)}
			data-group={group.id}
			style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
		>
			<div className="cv-group-head" data-group-drag={group.id} title="Drag to move the group">
				<GroupIcon className="lucide" />
				{renaming ? (
					<input
						// biome-ignore lint/a11y/noAutofocus: rename starts from the menu, the field is what the user asked for
						autoFocus
						className="cv-group-input"
						value={name}
						onChange={(e) => setName(e.target.value)}
						onBlur={() => done(true)}
						onKeyDown={(e) => {
							if (e.key === "Enter") done(true);
							if (e.key === "Escape") done(false);
						}}
					/>
				) : (
					<span className="cv-group-name">{group.name}</span>
				)}
				<button
					type="button"
					className="cv-group-kebab"
					aria-label="Service group actions"
					onClick={(e) => {
						const r = e.currentTarget.getBoundingClientRect();
						onMenu(r.left, r.bottom + 4);
					}}
				>
					<EllipsisVertical className="lucide" />
				</button>
			</div>
		</div>
	);
}

export function GroupMenu({
	group,
	style,
	menuRef,
	onRename,
	onColor,
	onRemove,
}: {
	group: CanvasGroup;
	style: CSSProperties;
	menuRef: Ref<HTMLDivElement>;
	onRename: () => void;
	onColor: (c: GroupColor) => void;
	onRemove: () => void;
}) {
	const [sub, setSub] = useState(false);
	return (
		<div ref={menuRef} className="menu open" style={style} role="menu">
			<button type="button" className="mi" onClick={onRename}><PenLine className="lucide" />Rename</button>
			<div className="cvm-sub" onMouseEnter={() => setSub(true)} onMouseLeave={() => setSub(false)}>
				<button type="button" className={cx("mi", sub && "sel")} onClick={() => setSub(true)}>
					<span className={cx("cv-swatch", `c-${group.color}`)} />Colour<ChevronRight className="lucide right" />
				</button>
				{sub && (
					<div className="menu open cvm-flyout" role="menu" style={{ width: 160 }}>
						{GROUP_COLORS.map((c) => (
							<button key={c} type="button" className={cx("mi", group.color === c && "sel")} onClick={() => onColor(c)}>
								<span className={cx("cv-swatch", `c-${c}`)} />
								{c[0]!.toUpperCase() + c.slice(1)}
							</button>
						))}
					</div>
				)}
			</div>
			<div className="msep" />
			<button type="button" className="mi danger" onClick={onRemove}><Trash2 className="lucide" />Remove Group</button>
		</div>
	);
}
