import { Check, ChevronDown, Pencil, Plus, X } from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { api } from "@/utils/api";
import { type CanvasService, cx, isDatabase, type ServiceType } from "../../../lib";
import { Menu } from "../../../ui";
import { useStaged } from "../../staged";

export type Client = ReturnType<typeof api.useUtils>["client"];
export type Detail = Record<string, any>;


/* Staged values outlive the pane (closing it unmounts the tab), so they are kept per stage id. */
const DRAFTS = new Map<string, unknown>();

export type StageInput = {
	name: string;
	label?: string;
	from?: string;
	to?: string;
	value?: unknown;
	apply: () => Promise<unknown>;
	redeploy?: boolean;
	/** The change is to the source itself: deploy fetches it again instead of rebuilding the current checkout. */
	fresh?: boolean;
};

export type SettingsCtx = {
	s: CanvasService;
	d: Detail;
	key: string;
	isDb: boolean;
	c: Client;
	stageSet: (o: StageInput) => void;
	unstage: (name: string) => void;
	staged: (name: string) => boolean;
	stagedNames: (prefix: string) => string[];
	draft: <T>(name: string, real: T) => T;
	update: (patch: Record<string, unknown>) => Promise<unknown>;
	refresh: () => Promise<unknown>;
};

const Ctx = createContext<SettingsCtx | null>(null);
export const SettingsProvider = Ctx.Provider;
export const useSettings = () => {
	const c = useContext(Ctx);
	if (!c) throw new Error("useSettings outside SettingsProvider");
	return c;
};

export const idKeyOf = (type: ServiceType) => (type === "application" ? "applicationId" : `${type}Id`);

type Mutator = { mutate: (input: never) => Promise<unknown> };
const proc = (c: Client, type: ServiceType, name: string) =>
	(c as unknown as Record<string, Record<string, Mutator>>)[type]![name]!;

export function updateService(c: Client, type: ServiceType, id: string, patch: Record<string, unknown>) {
	return proc(c, type, "update").mutate({ [idKeyOf(type)]: id, ...patch } as never);
}

/* Applications and compose stacks rebuild with "redeploy"; databases are re-created with "deploy". */
export function redeployService(c: Client, type: ServiceType, id: string) {
	return proc(c, type, isDatabase(type) ? "deploy" : "redeploy").mutate({ [idKeyOf(type)]: id } as never);
}

export function deployService(c: Client, type: ServiceType, id: string) {
	return proc(c, type, "deploy").mutate({ [idKeyOf(type)]: id } as never);
}

export function useSettingsCtx(s: CanvasService, d: Detail): SettingsCtx {
	const utils = api.useUtils();
	const { stage, discard, pendingFor } = useStaged();
	const key = `${s.type}:${s.id}`;
	const pending = pendingFor(key);
	const sid = (name: string) => `${key}:set:${name}`;
	const c = utils.client;
	const refresh = useCallback(async () => {
		const one = (utils as unknown as Record<string, { one: { invalidate: () => Promise<void> } }>)[s.type];
		await Promise.all([one?.one.invalidate(), utils.rw.canvas.invalidate(), utils.rw.domainCertificates.invalidate()]);
	}, [utils, s.type]);
	return {
		s,
		d,
		key,
		isDb: isDatabase(s.type),
		c,
		refresh,
		update: (patch) => updateService(c, s.type, s.id, patch),
		staged: (name) => pending.some((x) => x.id === sid(name)),
		stagedNames: (prefix) =>
			pending
				.filter((x) => x.id.startsWith(sid(prefix)))
				.map((x) => x.id.slice(sid("").length)),
		draft: <T,>(name: string, real: T) => {
			const id = sid(name);
			const p = pending.find((x) => x.id === id);
			if (!p) return real;
			if (DRAFTS.has(id)) return DRAFTS.get(id) as T;
			return p.value !== undefined ? (p.value as T) : real;
		},
		unstage: (name) => {
			DRAFTS.delete(sid(name));
			discard(sid(name));
		},
		stageSet: (o) => {
			const id = sid(o.name);
			DRAFTS.set(id, o.value);
			stage({
				id,
				serviceKey: key,
				serviceName: s.name,
				label: o.label ?? o.name,
				from: o.from,
				to: o.to,
				value: o.value,
				record: o.apply,
				apply: async () => {
					await o.apply();
					DRAFTS.delete(id);
					await refresh();
				},
				redeploy: o.redeploy === false ? undefined : () => (o.fresh ? deployService : redeployService)(c, s.type, s.id),
			});
		},
	};
}

export type SetDef = {
	id: string;
	title?: string;
	desc?: string;
	descNode?: ReactNode;
	docs?: boolean;
	k?: string;
	note?: ReactNode;
	tight?: boolean;
	body: ReactNode;
};
export type SecDef = { id: string; title: string; icon: ReactNode; red?: boolean; noH1?: boolean; note?: ReactNode; sets: SetDef[] };

