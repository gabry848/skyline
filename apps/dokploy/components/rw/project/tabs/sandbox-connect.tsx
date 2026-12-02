import { Check, Copy, KeyRound, ShieldCheck, Terminal } from "lucide-react";
import { useState } from "react";
import { api } from "@/utils/api";
import { Dialog, DialogHead, useCopy } from "../../ui";
import { useProject } from "../context";
import type { TabProps } from ".";

function Code({ text }: { text: string }) {
	const copy = useCopy();
	const [done, setDone] = useState(false);
	return (
		<pre className="rwx-code">
			{text}
			<span className="copy">
				<button
					type="button"
					className="icon-btn sm"
					aria-label="Copy"
					onClick={async () => {
						await copy(text);
						setDone(true);
						setTimeout(() => setDone(false), 1200);
					}}
				>
					{done ? <Check className="lucide" /> : <Copy className="lucide" />}
				</button>
			</span>
		</pre>
	);
}

export function sshCommand(d: { user: string; host: string; port: number | null }, identity?: string) {
	return `ssh ${identity ? `-i ${identity} ` : ""}-p ${d.port ?? 22} ${d.user}@${d.host}`;
}

export function SandboxConnectTab({ service: s }: TabProps) {
	const { go } = useProject();
	const info = api.rw.sandboxInfo.useQuery({ applicationId: s.id });
	const [open, setOpen] = useState(false);
	const d = info.data;
	if (!d) return <div className="skeleton" style={{ height: 260 }} />;
	const alias = s.appName ?? s.name;
	const config = `Host ${alias}\n  HostName ${d.host}\n  Port ${d.port ?? 22}\n  User ${d.user}\n  IdentitiesOnly yes\n  IdentityFile ~/.ssh/id_ed25519`;

	return (
		<div className="rwx-connect">
			<section>
				<div className="row" style={{ alignItems: "flex-start" }}>
					<div className="grow">
						<h2>Connect over SSH</h2>
						<p className="desc">An Alpine shell reachable through a published Skyline port. Only the public keys below can log in.</p>
					</div>
					<button type="button" className="btn primary" onClick={() => setOpen(true)}><Terminal className="lucide" />Connect</button>
				</div>
				<div className="rwx-facts">
					<div className="rwx-fact"><div className="l">Host</div><div className="x">{d.host}</div></div>
					<div className="rwx-fact"><div className="l">Port</div><div className="x">{d.port ?? "not published"}</div></div>
					<div className="rwx-fact"><div className="l">User</div><div className="x">{d.user}</div></div>
				</div>
			</section>
			<section>
				<h2>Command</h2>
				<p className="desc">Run it from a machine that holds one of the authorized private keys.</p>
				<Code text={sshCommand(d)} />
			</section>
			<section>
				<h2>Authorized keys</h2>
				<p className="desc">
					Stored in the <span className="mono">SSH_AUTHORIZED_KEYS</span> variable (one key per <span className="mono">\n</span>). Edit it in{" "}
					<button type="button" className="link" onClick={() => go(`/service/${s.type}/${s.id}/variables`)}>Variables</button> and deploy to add or revoke keys.
				</p>
				<div className="rwx-kv">
					{d.keys.map((k) => (
						<div key={k.fingerprint} className="rwx-kv-row" style={{ gridTemplateColumns: "28px minmax(0,1fr) auto" }}>
							<KeyRound className="lucide" style={{ width: 16, height: 16, color: "var(--gray-500)" }} />
							<span className="v" style={{ color: "var(--fg)" }}>{k.comment || k.type}</span>
							<span className="v" style={{ fontSize: 12 }}>{k.fingerprint}</span>
						</div>
					))}
					{!d.keys.length && <div className="rwx-kv-row"><span className="muted">No keys: nobody can log in.</span></div>}
				</div>
			</section>
			<section>
				<div className="banner info" style={{ alignItems: "flex-start" }}>
					<ShieldCheck className="lucide" style={{ width: 16, height: 16, marginTop: 2, flex: "none" }} />
					<span>Public-key authentication only: passwords, keyboard-interactive and root logins are disabled. The home directory and host keys live on the <span className="mono">/data</span> volume, so the fingerprint survives redeploys.</span>
				</div>
			</section>

			<Dialog open={open} onClose={() => setOpen(false)} size="wide">
				<DialogHead title={`Connect to ${s.name}`} onClose={() => setOpen(false)} />
				<div className="dialog-body">
					<p className="field-label">SSH command</p>
					<Code text={sshCommand(d)} />
					<p className="field-label" style={{ marginTop: 18 }}>~/.ssh/config</p>
					<Code text={config} />
					<p className="help" style={{ margin: "12px 0 0" }}>
						Then connect with <span className="mono">ssh {alias}</span>. Change <span className="mono">IdentityFile</span> to the private key you authorized.
					</p>
				</div>
			</Dialog>
		</div>
	);
}
