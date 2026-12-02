import { CircleCheck, Clock, Download, FilePlus2, KeyRound, LayoutTemplate, RefreshCw, TriangleAlert, Webhook } from "lucide-react";
import { useRouter } from "next/router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FN_TEMPLATES, type FnTemplate, randomName } from "@/lib/rw-features";
import { api } from "@/utils/api";
import { checkCompose, type ComposeCheck } from "./compose-check";
import { useStageNewService } from "./staged";
import { cx } from "../lib";
import { Dialog, DialogHead, Switch, useCopy } from "../ui";
import { useProject } from "./context";
import { sshCommand } from "./tabs/sandbox-connect";

type Which = "fn" | "bucket" | "sandbox" | "compose";
const PALETTE_STEPS = ["repo", "db", "tpl", "image"];
const TPL_ICON: Record<FnTemplate, typeof Webhook> = { rest: Webhook, jsx: LayoutTemplate, cron: Clock };
const TPL_DESC: Record<FnTemplate, string> = {
	rest: "Hono API with CORS and a health check",
	jsx: "Server-rendered page with Hono JSX",
	cron: "A job that runs at the top of every hour",
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* Owns the Add palette's Function / Bucket / SSH Sandbox entries (window events rw:create-*)
   and the ?add=<step> hand-off from the New Project page. */
export function CreateDialogs() {
	const router = useRouter();
	const [open, setOpen] = useState<Which | null>(null);
	const [composeServer, setComposeServer] = useState<string | null>(null);

	useEffect(() => {
		const on = (w: Which) => () => setOpen(w);
		const fn = on("fn");
		const bucket = on("bucket");
		const sandbox = on("sandbox");
		const compose = (e: Event) => {
			setComposeServer((e as CustomEvent<{ serverId?: string | null } | null>).detail?.serverId ?? null);
			setOpen("compose");
		};
		window.addEventListener("rw:create-fn", fn);
		window.addEventListener("rw:create-bucket", bucket);
		window.addEventListener("rw:create-sandbox", sandbox);
		window.addEventListener("rw:create-compose", compose);
		return () => {
			window.removeEventListener("rw:create-fn", fn);
			window.removeEventListener("rw:create-bucket", bucket);
			window.removeEventListener("rw:create-sandbox", sandbox);
			window.removeEventListener("rw:create-compose", compose);
		};
	}, []);

	const add = typeof router.query.add === "string" ? router.query.add : undefined;
	useEffect(() => {
		if (!add || !router.isReady) return;
		const { add: _drop, ...rest } = router.query;
		void router.replace({ pathname: router.pathname, query: rest }, undefined, { shallow: true, scroll: false });
		if (add === "fn" || add === "bucket" || add === "sandbox") setOpen(add);
		// the canvas mounts its palette listener in the same commit; let it subscribe first
		else if (PALETTE_STEPS.includes(add)) setTimeout(() => window.dispatchEvent(new CustomEvent("rw:add", { detail: { step: add } })), 0);
	}, [add, router]);

	const close = () => setOpen(null);
	return (
		<>
			<FunctionDialog open={open === "fn"} onClose={close} />
			<BucketDialog open={open === "bucket"} onClose={close} />
			<SandboxDialog open={open === "sandbox"} onClose={close} />
			<ComposeDialog open={open === "compose"} serverId={composeServer} onClose={close} />
		</>
	);
}

const COMPOSE_STARTER = `services:
  web:
    image: nginx:alpine
`;

function ComposeDialog({ open, serverId, onClose }: { open: boolean; serverId: string | null; onClose: () => void }) {
	const stageNew = useStageNewService();
	const { environmentId } = useProject();
	const created = useCreated();
	const create = api.compose.create.useMutation();
	const [name, setName] = useState("");
	const [file, setFile] = useState(COMPOSE_STARTER);
	const [check, setCheck] = useState<ComposeCheck>(null);
	const picker = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (open) {
			setName(randomName());
			setFile(COMPOSE_STARTER);
		}
	}, [open]);
	useEffect(() => {
		let alive = true;
		const t = setTimeout(() => void checkCompose(file).then((c) => alive && setCheck(c)), 200);
		return () => {
			alive = false;
			clearTimeout(t);
		};
	}, [file]);

	const submit = async () => {
		if (!environmentId || create.isPending || !check?.ok) return;
		const label = name.trim() || "compose";
		try {
			const r = await create.mutateAsync({ name: label, appName: label, environmentId, composeType: "docker-compose", sourceType: "raw", composeFile: file, serverId });
			stageNew("compose", r.composeId, r.name);
			toast.success(`${r.name} staged: press Deploy to start it`);
			onClose();
			await created(`/service/compose/${r.composeId}/settings`);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<DialogHead title="New Compose Service" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>A stack from your own docker-compose.yml. It is staged like any new service: nothing runs until you press Deploy.</p>
				<div className="rwx-field">
					<label className="field-label" htmlFor="rwx-compose-name">Name</label>
					<input id="rwx-compose-name" className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
				</div>
				<div className="rwx-compose-head">
					<label className="field-label" htmlFor="rwx-compose-file">docker-compose.yml</label>
					<button type="button" className="btn sm ghost" onClick={() => picker.current?.click()}>
						<FilePlus2 className="lucide" />Load from file…
					</button>
					<input
						ref={picker}
						type="file"
						accept=".yml,.yaml,text/yaml"
						hidden
						onChange={(e) => {
							const f = e.target.files?.[0];
							e.target.value = "";
							if (f) void f.text().then(setFile);
						}}
					/>
				</div>
				<textarea id="rwx-compose-file" className="rws-textarea rwx-compose-file" spellCheck={false} value={file} onChange={(e) => setFile(e.target.value)} />
				{check && (
					<p className={cx("rwx-compose-check", !check.ok && "bad")}>
						{check.ok ? <CircleCheck className="lucide" /> : <TriangleAlert className="lucide" />}
						{check.ok ? `Valid compose file · ${check.services.length} service${check.services.length === 1 ? "" : "s"}: ${check.services.join(", ")}` : check.error}
					</p>
				)}
				<p className="help" style={{ margin: "12px 0 0", fontSize: 13 }}>Domains are added afterwards in Settings › Networking, on the service and port you choose.</p>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={create.isPending || !environmentId || !check?.ok} onClick={() => void submit()}>
					{create.isPending && <RefreshCw className="lucide rwx-spin" />}Create Compose
				</button>
			</div>
		</Dialog>
	);
}