export const hay = (x: SetDef) => `${x.title ?? ""} ${x.desc ?? ""} ${x.k ?? ""}`.toLowerCase();

export function SettingBlock({ def, off, mt, danger }: { def: SetDef; off: boolean; mt?: number; danger?: boolean }) {
	const block = (
		<div className={cx("rws-set", off && "rws-off")} style={mt !== undefined ? { marginTop: mt } : undefined} data-set={def.id}>
			{def.title && (
				<header className="rws-hd">
					<span className="rws-t">{def.title}{def.note}</span>
					{(def.desc || def.descNode) && (
						<h2 className="rws-d">
							{def.descNode ?? def.desc}
						</h2>
					)}
				</header>
			)}
			{def.body}
		</div>
	);
	return danger ? <div className={cx("rws-danger", off && "rws-off")}>{block}</div> : block;
}

export function SwBox({ label, on, onChange, note, disabled }: { label: string; on: boolean; onChange?: (v: boolean) => void; note?: ReactNode; disabled?: boolean }) {
	return (
		<button type="button" className="rws-swbox" role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange?.(!on)}>
			<span className={cx("switch", on && "on")} />
			<span className="lbl">{label}</span>
			{note}
		</button>
	);
}

/* Focus a freshly revealed field, e.g. when a "+ Add" button opens its form. */
export function useFocusOnMount<T extends HTMLElement>(on = true, delay = 0) {
	const ref = useRef<T>(null);
	useEffect(() => {
		if (!on) return;
		const t = setTimeout(() => ref.current?.focus(), delay);
		return () => clearTimeout(t);
	}, [on, delay]);
	return ref;
}

/* Inline "value + check/cancel" form revealed under the "+ Something" buttons. */
export function InlineForm({
	initial = "",
	placeholder,
	mono = true,
	primary,
	onSubmit,
	onCancel,
	type,
	extra,
	autoFocus = true,
}: {
	initial?: string;
	placeholder?: string;
	mono?: boolean;
	primary?: string;
	onSubmit: (v: string) => void;
	onCancel?: () => void;
	type?: string;
	extra?: ReactNode;
	autoFocus?: boolean;
}) {
	const [v, setV] = useState(initial);
	const ref = useFocusOnMount<HTMLInputElement>(autoFocus);
	const submit = () => {
		if (!v.trim()) return;
		onSubmit(v.trim());
	};
	return (
		<div className="rws-form">
			<input
				className={cx("rws-input", mono && "mono")}
				placeholder={placeholder}
				value={v}
				type={type}
				ref={ref}
				onChange={(e) => setV(e.target.value)}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						submit();
					}
					if (e.key === "Escape") {
						e.stopPropagation();
						onCancel?.();
					}
				}}
			/>
			{extra}
			<button type="button" className={cx("rws-btn", primary && "pri")} aria-label="Save" onClick={submit}>
				{primary ?? <Check className="lucide" />}
			</button>
			{onCancel && (
				<button type="button" className="rws-btn ghost" aria-label="Cancel" onClick={onCancel}>
					<X className="lucide" />
				</button>
			)}
		</div>
	);
}

/* Dropdowns are exactly as wide as their trigger. */
export function SelectMenu({
	trigger,
	className,
	label,
	children,
	minWidth = 240,
}: {
	trigger: ReactNode;
	className: string;
	label: string;
	children: ReactNode | ((close: () => void) => ReactNode);
	minWidth?: number;
}) {
	const ref = useRef<HTMLDivElement>(null);
	const [w, setW] = useState(minWidth);
	useLayoutEffect(() => {
		const el = ref.current;
		if (!el) return;
		const ro = new ResizeObserver(() => setW(Math.max(minWidth, el.offsetWidth)));
		ro.observe(el);
		return () => ro.disconnect();
	}, [minWidth]);
	return (
		<div ref={ref} className="rws-selwrap" style={{ flex: 1, minWidth: 0, display: "flex" }}>
			<Menu label={label} width={w} triggerClassName={className} trigger={<>{trigger}<ChevronDown className="lucide chev" /></>}>
				{children}
			</Menu>
		</div>
	);
}

