import { Copy, KeyRound, Trash2, Wand2 } from "lucide-react";
import { type CSSProperties, useState } from "react";
import { toast } from "sonner";
import { ago, cx } from "@/components/rw/lib";
import { useCopy } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { LoadingRows, useAct, WsHead } from "./common";

const PUB_RE = /^(ssh-rsa|ssh-ed25519)\s+[A-Za-z0-9+/=]+(\s.*)?$/;
const PRIV_RE = /^-----BEGIN (RSA|OPENSSH) PRIVATE KEY-----/;

export function useSshKeys() {
	const utils = api.useUtils();
	const keys = api.sshKey.all.useQuery(undefined, { retry: false });
	const create = api.sshKey.create.useMutation();
	const remove = api.sshKey.remove.useMutation();
	const generate = api.sshKey.generate.useMutation();
	const act = useAct();
	const copy = useCopy();
	return {
		keys,
		copyPublic: (k: string) => { copy(k); toast.success("Public key copied"); },
		remove: (id: string) => act(async () => { await remove.mutateAsync({ sshKeyId: id }); await utils.sshKey.all.invalidate(); }, "SSH key deleted"),
		add: (v: { name: string; publicKey: string; privateKey: string }) =>
			act(async () => {
				await create.mutateAsync({ name: v.name.trim(), publicKey: v.publicKey.trim(), privateKey: `${v.privateKey.trim()}\n`, organizationId: "" });
				await utils.sshKey.all.invalidate();
				return true;
			}, "SSH key added"),
		generate: () => act(() => generate.mutateAsync({ type: "ed25519" })),
		busy: create.isPending || generate.isPending,
	};
}

/* Dokploy keeps the private half too: it uses these keys to reach git hosts and remote servers. */
export function SshKeyForm({ prefix, onAdd, onGenerate, busy }: {
	prefix: "rwws" | "rwac";
	onAdd: (v: { name: string; publicKey: string; privateKey: string }) => Promise<boolean | undefined>;
	onGenerate: () => Promise<{ privateKey: string; publicKey: string } | undefined>;
	busy: boolean;
}) {
	const [name, setName] = useState("");
	const [pub, setPub] = useState("");
	const [priv, setPriv] = useState("");
	const valid = !!name.trim() && PUB_RE.test(pub.trim()) && PRIV_RE.test(priv.trim());
	const label = prefix === "rwws" ? "rwws-label" : "rwac-flabel";
	const gap = prefix === "rwws" ? 16 : 20;
	return (
		<form
			className={prefix === "rwws" ? "rwws-sk-form" : "rwac-keyform"}
			style={prefix === "rwac" ? { marginTop: 24 } : undefined}
			onSubmit={async (e) => {
				e.preventDefault();
				if (!valid) return;
				if (await onAdd({ name, publicKey: pub, privateKey: priv })) {
					setName("");
					setPub("");
					setPriv("");
				}
			}}
		>
			<label className={label} htmlFor={`${prefix}-k-name`}>Name</label>
			<input className="input" id={`${prefix}-k-name`} placeholder="My Laptop" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
			<label className={label} htmlFor={`${prefix}-k-pub`} style={{ marginTop: gap }}>Public Key</label>
			<input className="input" id={`${prefix}-k-pub`} placeholder="ssh-ed25519 AAAA..." value={pub} onChange={(e) => setPub(e.target.value)} autoComplete="off" spellCheck={false} />
			<label className={label} htmlFor={`${prefix}-k-priv`} style={{ marginTop: gap }}>Private Key</label>
			<textarea className="input" id={`${prefix}-k-priv`} rows={5} placeholder={"-----BEGIN OPENSSH PRIVATE KEY-----\n..."} value={priv} onChange={(e) => setPriv(e.target.value)} autoComplete="off" spellCheck={false} style={{ WebkitTextSecurity: priv ? "disc" : undefined } as CSSProperties} />
			{prefix !== "rwws" && <p className="rwac-desc" style={{ marginTop: 8 }}>Skyline needs the private key too: it uses the pair to reach git hosts and remote servers. Only admins can read it back.</p>}
			<div className="row" style={{ marginTop: 17, gap: 8 }}>
				<button type="submit" className={cx("btn", prefix === "rwws" ? "rwws-soft rwws-md" : "primary")} disabled={!valid || busy}>Add Key</button>
				<button
					type="button"
					className={cx("btn", prefix === "rwws" ? "rwws-md" : "rwac-pout")}
					disabled={busy}
					onClick={async () => {
						const k = await onGenerate();
						if (!k) return;
						setPub(k.publicKey.trim());
						setPriv(k.privateKey);
						if (!name.trim()) setName("Skyline deploy key");
						toast.success("Key pair generated: add the public key to your git host or server");
					}}
				>
					<Wand2 className="lucide" />Generate key pair
				</button>
			</div>
		</form>
	);
}

export const keyType = (pub: string) => pub.trim().split(/\s+/)[0] ?? "ssh";

export function WorkspaceSshKeysPage() {
	const k = useSshKeys();
	const list = k.keys.data ?? [];
	return (
		<main className="rwws-wsp rwws-root rwws-lg">
			<WsHead title="SSH Keys" />
			<section className="rwws-sk" style={{ paddingTop: 48, maxWidth: "none" }}>
				<h2 className="rwws-h2">Workspace SSH Keys</h2>
				{k.keys.isLoading ? (
					<div style={{ marginTop: 24 }}><LoadingRows n={1} h={53} /></div>
				) : list.length ? (
					<div className="list rwws-sk-list">
						{list.map((key) => (
							<div key={key.sshKeyId} className="list-row">
								<KeyRound className="lucide" style={{ color: "var(--gray-500)" }} />
								<div className="grow" style={{ minWidth: 0 }}>
									<div style={{ fontWeight: 500 }}>{key.name}</div>
								</div>
								<span className="muted" style={{ fontSize: 13, whiteSpace: "nowrap" }}>{key.lastUsedAt ? `Used ${ago(key.lastUsedAt)}` : `Added ${ago(key.createdAt)}`}</span>
								<button type="button" className="icon-btn sm" aria-label="Copy public key" onClick={() => k.copyPublic(key.publicKey)}><Copy className="lucide" /></button>
								<button type="button" className="icon-btn sm" aria-label="Delete key" onClick={() => k.remove(key.sshKeyId)}><Trash2 className="lucide" /></button>
							</div>
						))}
					</div>
				) : (
					<div className="rwws-dash rwws-sk-empty">This workspace has no SSH keys yet</div>
				)}
				{k.keys.isError && <p className="rwws-err">{k.keys.error.message}</p>}

				<h2 className="rwws-h2" style={{ marginTop: 48 }}>Add New Key</h2>
				<SshKeyForm prefix="rwws" onAdd={k.add} onGenerate={k.generate} busy={k.busy} />
			</section>
		</main>
	);
}
