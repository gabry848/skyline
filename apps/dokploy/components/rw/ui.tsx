import { AnimatePresence, motion } from "motion/react";
import { TriangleAlert } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { cx, EASE, SPRING } from "./lib";

/* Popovers and dialogs render into #rw-layer, which lives inside the .rw root so the scoped styles apply. */
export function Layer({ children }: { children: ReactNode }) {
	const [el, setEl] = useState<HTMLElement | null>(null);
	useEffect(() => setEl(document.getElementById("rw-layer")), []);
	return el ? createPortal(children, el) : null;
}

type MenuCtx = { open: string | null; setOpen: (id: string | null) => void };
const MenuContext = createContext<MenuCtx>({ open: null, setOpen: () => {} });
export function MenuProvider({ children }: { children: ReactNode }) {
	const [open, setOpen] = useState<string | null>(null);
	return <MenuContext.Provider value={{ open, setOpen }}>{children}</MenuContext.Provider>;
}

export function Menu({
	trigger,
	children,
	align = "left",
	width,
	className,
	triggerClassName,
	label,
	nested = false,
}: {
	trigger: ReactNode;
	children: ReactNode | ((close: () => void) => ReactNode);
	align?: "left" | "right";
	width?: number;
	className?: string;
	triggerClassName?: string;
	label?: string;
	nested?: boolean;
}) {
	const id = useId();
	const ctx = useContext(MenuContext);
	const [localOpen, setLocalOpen] = useState(false);
	const open = nested ? localOpen : ctx.open === id;
	const setOpen = (v: boolean) => (nested ? setLocalOpen(v) : ctx.setOpen(v ? id : null));
	const btn = useRef<HTMLButtonElement>(null);
	const pop = useRef<HTMLDivElement>(null);
	const [pos, setPos] = useState({ left: 0, top: 0 });

	useLayoutEffect(() => {
		if (!open || !btn.current) return;
		const r = btn.current.getBoundingClientRect();
		const w = pop.current?.offsetWidth ?? width ?? 220;
		const h = pop.current?.offsetHeight ?? 200;
		let left = align === "right" ? r.right - w : r.left;
		let top = r.bottom + 6;
		if (left + w > innerWidth - 8) left = innerWidth - w - 8;
		if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
		setPos({ left: Math.max(8, left), top });
	}, [open, align, width]);

	useEffect(() => {
		if (!open) return;
		const onDown = (e: MouseEvent) => {
			const t = e.target as Node;
			if (pop.current?.contains(t) || btn.current?.contains(t)) return;
			setOpen(false);
		};
		const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	});

	const close = () => setOpen(false);
	return (
		<>
			<button
				ref={btn}
				type="button"
				aria-label={label}
				aria-expanded={open}
				className={triggerClassName}
				onClick={(e) => {
					e.stopPropagation();
					e.preventDefault();
					setOpen(!open);
				}}
			>
				{trigger}
			</button>
			<Layer>
				<AnimatePresence>
					{open && (
						<motion.div
							ref={pop}
							role="menu"
							className={cx("menu open", className)}
							style={{ left: pos.left, top: pos.top, width, display: "block", animation: "none", zIndex: nested ? 72 : 70 }}
							initial={{ opacity: 0, y: -4, scale: 0.98 }}
							animate={{ opacity: 1, y: 0, scale: 1, transition: { duration: 0.14, ease: EASE.out } }}
							exit={{ opacity: 0, y: -2, scale: 0.99, transition: { duration: 0.1, ease: EASE.in } }}
							onClick={(e) => {
								if ((e.target as HTMLElement).closest(".mi:not([data-keep])")) close();
							}}
						>
							{typeof children === "function" ? children(close) : children}
						</motion.div>
					)}
				</AnimatePresence>
			</Layer>
		</>
	);
}

const DialogTitleContext = createContext<string | undefined>(undefined);

