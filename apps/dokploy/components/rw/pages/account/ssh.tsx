import { Copy, KeyRound } from "lucide-react";
import { ago } from "@/components/rw/lib";
import { keyType, SshKeyForm, useSshKeys } from "../workspace/ssh-keys";
import { AccountTitle } from "./layout";

export function AccountSshPage() {
	const k = useSshKeys();
	const list = k.keys.data ?? [];
	return (
		<>
			<AccountTitle>SSH</AccountTitle>
			<div className="rwac-w768">
				<section className="rwac-sec">
					<h2 className="rwac-h2">Your SSH Keys</h2>
					<p className="rwac-desc">Skyline SSH keys are shared with your workspace: they let Skyline clone private repositories and connect to remote servers.</p>
					<div style={{ marginTop: 24 }}>
						{k.keys.isLoading ? (
							<div className="skeleton" style={{ height: 64 }} />
						) : list.length ? (
							<div className="rwac-card" style={{ borderRadius: 8 }}>
								{list.map((key) => (
									<div key={key.sshKeyId} className="rwac-key-row">
										<span className="rwac-ico-box sm"><KeyRound className="lucide" /></span>
										<div className="grow">
											<div className="t">{key.name}</div>
											<div className="s mono" style={{ fontSize: 12 }}>{keyType(key.publicKey)} · Added {ago(key.createdAt)}{key.lastUsedAt ? ` · Used ${ago(key.lastUsedAt)}` : ""}</div>
										</div>
										<button type="button" className="icon-btn sm" aria-label="Copy public key" onClick={() => k.copyPublic(key.publicKey)}><Copy className="lucide" /></button>
										<button type="button" className="btn sm danger-outline" onClick={() => k.remove(key.sshKeyId)}>Delete</button>
									</div>
								))}
							</div>
						) : (
							<div className="rwac-empty-dash">You have no SSH keys yet</div>
						)}
						{k.keys.isError && <p className="rwws-err">{k.keys.error.message}</p>}
					</div>
				</section>

				<section className="rwac-sec">
					<h2 className="rwac-h2">Add New Key</h2>
					<SshKeyForm prefix="rwac" onAdd={k.add} onGenerate={k.generate} busy={k.busy} />
				</section>
			</div>
		</>
	);
}