/* A text setting: "+ Add" button, inline form while editing, the (staged) value with edit/clear once set. */
export function ValueSetting({
	name,
	label,
	real,
	placeholder,
	add,
	link,
	mono = true,
	clearable = true,
	apply,
	redeploy,
	display,
}: {
	name: string;
	label?: string;
	real: string | null | undefined;
	placeholder?: string;
	add: string;
	link?: ReactNode;
	mono?: boolean;
	clearable?: boolean;
	apply: (v: string | null) => Promise<unknown>;
	redeploy?: boolean;
	display?: (v: string) => ReactNode;
}) {
	const x = useSettings();
	const [editing, setEditing] = useState(false);
	const realV = real ?? "";
	const value = x.draft<string>(name, realV);
	const staged = x.staged(name);
	const commit = (v: string | null) => {
		setEditing(false);
		if ((v ?? "") === realV) return x.unstage(name);
		x.stageSet({ name, label: label ?? name, from: realV || undefined, to: v ?? undefined, value: v ?? "", apply: () => apply(v), redeploy });
	};
	if (editing)
		return <InlineForm initial={value} placeholder={placeholder} mono={mono} onSubmit={commit} onCancel={() => setEditing(false)} />;
	if (!value)
		return link ? (
			<button type="button" className="rws-link" onClick={() => setEditing(true)}>{link}</button>
		) : (
			<button type="button" className={cx("rws-btn", staged && "pur")} onClick={() => setEditing(true)}>
				<Plus className="lucide" />{add}
			</button>
		);
	return (
		<div className={cx("rws-val", staged && "staged", !mono && "sans")}>
			<span title={value}>{display ? display(value) : value}</span>
			<button type="button" className="rws-ibtn" aria-label={`Edit ${label ?? name}`} onClick={() => setEditing(true)}>
				<Pencil className="lucide" />
			</button>
			{clearable && (
				<button type="button" className="rws-ibtn" aria-label={`Remove ${label ?? name}`} onClick={() => commit(null)}>
					<X className="lucide" />
				</button>
			)}
		</div>
	);
}

export function Banner({ kind, children, right }: { kind: "pur" | "blue" | "warn"; children: ReactNode; right?: ReactNode }) {
	return (
		<div className={cx("rws-banner", kind)}>
			{children}
			{right}
		</div>
	);
}

const svg18 = { xmlns: "http://www.w3.org/2000/svg", viewBox: "0 0 24 24", width: 18, height: 18, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

/* Section icons: custom inline SVGs for networking and danger, Lucide paths otherwise. */
export const ICO = {
	source: (
		<svg {...svg18} aria-hidden="true"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6" /></svg>
	),
	networking: (
		<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width={18} height={18} aria-hidden="true">
			<g transform="translate(9 18)" fill="none" stroke="currentColor">
				<rect x={36} width={30} height={28} rx={4} ry={4} strokeWidth={12} />
				<rect y={58} width={30} height={28} rx={4} ry={4} strokeWidth={12} />
				<rect x={74} y={58} width={30} height={28} rx={4} ry={4} strokeWidth={12} />
				<path strokeWidth={11} d="M40 30 20 60M62 30l20 30M34 72h36" />
			</g>
		</svg>
	),
	scale: (
		<svg {...svg18} aria-hidden="true"><circle cx={12} cy={12} r={10} /><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>
	),
	build: (
		<svg {...svg18} aria-hidden="true">
			<path d="m15 12-8.373 8.373a1 1 0 1 1-3-3L12 9" />
			<path d="m18 15 4-4" />
			<path d="m21.5 11.5-1.914-1.914A2 2 0 0 1 19 8.172V7l-2.26-2.26a6 6 0 0 0-4.202-1.756L9 2.96l.92.82A6.18 6.18 0 0 1 12 8.4V10l2 2h1.172a2 2 0 0 1 1.414.586L18.5 14.5" />
		</svg>
	),
	deploy: (
		<svg {...svg18} aria-hidden="true"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z" /></svg>
	),
	danger: (
		<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width={18} height={18} fill="none" aria-hidden="true">
			<path d="m15.202 16.186 3.131-3.649-3.958.588 1.303-5.877-3.661 3.6L10 2.5l-2.017 8.349-3.662-3.601 1.304 5.877-3.958-.588 3.13 3.649m3.25.48L9.5 15l.5-1.5.5 1.5 1.452 1.667" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
		</svg>
	),
	globe: (
		<svg {...svg18} width={20} height={20} aria-hidden="true"><circle cx={12} cy={12} r={10} /><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" /></svg>
	),
};

export const isGitSource = (sourceType?: string | null) =>
	sourceType === "github" || sourceType === "gitlab" || sourceType === "bitbucket" || sourceType === "gitea" || sourceType === "git";

/* Per-provider column names: Dokploy stores each git provider in its own columns. */
export const GIT_FIELDS: Record<string, { repo: string; owner?: string; branch: string; path?: string; label: string }> = {
	github: { repo: "repository", owner: "owner", branch: "branch", path: "buildPath", label: "GitHub" },
	gitlab: { repo: "gitlabRepository", owner: "gitlabOwner", branch: "gitlabBranch", path: "gitlabBuildPath", label: "GitLab" },
	bitbucket: { repo: "bitbucketRepository", owner: "bitbucketOwner", branch: "bitbucketBranch", path: "bitbucketBuildPath", label: "Bitbucket" },
	gitea: { repo: "giteaRepository", owner: "giteaOwner", branch: "giteaBranch", path: "giteaBuildPath", label: "Gitea" },
	git: { repo: "customGitUrl", branch: "customGitBranch", path: "customGitBuildPath", label: "Git" },
};

/* A source counts as connected once its repository column is set (disconnect nulls it). */
export const hasRepo = (d: Detail) => {
	const f = GIT_FIELDS[d.sourceType as string];
	return !!f && !!d[f.repo];
};
