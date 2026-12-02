import {
	ChevronDown,
	ChevronUp,
	Code,
	Copy,
	CornerLeftUp,
	EllipsisVertical,
	File,
	Folder,
	Plus,
	RefreshCw,
	Save,
	Skull,
	Sparkles,
	SquareTerminal,
	Terminal,
	Timer,
	Trash2,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import { ago, cx, EASE, type RouterOutputs } from "../../lib";
import { Advanced } from "../../pages/workspace/settings-form";
import { PixelHero } from "../../pixel-hero";
import { type CrateState, MAX_CRATES, pixelDunes } from "../../pixel-dunes";
import { Logo } from "../../shell";
import { Dialog, DialogHead, Menu, Tabs, useCopy } from "../../ui";

type Sandbox = RouterOutputs["sandbox"]["list"][number];
type Status = Sandbox["status"];

const STATUS: Record<Status, { cls: string; label: string }> = {
	running: { cls: "active", label: "Running" },
	creating: { cls: "building", label: "Creating" },
	killed: { cls: "removed", label: "Killed" },
	error: { cls: "failed", label: "Error" },
};

function untilText(d: Date | string | null | undefined) {
	if (!d) return "—";
	const ms = new Date(d).getTime() - Date.now();
	if (ms <= 0) return "expired";
	const s = Math.round(ms / 1000);
	if (s < 60) return `in ${s}s`;
	const m = Math.round(s / 60);
	if (m < 60) return `in ${m} min`;
	const h = Math.round(m / 60);
	return h < 24 ? `in ${h}h` : `in ${Math.round(h / 24)}d`;
}

const apiCmd = (origin: string, proc: string, body: string) =>
	`curl -sX POST ${origin}/api/sandbox.${proc} -H "x-api-key: $SKYLINE_API_KEY" -H "Content-Type: application/json" -d '${body}'`;

function agentPrompt(origin: string) {
	return [
		"You can run code in Skyline sandboxes: isolated, short-lived Linux containers.",
		`API base: ${origin}/api (send the header "x-api-key: $SKYLINE_API_KEY").`,
		"- POST /sandbox.create {template?: base|alpine|python|node|bun|deno|go|rust|ruby|java|php, image?, cpu?, memoryMb?, timeoutMs?, networkMode?: isolated|internet} -> {sandboxId, ...}",
		"- POST /sandbox.exec {sandboxId, cmd, cwd?, env?, timeoutMs?} -> {stdout, stderr, exitCode, timedOut}",
		"- POST /sandbox.writeFile {sandboxId, path, content, encoding?: utf8|base64}",
		"- GET /sandbox.readFile?input={sandboxId, path} and /sandbox.listFiles?input={sandboxId, path?}",
		"- POST /sandbox.setTimeout {sandboxId, timeoutMs} to keep it alive, POST /sandbox.kill {sandboxId} when done.",
		"Sandboxes are deleted automatically when idle past their timeout. Files do not survive a kill.",
	].join("\n");
}

export function SandboxesSection() {
	const utils = api.useUtils();
	const copy = useCopy();
	const { data: perms } = api.user.getPermissions.useQuery();
	const list = api.sandbox.list.useQuery(undefined, { refetchInterval: 5000 });
	const [guide, setGuide] = useState(true);
	const [creating, setCreating] = useState(false);
	const [openId, setOpenId] = useState<string | null>(null);
	const [origin, setOrigin] = useState("");
	useEffect(() => setOrigin(window.location.origin), []);

	const all = list.data ?? [];
	const active = all.filter((s) => s.status === "running" || s.status === "creating");
	const stopped = all.filter((s) => s.status === "killed" || s.status === "error");
	const canCreate = !!perms?.sandbox?.create;

	const cards: [typeof Sparkles, string, string, string, string, string][] = [
		[Sparkles, "Agent Prompt", "Give your favorite agent everything it needs to work in sandboxes.", "How to use Skyline sandboxes", agentPrompt(origin), "Copy agent prompt"],
		[Terminal, "CLI", "Create a sandbox from your terminal with an API key.", apiCmd(origin, "create", '{"template":"python"}'), apiCmd(origin, "create", '{"template":"python"}'), "Copy CLI command"],
		[Code, "HTTP API", "Run commands inside a sandbox with `POST /api/sandbox.exec`.", apiCmd(origin, "exec", '{"sandboxId":"<id>","cmd":"python -V"}'), apiCmd(origin, "exec", '{"sandboxId":"<id>","cmd":"python -V"}'), "Copy API command"],
	];

	return (
		<div id="page" className="rwsb-page">
			<div className="rwsb-wrap">
				<header className="rwsb-head">
					<h1>Sandboxes</h1>
					<button type="button" className="btn primary" disabled={!canCreate} title={canCreate ? undefined : "You need the sandbox create permission"} onClick={() => setCreating(true)}>
						<Plus className="lucide" />
						Create Sandbox
					</button>
				</header>
				<SandboxesHero items={all} loading={list.isLoading} guide={guide} onToggleGuide={() => setGuide((v) => !v)} />
				<AnimatePresence initial={false}>
					{guide && (
						<motion.div
							className="rwsb-cards-clip"
							initial={{ height: 0, opacity: 0 }}
							animate={{ height: "auto", opacity: 1, transition: { duration: 0.22, ease: EASE.out } }}
							exit={{ height: 0, opacity: 0, transition: { duration: 0.16, ease: EASE.in } }}
						>
							<div className="rwsb-cards">
								{cards.map(([Icon, title, desc, shown, text, aria]) => (
									<div key={title} className="rwsb-card">
										<span className="ico">
											<Icon className="lucide" />
										</span>
										<h3>{title}</h3>
										<p>{desc.split(/`([^`]+)`/).map((part, i) => (i % 2 ? <code key={part}>{part}</code> : part))}</p>
										<button
											type="button"
											className="rwsb-code"
											aria-label={aria}
											title={shown}
											onClick={async () => {
												await copy(text);
												toast("Copied to clipboard");
											}}
										>
											<span className="txt">{shown}</span>
											<span className="cp">
												<Copy className="lucide" />
											</span>
										</button>
									</div>
								))}
							</div>
						</motion.div>
					)}
				</AnimatePresence>
				<div className="rwsb-active">
					<span className={cx("rwsb-live", active.length > 0 && "on")} aria-hidden="true" />
					Active<span>{active.length}</span>
				</div>
				{active.length ? (
					<SandboxList items={active} onOpen={setOpenId} canCreate={canCreate} canDelete={!!perms?.sandbox?.delete} />
				) : (
					<div className="rwsb-empty">
						<PixelCrate />
						{list.isLoading ? "Loading sandboxes…" : list.error ? list.error.message : "No active sandboxes"}
					</div>
				)}
				{stopped.length > 0 && (
					<>
						<div className="rwsb-active" style={{ marginTop: 32 }}>
							Stopped<span>{stopped.length}</span>
						</div>
						<SandboxList items={stopped} onOpen={setOpenId} canCreate={canCreate} canDelete={!!perms?.sandbox?.delete} />
					</>
				)}
			</div>
			<CreateSandboxDialog
				open={creating}
				onClose={() => setCreating(false)}
				onCreated={async (id) => {
					setCreating(false);
					await utils.sandbox.list.invalidate();
					setOpenId(id);
				}}
			/>
			<SandboxDialog sandboxId={openId} onClose={() => setOpenId(null)} canCreate={canCreate} />
		</div>
	);
}

function SandboxesHero({ items, loading, guide, onToggleGuide }: { items: Sandbox[]; loading: boolean; guide: boolean; onToggleGuide: () => void }) {
	const ref = useRef<HTMLCanvasElement>(null);
	const running = items.filter((s) => s.status === "running");
	const crates: CrateState[] = items.filter((s) => s.status === "running" || s.status === "creating").map((s) => (s.status === "running" ? "running" : "creating"));
	const key = crates.join(",");
	useEffect(() => {
		if (!ref.current) return;
		return pixelDunes(ref.current, { px: 3, seed: 11, crates: key ? (key.split(",") as CrateState[]) : [], robot: true, moonX: 0.6 });
	}, [key]);
	const cpu = running.reduce((n, s) => n + s.cpu, 0);
	const mem = running.reduce((n, s) => n + s.memoryMb, 0);
	const stats: [string, string][] = [
		["Running", String(running.length)],
		["vCPU reserved", cpu ? String(Number(cpu.toFixed(1))) : "0"],
		["Memory reserved", mem >= 1024 ? `${Number((mem / 1024).toFixed(1))} GB` : `${mem} MB`],
	];
	return (
		<section className="rwsb-hero">
			<div className="rwsb-hero-art" aria-hidden="true"><canvas ref={ref} /></div>
			<div className="rwsb-hero-body">
				<p>Isolated, ephemeral Linux containers for agents, builds, and untrusted code, shared by every project of the workspace.</p>
				<dl className="rwsb-stats">
					{stats.map(([k, v]) => (
						<div key={k}>
							<dt>{k}</dt>
							<dd className={cx(loading && "muted")}>{loading ? "—" : v}</dd>
						</div>
					))}
				</dl>
				<button type="button" className="btn" aria-expanded={guide} onClick={onToggleGuide}>
					Get Started
					{guide ? <ChevronUp className="lucide" /> : <ChevronDown className="lucide" />}
				</button>
			</div>
			{crates.length > MAX_CRATES && <span className="rwsb-more">+{crates.length - MAX_CRATES} more</span>}
		</section>
	);
}

const CRATE_PIXELS = [
	"..bbbbbbbbbb..",
	".cccccccccccc.",
	"BBBBBBBBBBBBBB",
	"BNNNNNNNNNNNNB",
	"BOOOOOOOOOOOOB",
	"BNNNNNNNNNNNNB",
	"BNNNNNNNNNNNNB",
	"BOOOOOOOOOOOOB",
	"BBBBBBBBBBBBBB",
];
const CRATE_FILL: Record<string, string> = { b: "#51a2ff", c: "#8ec5ff", B: "#2b7fff", N: "#10285e", O: "#0b3a8c" };

function PixelCrate() {
	return (
		<svg className="rwsb-crate" viewBox="0 0 14 9" width={42} height={27} shapeRendering="crispEdges" aria-hidden="true">
			{CRATE_PIXELS.flatMap((row, y) => [...row].map((ch, x) => (ch === "." ? null : <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill={CRATE_FILL[ch]} />)))}
		</svg>
	);
}

function SandboxList({ items, onOpen, canCreate, canDelete }: { items: Sandbox[]; onOpen: (id: string) => void; canCreate: boolean; canDelete: boolean }) {
	const utils = api.useUtils();
	const kill = api.sandbox.kill.useMutation();
	const remove = api.sandbox.remove.useMutation();
	const [confirm, setConfirm] = useState<{ kind: "kill" | "delete"; sb: Sandbox } | null>(null);
	const run = async () => {
		if (!confirm) return;
		const { kind, sb } = confirm;
		try {
			if (kind === "kill") await kill.mutateAsync({ sandboxId: sb.sandboxId });
			else await remove.mutateAsync({ sandboxId: sb.sandboxId });
			toast.success(kind === "kill" ? `Killed ${sb.name}` : `Deleted ${sb.name}`);
			await utils.sandbox.list.invalidate();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
		setConfirm(null);
	};
	return (
		<div className="rwsb-list">
			<AnimatePresence initial={false}>
				{items.map((sb) => {
					const st = STATUS[sb.status];
					return (
						<motion.div
							key={sb.sandboxId}
							layout
							className="rwsb-row"
							initial={{ opacity: 0 }}
							animate={{ opacity: 1 }}
							exit={{ opacity: 0, transition: { duration: 0.12 } }}
							onClick={(e) => {
								if (!(e.target as HTMLElement).closest("button")) onOpen(sb.sandboxId);
							}}
						>
							<span className={cx("badge", st.cls)}>{st.label}</span>
							<span className="rwsb-main">
								<span className="nm">{sb.name}</span>
								<span className="sub mono">{sb.template ?? sb.image}</span>
							</span>
							<span className="rwsb-meta">
								{sb.cpu} vCPU · {sb.memoryMb} MB
							</span>
							<span className="rwsb-meta" title={sb.expiresAt ? new Date(sb.expiresAt).toLocaleString("en-US") : undefined}>
								{sb.status === "running" ? `Expires ${untilText(sb.expiresAt)}` : sb.killedAt ? `Stopped ${ago(sb.killedAt)}` : ago(sb.createdAt)}
							</span>
							<button type="button" className="btn sm" onClick={() => onOpen(sb.sandboxId)}>
								Open
							</button>
							<Menu label="Sandbox actions" triggerClassName="icon-btn" trigger={<EllipsisVertical className="lucide" />} align="right" width={200}>
								<button type="button" className="mi" onClick={() => onOpen(sb.sandboxId)}>
									<Terminal className="lucide" />
									Open console
								</button>
								{sb.status === "running" && canCreate && (
									<button type="button" className="mi danger" onClick={() => setConfirm({ kind: "kill", sb })}>
										<Skull className="lucide" />
										Kill
									</button>
								)}
								{canDelete && (
									<button type="button" className="mi danger" onClick={() => setConfirm({ kind: "delete", sb })}>
										<Trash2 className="lucide" />
										Delete
									</button>
								)}
							</Menu>
						</motion.div>
					);
				})}
			</AnimatePresence>
			<Dialog open={!!confirm} onClose={() => setConfirm(null)}>
				<DialogHead title={confirm?.kind === "kill" ? "Kill sandbox" : "Delete sandbox"} danger onClose={() => setConfirm(null)} />
				<div className="dialog-body">
					<p className="muted" style={{ margin: 0 }}>
						{confirm?.kind === "kill"
							? `The container of "${confirm?.sb.name}" will be stopped and removed. Files inside it are lost.`
							: `Removes "${confirm?.sb.name}" and its container if it is still running.`}
					</p>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={() => setConfirm(null)}>
						Cancel
					</button>
					<button type="button" className="btn danger" disabled={kill.isPending || remove.isPending} onClick={run}>
						{confirm?.kind === "kill" ? "Kill" : "Delete"}
					</button>
				</div>
			</Dialog>
		</div>
	);
}

const CPU_OPTS = [0.5, 1, 2, 4];
const MEM_OPTS = [256, 512, 1024, 2048, 4096];

function CreateSandboxDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
	const templates = api.sandbox.templates.useQuery(undefined, { enabled: open });
	const { data: servers } = api.server.withSSHKey.useQuery(undefined, { enabled: open });
	const { data: web } = api.settings.getWebServerSettings.useQuery(undefined, { enabled: open });
	const create = api.sandbox.create.useMutation();
	const [name, setName] = useState("");
	const [template, setTemplate] = useState("python");
	const [cpu, setCpu] = useState(1);
	const [mem, setMem] = useState(512);
	const [minutes, setMinutes] = useState("5");
	const [net, setNet] = useState<"isolated" | "internet">("isolated");
	const [serverId, setServerId] = useState<string | null>(null);
	const remoteOnly = !!web?.remoteServersOnly;
	useEffect(() => {
		if (!open) return;
		setName("");
		setTemplate("python");
		setCpu(1);
		setMem(512);
		setMinutes("5");
		setNet("isolated");
		setServerId(null);
	}, [open]);
	useEffect(() => {
		if (open && remoteOnly && !serverId && servers?.[0]) setServerId(servers[0].serverId);
	}, [open, remoteOnly, serverId, servers]);
	const tpl = templates.data?.find((t) => t.name === template);
	const serverName = serverId ? servers?.find((s) => s.serverId === serverId)?.name ?? serverId : "Skyline server";
	const submit = async () => {
		const m = Number(minutes);
		if (!(m >= 1 && m <= 1440)) {
			toast.error("Timeout must be between 1 and 1440 minutes");
			return;
		}
		try {
			const sb = await create.mutateAsync({
				name: name.trim() || undefined,
				template: template as never,
				serverId,
				cpu,
				memoryMb: mem,
				timeoutMs: Math.round(m * 60_000),
				networkMode: net,
			});
			toast.success(`Created ${sb.name}`);
			onCreated(sb.sandboxId);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<PixelHero seed={7} scene="dunes">
				<span className="tile">
					<Logo size={28} />
				</span>
				<span className="wire" />
				<span className="tile">
					<SquareTerminal className="lucide" />
				</span>
			</PixelHero>
			<DialogHead title="Create Sandbox" onClose={onClose} />
			<div className="dialog-body">
				<div className="rwsb-grid2">
					<div>
						<span className="field-label">Template</span>
						<Menu
							label="Template"
							triggerClassName="select input sm rwsb-select rwsb-tplsel"
							width={360}
							className="rwsb-tplmenu"
							trigger={
								<>
									<span>
										<b>{tpl?.name ?? template}</b>
										{tpl?.image && <i className="mono">{tpl.image}</i>}
									</span>
									<ChevronDown className="lucide" />
								</>
							}
						>
							{(templates.data ?? []).map((t) => (
								<button key={t.name} type="button" className={cx("mi", template === t.name && "sel")} onClick={() => setTemplate(t.name)}>
									<b>{t.name}</b>
									<span className="right mono">{t.image}</span>
								</button>
							))}
							{templates.isLoading && <div className="mlabel">Loading…</div>}
						</Menu>
					</div>
					<div>
						<label className="field-label" htmlFor="rwsb-name">
							Name
						</label>
						<input id="rwsb-name" className="input sm" placeholder="my-sandbox" value={name} onChange={(e) => setName(e.target.value)} />
					</div>
					<div>
						<span className="field-label">CPU</span>
						<div className="seg rwsb-seg">
							{CPU_OPTS.map((c) => (
								<button key={c} type="button" className={cx(cpu === c && "on")} onClick={() => setCpu(c)}>
									{c} vCPU
								</button>
							))}
						</div>
					</div>
					<div>
						<span className="field-label">Memory</span>
						<div className="seg rwsb-seg">
							{MEM_OPTS.map((m) => (
								<button key={m} type="button" className={cx(mem === m && "on")} onClick={() => setMem(m)}>
									{m >= 1024 ? `${m / 1024} GB` : `${m} MB`}
								</button>
							))}
						</div>
					</div>
				</div>
				<Advanced open={false}>
					<div className="rwsb-grid2">
						<div>
							<label className="field-label" htmlFor="rwsb-timeout">
								Idle timeout (minutes)
							</label>
							<input id="rwsb-timeout" className="input sm" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/[^0-9.]/g, ""))} />
						</div>
						<div>
							<span className="field-label">Server</span>
							<Menu
								label="Server"
								triggerClassName="select input sm rwsb-select"
								width={300}
								trigger={
									<>
										<span>{serverName}</span>
										<ChevronDown className="lucide" />
									</>
								}
							>
								{!remoteOnly && (
									<button type="button" className={cx("mi", !serverId && "sel")} onClick={() => setServerId(null)}>
										Skyline server
									</button>
								)}
								{(servers ?? []).map((s) => (
									<button key={s.serverId} type="button" className={cx("mi", serverId === s.serverId && "sel")} onClick={() => setServerId(s.serverId)}>
										{s.name}
									</button>
								))}
							</Menu>
						</div>
					</div>
					<span className="field-label">Network</span>
					<div className="rwsp-seg-sm" role="radiogroup" aria-label="Network">
						{(["isolated", "internet"] as const).map((n) => (
							<button type="button" key={n} role="radio" aria-checked={net === n} className={cx(net === n && "on")} onClick={() => setNet(n)}>
								{n === "isolated" ? "Isolated" : "Internet access"}
							</button>
						))}
					</div>
				</Advanced>
			</div>
			<div className="dialog-foot">
				<div className="eq-btns">
					<button type="button" className="btn" onClick={onClose}>
						Cancel
					</button>
					<button type="button" className="btn primary" disabled={create.isPending} onClick={submit}>
						{create.isPending ? "Creating…" : "Create Sandbox"}
					</button>
				</div>
			</div>
		</Dialog>
	);
}

type DTab = "console" | "files" | "details";

function SandboxDialog({ sandboxId, onClose, canCreate }: { sandboxId: string | null; onClose: () => void; canCreate: boolean }) {
	const one = api.sandbox.one.useQuery({ sandboxId: sandboxId ?? "" }, { enabled: !!sandboxId, refetchInterval: 5000 });
	const [tab, setTab] = useState<DTab>("console");
	useEffect(() => {
		if (sandboxId) setTab("console");
	}, [sandboxId]);
	const sb = one.data;
	const running = sb?.status === "running";
	return (
		<Dialog open={!!sandboxId} onClose={onClose} size="xl">
			<DialogHead
				title={
					<span className="row" style={{ gap: 10 }}>
						{sb?.name ?? "Sandbox"}
						{sb && <span className={cx("badge", STATUS[sb.status].cls)}>{STATUS[sb.status].label}</span>}
					</span>
				}
				onClose={onClose}
			/>
			<div className="rwsb-dtabs">
				<Tabs<DTab>
					layoutId="rwsb-dtab"
					value={tab}
					onChange={setTab}
					items={[
						{ key: "console", label: "Console" },
						{ key: "files", label: "Files" },
						{ key: "details", label: "Details" },
					]}
				/>
			</div>
			<div className="dialog-body rwsb-dbody">
				{!sb ? (
					<div className="muted">{one.error?.message ?? "Loading…"}</div>
				) : tab === "console" ? (
					canCreate ? <SandboxConsole sandboxId={sb.sandboxId} enabled={running} workdir={sb.workdir} /> : <div className="muted">You need the sandbox create permission to run commands.</div>
				) : tab === "files" ? (
					<SandboxFiles sandboxId={sb.sandboxId} enabled={running} workdir={sb.workdir} canWrite={canCreate} />
				) : (
					<SandboxDetails sb={sb} canCreate={canCreate} />
				)}
			</div>
		</Dialog>
	);
}

type Line = { kind: "cmd" | "stdout" | "stderr" | "exit" | "error" | "info"; text: string };

function SandboxConsole({ sandboxId, enabled, workdir }: { sandboxId: string; enabled: boolean; workdir: string }) {
	const [lines, setLines] = useState<Line[]>([]);
	const [cmd, setCmd] = useState("");
	const [busy, setBusy] = useState(false);
	const [connected, setConnected] = useState(false);
	const [cwd, setCwd] = useState(workdir);
	const [hist, setHist] = useState<string[]>([]);
	const [hi, setHi] = useState(-1);
	const ws = useRef<WebSocket | null>(null);
	const out = useRef<HTMLDivElement>(null);
	const cdPending = useRef(false);

	const append = useCallback((l: Line) => {
		setLines((prev) => {
			const last = prev[prev.length - 1];
			if (last && (l.kind === "stdout" || l.kind === "stderr") && last.kind === l.kind && !last.text.endsWith("\n")) {
				return [...prev.slice(0, -1), { ...last, text: last.text + l.text }];
			}
			return [...prev, l].slice(-2000);
		});
	}, []);

	useEffect(() => setCwd(workdir), [workdir]);
	useEffect(() => {
		if (!enabled) return;
		const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
		const sock = new WebSocket(`${proto}//${window.location.host}/sandbox-exec?sandboxId=${encodeURIComponent(sandboxId)}`);
		ws.current = sock;
		sock.onopen = () => setConnected(true);
		sock.onclose = (e) => {
			setConnected(false);
			setBusy(false);
			if (e.code >= 4000) append({ kind: "error", text: e.reason || "Connection closed" });
		};
		sock.onmessage = (e) => {
			let m: { type: string; data?: string; exitCode?: number; timedOut?: boolean; message?: string };
			try {
				m = JSON.parse(e.data as string);
			} catch {
				return;
			}
			if (m.type === "stdout" && cdPending.current) {
				const dir = (m.data ?? "").trim().split("\n").pop();
				if (dir?.startsWith("/")) setCwd(dir);
				return;
			}
			if (m.type === "stdout") append({ kind: "stdout", text: m.data ?? "" });
			else if (m.type === "stderr") append({ kind: "stderr", text: m.data ?? "" });
			else if (m.type === "exit") {
				if (!cdPending.current || m.exitCode) append({ kind: "exit", text: m.timedOut ? `[timed out, exit code ${m.exitCode}]` : `[exit code ${m.exitCode}]` });
				cdPending.current = false;
				setBusy(false);
			} else if (m.type === "error") {
				append({ kind: "error", text: m.message ?? "Error" });
				cdPending.current = false;
				setBusy(false);
			}
		};
		return () => {
			sock.close();
			ws.current = null;
		};
	}, [sandboxId, enabled, append]);

	useEffect(() => {
		out.current?.scrollTo({ top: out.current.scrollHeight });
	}, [lines]);

	const run = () => {
		const c = cmd.trim();
		const sock = ws.current;
		if (!c || !sock || sock.readyState !== WebSocket.OPEN || busy) return;
		if (c === "clear") {
			setLines([]);
			setCmd("");
			return;
		}
		append({ kind: "cmd", text: `${cwd} $ ${c}` });
		setHist((h) => [...h.filter((x) => x !== c), c].slice(-100));
		setHi(-1);
		setBusy(true);
		setCmd("");
		const cd = /^cd(\s+(.*))?$/.exec(c);
		// each exec is a fresh `sh -c`, so `cd` is emulated by resolving the directory and keeping it as cwd
		cdPending.current = !!cd;
		sock.send(JSON.stringify({ type: "exec", cmd: cd ? `cd ${cd[2]?.trim() || workdir} && pwd` : c, cwd }));
	};

	return (
		<div className="rwsb-console">
			<div className="rwsb-console-head">
				<span className={cx("dot", connected && "green")} />
				{enabled ? (connected ? "Connected" : "Connecting…") : "Sandbox is not running"}
				<span className="grow" />
				<button type="button" className="btn sm ghost" onClick={() => setLines([])} disabled={!lines.length}>
					Clear
				</button>
			</div>
			<div ref={out} className="rwsb-out mono">
				{!lines.length && <span className="muted">Commands run with `sh -c` inside {cwd}. Output streams here.</span>}
				{lines.map((l, i) => (
					<div key={i} className={`l-${l.kind}`}>
						{l.text}
					</div>
				))}
			</div>
			<form
				className="rwsb-prompt"
				onSubmit={(e) => {
					e.preventDefault();
					run();
				}}
			>
				<span className="mono muted">$</span>
				<input
					className="mono"
					value={cmd}
					placeholder={enabled ? "echo hello" : "Sandbox is not running"}
					disabled={!enabled || !connected}
					autoComplete="off"
					spellCheck={false}
					onChange={(e) => setCmd(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "ArrowUp" && hist.length) {
							e.preventDefault();
							const n = hi < 0 ? hist.length - 1 : Math.max(0, hi - 1);
							setHi(n);
							setCmd(hist[n] ?? "");
						} else if (e.key === "ArrowDown" && hi >= 0) {
							e.preventDefault();
							const n = hi + 1;
							if (n >= hist.length) {
								setHi(-1);
								setCmd("");
							} else {
								setHi(n);
								setCmd(hist[n] ?? "");
							}
						}
					}}
				/>
				<button type="submit" className="btn sm primary" disabled={!enabled || !connected || busy}>
					{busy ? "Running…" : "Run"}
				</button>
			</form>
		</div>
	);
}

const joinPath = (dir: string, name: string) => `${dir.replace(/\/+$/, "")}/${name}`;
const parentOf = (p: string) => p.replace(/\/[^/]+\/?$/, "") || "/";
const fmtSize = (n: number | null) => (n === null ? "" : n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

function SandboxFiles({ sandboxId, enabled, workdir, canWrite }: { sandboxId: string; enabled: boolean; workdir: string; canWrite: boolean }) {
	const [dir, setDir] = useState(workdir);
	const [dirInput, setDirInput] = useState(workdir);
	const [file, setFile] = useState<string | null>(null);
	const [draft, setDraft] = useState<string | null>(null);
	const [newName, setNewName] = useState<string | null>(null);
	const ls = api.sandbox.listFiles.useQuery({ sandboxId, path: dir }, { enabled, retry: false });
	const read = api.sandbox.readFile.useQuery({ sandboxId, path: file ?? "/", encoding: "utf8" }, { enabled: enabled && !!file, retry: false });
	const write = api.sandbox.writeFile.useMutation();
	useEffect(() => setDirInput(dir), [dir]);
	useEffect(() => {
		setDraft(read.data?.content ?? null);
	}, [read.data]);

	const entries = useMemo(() => ls.data?.entries ?? [], [ls.data]);
	if (!enabled) return <div className="muted">The sandbox is not running: files are gone with its container.</div>;

	const save = async (path: string, content: string) => {
		try {
			await write.mutateAsync({ sandboxId, path, content, encoding: "utf8" });
			toast.success(`Saved ${path}`);
			await ls.refetch();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};

	return (
		<div className="rwsb-files">
			<div className="rwsb-fbar">
				<button type="button" className="icon-btn" aria-label="Parent directory" onClick={() => setDir(parentOf(dir))} disabled={dir === "/"}>
					<CornerLeftUp className="lucide" />
				</button>
				<form
					className="grow"
					onSubmit={(e) => {
						e.preventDefault();
						if (dirInput.startsWith("/")) setDir(dirInput);
					}}
				>
					<input className="input sm mono" value={dirInput} onChange={(e) => setDirInput(e.target.value)} aria-label="Path" />
				</form>
				<button type="button" className="icon-btn" aria-label="Refresh" onClick={() => ls.refetch()}>
					<RefreshCw className="lucide" />
				</button>
				{canWrite && (
					<button type="button" className="btn sm" onClick={() => setNewName("")}>
						<Plus className="lucide" />
						New file
					</button>
				)}
			</div>
			<div className="rwsb-fpane">
				<div className="rwsb-flist">
					{newName !== null && (
						<form
							className="rwsb-frow"
							onSubmit={async (e) => {
								e.preventDefault();
								const n = newName.trim();
								if (!n) return;
								const p = n.startsWith("/") ? n : joinPath(dir, n);
								await save(p, "");
								setNewName(null);
								setFile(p);
							}}
						>
							<File className="lucide" />
							<input className="input sm mono" autoFocus placeholder="file name" value={newName} onChange={(e) => setNewName(e.target.value)} onBlur={() => !newName && setNewName(null)} />
						</form>
					)}
					{ls.isLoading && <div className="muted rwsb-frow">Loading…</div>}
					{ls.error && <div className="rwsb-frow" style={{ color: "var(--red-text)" }}>{ls.error.message}</div>}
					{!ls.isLoading && !ls.error && !entries.length && <div className="muted rwsb-frow">Empty directory</div>}
					{entries.map((en) => {
						const p = joinPath(dir, en.name);
						return (
							<button
								key={en.name}
								type="button"
								className={cx("rwsb-frow", file === p && "on")}
								onClick={() => (en.type === "directory" ? setDir(p) : setFile(p))}
							>
								{en.type === "directory" ? <Folder className="lucide" /> : <File className="lucide" />}
								<span className="grow mono">{en.name}</span>
								<span className="muted">{en.type === "directory" ? "" : fmtSize(en.size)}</span>
							</button>
						);
					})}
				</div>
				<div className="rwsb-fview">
					{!file ? (
						<div className="muted" style={{ margin: "auto" }}>Select a file to view or edit it</div>
					) : read.isLoading ? (
						<div className="muted">Loading {file}…</div>
					) : read.error ? (
						<div style={{ color: "var(--red-text)" }}>{read.error.message}</div>
					) : (
						<>
							<div className="rwsb-fhead">
								<span className="mono grow" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file}</span>
								{canWrite && (
									<button type="button" className="btn sm" disabled={write.isPending || draft === read.data?.content} onClick={() => draft !== null && save(file, draft)}>
										<Save className="lucide" />
										Save
									</button>
								)}
							</div>
							<textarea className="rwsb-editor mono" value={draft ?? ""} spellCheck={false} readOnly={!canWrite} onChange={(e) => setDraft(e.target.value)} />
						</>
					)}
				</div>
			</div>
		</div>
	);
}

function SandboxDetails({ sb, canCreate }: { sb: RouterOutputs["sandbox"]["one"]; canCreate: boolean }) {
	const utils = api.useUtils();
	const setTimeoutM = api.sandbox.setTimeout.useMutation();
	const copy = useCopy();
	const [mins, setMins] = useState(String(Math.max(1, Math.round(sb.timeoutMs / 60_000))));
	const fields: [string, string][] = [
		["Sandbox ID", sb.sandboxId],
		["Image", sb.image],
		["Template", sb.template ?? "custom"],
		["CPU", `${sb.cpu} vCPU`],
		["Memory", `${sb.memoryMb} MB`],
		["PIDs limit", String(sb.pidsLimit)],
		["Network", sb.networkMode],
		["Runtime", sb.runtime ?? "default"],
		["Workdir", sb.workdir],
		["User", sb.user ?? "image default"],
		["Idle timeout", `${Math.round(sb.timeoutMs / 60_000)} min`],
		["Expires", sb.status === "running" ? untilText(sb.expiresAt) : "—"],
		["Hard limit", new Date(sb.deadlineAt).toLocaleString("en-US")],
		["Created", `${new Date(sb.createdAt).toLocaleString("en-US")} · ${ago(sb.createdAt)}`],
		["Container", sb.containerId?.slice(0, 12) ?? "—"],
		["Server", (sb as { server?: { name?: string } | null }).server?.name ?? "Skyline server"],
	];
	return (
		<div>
			<div className="rwsb-fields">
				{fields.map(([k, v]) => (
					<div key={k}>
						<span>{k}</span>
						<b className={cx((k === "Sandbox ID" || k === "Image" || k === "Container" || k === "Workdir") && "mono")}>
							{v}
							{k === "Sandbox ID" && (
								<button type="button" className="icon-btn sm" aria-label="Copy sandbox ID" onClick={async () => { await copy(v); toast("Copied to clipboard"); }}>
									<Copy className="lucide" />
								</button>
							)}
						</b>
					</div>
				))}
			</div>
			{sb.status === "running" && canCreate && (
				<div className="rwsb-timeout">
					<Timer className="lucide" />
					<span>Idle timeout</span>
					<input className="input sm" inputMode="numeric" value={mins} onChange={(e) => setMins(e.target.value.replace(/[^0-9]/g, ""))} style={{ width: 90 }} />
					<span className="muted">minutes</span>
					<button
						type="button"
						className="btn sm"
						disabled={setTimeoutM.isPending}
						onClick={async () => {
							const m = Number(mins);
							if (!(m >= 1 && m <= 1440)) return toast.error("Between 1 and 1440 minutes");
							try {
								await setTimeoutM.mutateAsync({ sandboxId: sb.sandboxId, timeoutMs: m * 60_000 });
								toast.success("Timeout updated");
								await utils.sandbox.one.invalidate({ sandboxId: sb.sandboxId });
								await utils.sandbox.list.invalidate();
							} catch (e) {
								toast.error(e instanceof Error ? e.message : String(e));
							}
						}}
					>
						Set timeout
					</button>
					<span className="muted" style={{ fontSize: 12 }}>Also resets the idle countdown.</span>
				</div>
			)}
		</div>
	);
}
