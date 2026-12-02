import "@xterm/xterm/css/xterm.css";
import type { Terminal } from "@xterm/xterm";
import { Box, ChevronDown, ChevronUp, Copy, ExternalLink, File, Folder, FolderOpen, HardDrive, Minimize2, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { fixMacOsAltKeys } from "@/lib/terminal-keyboard";
import { api } from "@/utils/api";
import { cx } from "../../lib";
import { Menu, useCopy } from "../../ui";
import { useServiceDetail } from "../service-data";
import type { TabProps } from ".";

type Shell = "bash" | "sh";
type Status = "wait" | "on" | "off";

export function ConsoleTab({ service: s }: TabProps) {
	const detail = useServiceDetail(s.type, s.id);
	const d = detail.data;
	const isCompose = s.type === "compose";
	const appName = (s.appName ?? (d?.appName as string | undefined)) || "";
	const serverId = (d?.serverId as string | null | undefined) ?? undefined;
	const composeType = (s.source as { composeType?: string }).composeType === "stack" ? "stack" : "docker-compose";
	const containers = api.docker.getContainersByAppNameMatch.useQuery(
		{ appName, appType: isCompose ? composeType : undefined, serverId },
		{ enabled: !!appName && !!d, refetchInterval: 10000 },
	);
	const list = containers.data ?? [];
	const [picked, setPicked] = useState<string>();
	const ctr = list.find((c) => c.containerId === picked) ?? list.find((c) => c.state === "running") ?? list[0];
	const ctrId = ctr?.containerId;

	const [shell, setShell] = useState<Shell>("bash");
	const [status, setStatus] = useState<Status>("wait");
	const [nonce, setNonce] = useState(0);
	const [full, setFull] = useState(false);
	const [filesOpen, setFilesOpen] = useState(false);
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Terminal | null>(null);
	const copy = useCopy();
	const autoFellBack = useRef(false);

	useEffect(() => {
		if (!ctrId || !host.current) return;
		let disposed = false;
		let ws: WebSocket | null = null;
		let ro: ResizeObserver | null = null;
		let t: Terminal | null = null;
		let connected = false;
		setStatus("wait");
		void (async () => {
			const [{ Terminal }, { FitAddon }, { AttachAddon }, { ClipboardAddon }] = await Promise.all([
				import("@xterm/xterm"),
				import("xterm-addon-fit"),
				import("@xterm/addon-attach"),
				import("@xterm/addon-clipboard"),
			]);
			const el = host.current;
			if (disposed || !el) return;
			el.innerHTML = "";
			const css = getComputedStyle(el);
			const fg = css.getPropertyValue("--fg").trim() || "#ededed";
			t = new Terminal({
				cursorBlink: true,
				convertEol: true,
				allowTransparency: true,
				fontFamily: css.getPropertyValue("--mono").trim() || "monospace",
				fontSize: 13,
				lineHeight: 1.5,
				theme: { background: "rgba(0,0,0,0)", foreground: fg, cursor: fg, cursorAccent: "#000", selectionBackground: "rgba(43,127,255,.35)" },
			});
			const fit = new FitAddon();
			t.loadAddon(new ClipboardAddon());
			fixMacOsAltKeys(t);
			t.open(el);
			t.loadAddon(fit);
			fit.fit();
			term.current = t;

			const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
			const q = new URLSearchParams({ containerId: ctrId, activeWay: shell, cols: String(t.cols), rows: String(t.rows), serviceId: s.id });
			if (serverId) q.set("serverId", serverId);
			ws = new WebSocket(`${proto}//${window.location.host}/docker-container-terminal?${q}`);
			t.loadAddon(new AttachAddon(ws));
			const openedAt = Date.now();
			ws.onopen = () => {
				connected = true;
				setStatus("on");
				t?.focus();
			};
			ws.onclose = () => {
				connected = false;
				if (disposed) return;
				setStatus("off");
				// Images without bash exit right away; Dokploy only offers bash or /bin/sh, so retry once with sh.
				if (shell === "bash" && Date.now() - openedAt < 3000 && !autoFellBack.current) {
					autoFellBack.current = true;
					setShell("sh");
					return;
				}
				t?.write("\r\n\x1b[90mSession ended. Press Enter to reconnect.\x1b[0m\r\n");
			};
			t.onData((data) => {
				if (!connected && data === "\r") setNonce((n) => n + 1);
			});
			t.onResize(({ cols, rows }) => {
				if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resize", cols, rows }));
			});
			ro = new ResizeObserver(() => fit.fit());
			ro.observe(el);
		})();
		return () => {
			disposed = true;
			ro?.disconnect();
			ws?.close();
			t?.dispose();
			term.current = null;
		};
	}, [ctrId, shell, nonce, serverId, s.id]);

	useEffect(() => {
		autoFellBack.current = false;
	}, [ctrId]);

	/* Full screen lifts the whole service pane instead of re-mounting the terminal elsewhere. */
	useEffect(() => {
		const pane = document.getElementById("rw-main-pane");
		pane?.classList.toggle("rwc-fs", full);
		const onKey = (e: KeyboardEvent) => {
			if (!full || e.key !== "Escape") return;
			if ((e.target as HTMLElement).closest?.(".xterm")) return;
			e.stopImmediatePropagation();
			setFull(false);
		};
		window.addEventListener("keydown", onKey, true);
		return () => {
			window.removeEventListener("keydown", onKey, true);
			pane?.classList.remove("rwc-fs");
		};
	}, [full]);

	const server = d?.server as { ipAddress?: string; port?: number; username?: string } | null | undefined;
	const sshCmd = () => {
		const h = server?.ipAddress ?? window.location.hostname;
		const port = server?.port && server.port !== 22 ? ` -p ${server.port}` : "";
		return `ssh ${server?.username ?? "root"}@${h}${port} -t "docker exec -it ${ctr?.name ?? ctrId} ${shell}"`;
	};

	const empty = !appName
		? "This service has not been deployed yet."
		: containers.isLoading || !d
			? null
			: !list.length
				? "No container is running for this service. Deploy it to open a console."
				: null;

	return (
		<div className="rwc">
			<div className="rwc-term">
				<div className="rwc-bar">
					{ctrId && <span className="rwc-id" title={`Container ${ctr?.name ?? ""}`}>{ctrId.slice(0, 12)}</span>}
					{list.length > 1 && (
						<Menu label="Container" triggerClassName="rwc-ctr" width={320} trigger={<><Box className="lucide" /><span>{ctr?.name}</span><ChevronDown className="lucide" /></>}>
							<div className="mlabel">Containers</div>
							{list.map((c) => (
								<button key={c.containerId} type="button" className={cx("mi", c.containerId === ctrId && "sel")} onClick={() => setPicked(c.containerId)}>
									<Box className="lucide" />
									<span className="mono" style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis" }}>{c.name}</span>
									<span className="right muted">{c.state}</span>
								</button>
							))}
						</Menu>
					)}
					{ctrId && (
						<Menu label="Shell" triggerClassName="rwc-ctr" width={180} trigger={<><SquareTerminal className="lucide" /><span>{shell === "sh" ? "/bin/sh" : "bash"}</span><ChevronDown className="lucide" /></>}>
							{(["bash", "sh"] as const).map((sh) => (
								<button
									key={sh}
									type="button"
									className={cx("mi", sh === shell && "sel")}
									onClick={() => {
										autoFellBack.current = true;
										if (sh === shell) setNonce((n) => n + 1);
										else setShell(sh);
									}}
								>
									{sh === "sh" ? "/bin/sh" : "bash"}
								</button>
							))}
						</Menu>
					)}
					<span className="grow" />
					{ctrId && (
						<button
							type="button"
							className="rwc-link"
							onClick={async () => {
								await copy(sshCmd());
								toast.success("Copied SSH command");
							}}
						>
							<Copy className="lucide" />
							Copy SSH command
						</button>
					)}
					<button type="button" className="rwc-link" onClick={() => setFull((v) => !v)}>
						{full ? <Minimize2 className="lucide" /> : <ExternalLink className="lucide" />}
						<span>{full ? "Exit full screen" : "Full screen"}</span>
					</button>
					{ctrId && (
						<span className="rwc-status">
							<span className={cx("dot", status === "on" ? "green" : status === "off" ? "gray" : "yellow")} />
							<span>{status === "on" ? "Connected" : status === "off" ? "Disconnected" : "Connecting"}</span>
						</span>
					)}
				</div>
				{empty ? <div className="rwc-empty">{empty}</div> : <div ref={host} className="rwc-xterm" onMouseDown={() => term.current?.focus()} />}
			</div>
			{filesOpen && ctrId && <FilesDrawer containerId={ctrId} serverId={serverId} volumes={s.volumes} />}
			<button type="button" className="rwc-filesbar" aria-expanded={filesOpen} onClick={() => setFilesOpen((v) => !v)}>
				<Folder className="lucide" />
				Files
				{filesOpen ? <ChevronDown className="lucide" /> : <ChevronUp className="lucide" />}
			</button>
		</div>
	);
}

function FilesDrawer({
	containerId,
	serverId,
	volumes,
}: {
	containerId: string;
	serverId?: string;
	volumes: { mountId: string; volumeName: string | null; mountPath: string }[];
}) {
	const [path, setPath] = useState("/");
	const q = api.docker.listContainerFiles.useQuery({ containerId, path, serverId }, { retry: false });
	const parts = path.split("/").filter(Boolean);
	const join = (name: string) => (path === "/" ? `/${name}` : `${path}/${name}`);
	return (
		<div className="rwc-files">
			<div className="rwc-crumbs">
				<FolderOpen className="lucide" />
				<button type="button" onClick={() => setPath("/")}>/</button>
				{parts.map((p, i) => (
					<span key={`${i}-${p}`} className="row" style={{ gap: 2 }}>
						<button type="button" onClick={() => setPath(`/${parts.slice(0, i + 1).join("/")}`)}>{p}</button>
						{i < parts.length - 1 && <span className="muted">/</span>}
					</span>
				))}
			</div>
			{path === "/" &&
				volumes.map((v) => (
					<button key={v.mountId} type="button" className="f" onClick={() => setPath(v.mountPath)}>
						<HardDrive className="lucide" />
						<span>{v.mountPath}</span>
						<span className="muted sans">{v.volumeName} volume</span>
					</button>
				))}
			{path !== "/" && (
				<button type="button" className="f" onClick={() => setPath(`/${parts.slice(0, -1).join("/")}`)}>
					<Folder className="lucide" />
					<span>..</span>
				</button>
			)}
			{q.isLoading && <p className="muted sans rwc-files-msg">Loading…</p>}
			{q.error && <p className="muted sans rwc-files-msg">{q.error.message}</p>}
			{q.data?.map((e) =>
				e.isDirectory ? (
					<button key={e.name} type="button" className="f" onClick={() => setPath(join(e.name))}>
						<Folder className="lucide" />
						<span>{e.name}/</span>
					</button>
				) : (
					<div key={e.name} className="f">
						<File className="lucide" />
						<span>{e.name}</span>
					</div>
				),
			)}
			{q.data && !q.data.length && <p className="muted sans rwc-files-msg">Empty directory</p>}
		</div>
	);
}