export function Dialog({
	open,
	onClose,
	children,
	size,
	palette = false,
	label,
}: {
	open: boolean;
	onClose: () => void;
	children: ReactNode;
	size?: "wide" | "xl";
	palette?: boolean;
	label?: string;
}) {
	const titleId = useId();
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!open) return;
		const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
		document.addEventListener("keydown", k);
		return () => document.removeEventListener("keydown", k);
	}, [open, onClose]);
	useEffect(() => {
		if (!open) return;
		const prev = document.activeElement as HTMLElement | null;
		const t = setTimeout(() => {
			const el = box.current;
			if (!el) return;
			// Dialogs that build their own header still need a title for screen readers.
			if (!label && !document.getElementById(titleId)) {
				const h = el.querySelector<HTMLElement>("h1, h2, h3");
				if (h && !h.id) h.id = titleId;
			}
			if (el.contains(document.activeElement)) return;
			const first = el.querySelector<HTMLElement>("[autofocus], input:not([disabled]), textarea:not([disabled]), select:not([disabled])");
			(first ?? el).focus();
		}, 30);
		return () => {
			clearTimeout(t);
			if (prev && document.contains(prev)) prev.focus();
		};
	}, [open, label, titleId]);
	const a11y = {
		ref: box,
		role: "dialog" as const,
		"aria-modal": true,
		tabIndex: -1,
		...(label ? { "aria-label": label } : { "aria-labelledby": titleId }),
	};
	return (
		<Layer>
			<AnimatePresence>
				{open && (
					<motion.div
						className="overlay open"
						style={{ animation: "none" }}
						initial={{ opacity: 0 }}
						animate={{ opacity: 1, transition: { duration: palette ? 0.1 : 0.2, ease: palette ? "easeIn" : "linear" } }}
						exit={{ opacity: 0, transition: { duration: 0.15, ease: EASE.in } }}
						onMouseDown={(e) => e.target === e.currentTarget && onClose()}
					>
						{palette ? (
							<div className="palette" style={{ animation: "none" }} {...a11y} aria-label={label ?? "Command palette"} aria-labelledby={undefined}>{children}</div>
						) : (
							<motion.div
								{...a11y}
								className={cx("dialog", size)}
								style={{ animation: "none", outline: "none" }}
								initial={{ opacity: 0, scale: 0.8 }}
								animate={{ opacity: 1, scale: 1, transition: { duration: 0.2, ease: EASE.out } }}
								exit={{ opacity: 0, scale: 0.92, transition: { duration: 0.15, ease: EASE.in } }}
							>
								<DialogTitleContext.Provider value={titleId}>{children}</DialogTitleContext.Provider>
							</motion.div>
						)}
					</motion.div>
				)}
			</AnimatePresence>
		</Layer>
	);
}

export function DialogHead({ title, onClose, danger = false }: { title: ReactNode; onClose: () => void; danger?: boolean }) {
	const titleId = useContext(DialogTitleContext);
	return (
		<div className="dialog-head">
			<h2 id={titleId}>
				{danger && <TriangleAlert className="lucide warn" aria-hidden="true" />}
				{title}
			</h2>
			<button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
				<XIcon />
			</button>
		</div>
	);
}

function XIcon() {
	return (
		<svg className="lucide" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<path d="M18 6 6 18M6 6l12 12" />
		</svg>
	);
}

/* Tab bar with the sliding underline (shared-layout spring, slight overshoot). */
export function Tabs<T extends string>({
	items,
	value,
	onChange,
	hrefFor,
	layoutId,
	className,
	small,
	renderLink,
}: {
	items: { key: T; label: ReactNode }[];
	value: T;
	onChange?: (k: T) => void;
	hrefFor?: (k: T) => string;
	layoutId: string;
	className?: string;
	small?: boolean;
	renderLink?: (k: T, props: { className: string; children: ReactNode }) => ReactNode;
}) {
	return (
		<nav className={cx("tabs has-ind", small && "sm", className)} style={{ position: "relative" }}>
			{items.map((it) => {
				const active = it.key === value;
				const inner = (
					<>
						{it.label}
						{active && (
							<motion.span
								layoutId={layoutId}
								className="tab-ind"
								style={{ opacity: 1, left: 0, right: 0, width: "auto", bottom: -1 }}
								transition={SPRING.tab}
							/>
						)}
					</>
				);
				const cls = cx(active && "active");
				if (renderLink) return <span key={it.key} style={{ position: "relative", display: "inline-flex" }}>{renderLink(it.key, { className: cls, children: inner })}</span>;
				return (
					<button
						key={it.key}
						type="button"
						className={cls}
						style={{ position: "relative" }}
						onClick={() => onChange?.(it.key)}
					>
						{inner}
					</button>
				);
			})}
		</nav>
	);
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange?: (v: boolean) => void; label?: string; disabled?: boolean }) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={on}
			aria-label={label}
			disabled={disabled}
			className={cx("switch", on && "on")}
			data-static="1"
			onClick={() => onChange?.(!on)}
		/>
	);
}

export const Note = ({ children }: { children: ReactNode }) => <span className="note">{children}</span>;

export const Kbd = ({ children }: { children: ReactNode }) => <span className="kbd">{children}</span>;

export function useCopy() {
	return useCallback(async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			/* clipboard can be blocked outside secure contexts */
		}
	}, []);
}