function useCreated() {
	const { refetch, go } = useProject();
	const utils = api.useUtils();
	return async (path: string) => {
		await utils.rw.canvas.invalidate();
		refetch();
		go(path);
	};
}

function FunctionDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const stageNew = useStageNewService();
	const { environmentId } = useProject();
	const created = useCreated();
	const create = api.rw.createFunction.useMutation();
	const [name, setName] = useState("function-bun");
	const [tpl, setTpl] = useState<FnTemplate>("rest");
	useEffect(() => {
		if (open) {
			setName("function-bun");
			setTpl("rest");
		}
	}, [open]);

	const submit = async () => {
		if (!environmentId || create.isPending) return;
		try {
			const r = await create.mutateAsync({ environmentId, name: name.trim() || undefined, template: tpl, deploy: false });
			stageNew("application", r.applicationId, name.trim() || "function");
			toast.success("Function staged: press Deploy to start it", { description: r.url ?? undefined });
			onClose();
			await created(`/service/application/${r.applicationId}/source`);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};

	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="New Function" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>A single-file Bun + TypeScript service. Edit it in the Source Code tab; every save is staged and redeploys.</p>
				<div className="rwx-field">
					<label className="field-label" htmlFor="rwx-fn-name">Name</label>
					<input id="rwx-fn-name" className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
				</div>
				<span className="field-label">Start from</span>
				<div className="rwx-tpls">
					{(Object.keys(FN_TEMPLATES) as FnTemplate[]).map((k) => {
						const Icon = TPL_ICON[k];
						return (
							<button key={k} type="button" aria-pressed={tpl === k} className={cx("rwx-tpl", tpl === k && "on")} onClick={() => setTpl(k)}>
								<Icon className="lucide" />
								<b>{FN_TEMPLATES[k].label}</b>
								<span>{TPL_DESC[k]}</span>
							</button>
						);
					})}
				</div>
				<p className="help" style={{ margin: "12px 0 0", fontSize: 13 }}>
					{FN_TEMPLATES[tpl].http ? "Gets a public domain on port 3000." : "No domain: it runs in the background."}
				</p>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={create.isPending || !environmentId} onClick={() => void submit()}>
					{create.isPending && <RefreshCw className="lucide rwx-spin" />}Create Function
				</button>
			</div>
		</Dialog>
	);
}

function BucketDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const stageNew = useStageNewService();
	const { environmentId } = useProject();
	const created = useCreated();
	const create = api.rw.createBucket.useMutation();
	const [name, setName] = useState("");
	useEffect(() => {
		if (open) setName(randomName());
	}, [open]);

	const submit = async () => {
		if (!environmentId || create.isPending) return;
		try {
			const r = await create.mutateAsync({ environmentId, name: name.trim() || undefined, deploy: false });
			stageNew("compose", r.composeId, r.name);
			toast.success("Bucket staged: press Deploy to start it");
			onClose();
			await created(`/service/compose/${r.composeId}/files`);
		} catch (e) {
			toast.error(errMsg(e));
		}
	};

	return (
		<Dialog open={open} onClose={onClose}>
			<DialogHead title="New Bucket" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>S3-compatible object storage with generated credentials, a persistent volume and a public endpoint.</p>
				<div className="rwx-field">
					<label className="field-label" htmlFor="rwx-bucket-name">Name</label>
					<input id="rwx-bucket-name" className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
					<span className="help">The S3 bucket name is derived from it (lowercase, digits and dashes).</span>
				</div>
			</form>
			<div className="dialog-foot">
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={create.isPending || !environmentId} onClick={() => void submit()}>
					{create.isPending && <RefreshCw className="lucide rwx-spin" />}Create Bucket
				</button>
			</div>
		</Dialog>
	);
}

function SandboxDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const stageNew = useStageNewService();
	const { environmentId } = useProject();
	const created = useCreated();
	const copy = useCopy();
	const create = api.rw.createSandbox.useMutation();
	const keys = api.sshKey.all.useQuery(undefined, { enabled: open });
	const [name, setName] = useState("ssh-sandbox");
	const [user, setUser] = useState("sandbox");
	const [picked, setPicked] = useState<string[]>([]);
	const [pasted, setPasted] = useState("");
	const [generate, setGenerate] = useState(true);
	const [result, setResult] = useState<null | { applicationId: string; user: string; host: string; port: number; privateKey: string }>(null);

	useEffect(() => {
		if (!open) return;
		setName("ssh-sandbox");
		setUser("sandbox");
		setPicked([]);
		setPasted("");
		setGenerate(true);
		setResult(null);
	}, [open]);

	const keyFile = `${name.trim() || "ssh-sandbox"}.key`;
	const submit = async () => {
		if (!environmentId || create.isPending) return;
		try {
			const r = await create.mutateAsync({ environmentId, name: name.trim() || undefined, user: user.trim() || undefined, sshKeyIds: picked, publicKeys: pasted, generate, deploy: false });
			stageNew("application", r.applicationId, name.trim() || "ssh-sandbox");
			toast.success("SSH sandbox staged: press Deploy to start it", { description: `Port ${r.port} · user ${r.user}` });
			if (r.privateKey) setResult({ ...r, privateKey: r.privateKey });
			else {
				onClose();
				await created(`/service/application/${r.applicationId}/connect`);
			}
		} catch (e) {
			toast.error(errMsg(e));
		}
	};
	const done = async () => {
		const id = result?.applicationId;
		onClose();
		if (id) await created(`/service/application/${id}/connect`);
	};
	const downloadKey = () => {
		if (!result) return;
		const a = document.createElement("a");
		a.href = URL.createObjectURL(new Blob([result.privateKey], { type: "application/x-pem-file" }));
		a.download = keyFile;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	};

	const list = (keys.data ?? []) as { sshKeyId: string; name: string; publicKey: string }[];
	const hasKey = generate || picked.length > 0 || pasted.trim().length > 0;

	if (result) {
		return (
			<Dialog open={open} onClose={() => void done()} size="wide">
				<DialogHead title="Save your private key" onClose={() => void done()} />
				<div className="dialog-body">
					<div className="banner warn" style={{ marginBottom: 16 }}>
						<TriangleAlert className="lucide" style={{ width: 16, height: 16, flex: "none" }} />
						This is the only time the private key is shown. Skyline keeps only the public half.
					</div>
					<pre className="rwx-code rwx-secret">{result.privateKey}</pre>
					<div className="row" style={{ margin: "12px 0 18px", gap: 8 }}>
						<button type="button" className="btn sm" onClick={downloadKey}><Download className="lucide" />Download {keyFile}</button>
						<button type="button" className="btn sm" onClick={async () => { await copy(result.privateKey); toast.success("Private key copied"); }}>Copy</button>
					</div>
					<p className="field-label">Then connect</p>
					<pre className="rwx-code">{`chmod 600 ~/Downloads/${keyFile}\n${sshCommand(result, `~/Downloads/${keyFile}`)}`}</pre>
				</div>
				<div className="dialog-foot">
					<button type="button" className="btn primary" onClick={() => void done()}>I saved the key</button>
				</div>
			</Dialog>
		);
	}

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<DialogHead title="New SSH Sandbox" onClose={onClose} />
			<form className="dialog-body" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
				<p className="rwx-dialog-sub" style={{ marginTop: 0 }}>An Alpine container with OpenSSH on a published port. Public-key login only; passwords and root are disabled.</p>
				<div className="row" style={{ alignItems: "flex-start", gap: 12 }}>
					<div className="rwx-field grow">
						<label className="field-label" htmlFor="rwx-sbx-name">Name</label>
						<input id="rwx-sbx-name" className="input sm" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
					</div>
					<div className="rwx-field grow">
						<label className="field-label" htmlFor="rwx-sbx-user">User</label>
						<input id="rwx-sbx-user" className="input sm mono" value={user} onChange={(e) => setUser(e.target.value.toLowerCase())} />
					</div>
				</div>
				<span className="field-label">Authorized keys</span>
				{list.length > 0 && (
					<div className="rwx-keys">
						{list.map((k) => {
							const on = picked.includes(k.sshKeyId);
							return (
								<button key={k.sshKeyId} type="button" className="rwx-key" aria-pressed={on} onClick={() => setPicked((p) => (on ? p.filter((x) => x !== k.sshKeyId) : [...p, k.sshKeyId]))}>
									<span className={cx("checkbox", on && "on")} />
									<KeyRound className="lucide" style={{ width: 14, height: 14, color: "var(--gray-500)" }} />
									<span>{k.name}</span>
									<span className="fp">{k.publicKey.split(" ").slice(0, 2).join(" ").slice(0, 48)}…</span>
								</button>
							);
						})}
					</div>
				)}
				<textarea className="input rwx-ta" placeholder="Paste public keys, one per line (ssh-ed25519 AAAA… you@laptop)" value={pasted} onChange={(e) => setPasted(e.target.value)} spellCheck={false} />
				<div className="row" style={{ marginTop: 14, gap: 10 }}>
					<Switch on={generate} onChange={setGenerate} label="Generate a key pair" />
					<span>Generate a new ed25519 key pair <span className="muted">(private key shown once)</span></span>
				</div>
			</form>
			<div className="dialog-foot">
				{!hasKey && <span className="muted grow" style={{ fontSize: 13 }}>Add at least one key</span>}
				<button type="button" className="btn" onClick={onClose}>Cancel</button>
				<button type="button" className="btn primary" disabled={create.isPending || !environmentId || !hasKey} onClick={() => void submit()}>
					{create.isPending && <RefreshCw className="lucide rwx-spin" />}Create Sandbox
				</button>
			</div>
		</Dialog>
	);
}
