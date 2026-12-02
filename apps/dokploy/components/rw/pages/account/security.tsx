import { CircleCheck, Copy, Fingerprint, Globe, LogOut, MoreVertical, Plus, Smartphone, Trash2 } from "lucide-react";
import QRCode from "qrcode";
import { useState } from "react";
import { toast } from "sonner";
import { ago } from "@/components/rw/lib";
import { useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu, useCopy } from "@/components/rw/ui";
import { authClient } from "@/lib/auth-client";
import { api } from "@/utils/api";
import { useAct } from "../workspace/common";
import { AccountTitle } from "./layout";

function parseUA(ua?: string | null) {
	if (!ua) return "Unknown device";
	const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|node|undici/i.test(ua) ? "API client" : "Browser";
	const os = /Mac OS X|Macintosh/.test(ua) ? "Mac OS" : /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
	return os ? `${browser} (${os})` : browser;
}

export function AccountSecurityPage() {
	const me = useMe();
	const utils = api.useUtils();
	const sessions = api.user.listSessions.useQuery();
	const revoke = api.user.revokeSession.useMutation();
	const passkeys = api.user.listPasskeys.useQuery();
	const act = useAct();
	const [twoFa, setTwoFa] = useState(false);
	const [addingPk, setAddingPk] = useState(false);
	const enabled = !!me.user?.twoFactorEnabled;
	const mine = (sessions.data ?? []).filter((s) => s.userId === me.user?.id).sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

	const addPasskey = async () => {
		setAddingPk(true);
		try {
			const r = await authClient.passkey.addPasskey({ name: `${parseUA(navigator.userAgent)}` });
			if (r?.error) toast.error(r.error.message ?? "Failed to add passkey");
			else {
				toast.success("Passkey added");
				await utils.user.listPasskeys.invalidate();
			}
		} catch {
			toast.error("Failed to add passkey");
		} finally {
			setAddingPk(false);
		}
	};
	const deletePasskey = (id: string) =>
		act(async () => {
			const r = await authClient.passkey.deletePasskey({ id });
			if (r?.error) throw new Error(r.error.message ?? "Failed to remove passkey");
			await utils.user.listPasskeys.invalidate();
		}, "Passkey removed");

	return (
		<>
			<AccountTitle>Security</AccountTitle>
			<section className="rwac-sec">
				<h2 className="rwac-h2">Two-factor authentication</h2>
				<p className="rwac-desc lg">Use an authentication app to get a verification code to log into your account safely.</p>
				<div className="rwac-sec-row">
					<Smartphone className="lucide" />
					<span className="grow">Authenticator App</span>
					{enabled && <span className="on"><CircleCheck className="lucide" style={{ width: 16, height: 16 }} />Enabled</span>}
					<button type="button" className="btn rwac-pout" onClick={() => setTwoFa(true)}>{enabled ? "Manage two-factor authentication" : "Set up two-factor authentication"}</button>
				</div>
			</section>

			<section className="rwac-sec" style={{ marginTop: 32 }}>
				<div className="row" style={{ gap: 24 }}>
					<div className="grow"><h2 className="rwac-h2">Passkeys</h2><p className="rwac-desc lg">Use your device's built-in authentication as a second verification step.</p></div>
					<button type="button" className="btn rwac-pout" disabled={addingPk} onClick={addPasskey}><Plus className="lucide" />Add Passkey</button>
				</div>
				{!!passkeys.data?.length && (
					<div className="rwac-card rwac-pk" style={{ borderRadius: 8 }}>
						{passkeys.data.map((p) => (
							<div key={p.id} className="rwac-key-row">
								<span className="rwac-ico-box sm"><Fingerprint className="lucide" /></span>
								<div className="grow">
									<div className="t">{p.name || "Unnamed passkey"}</div>
									<div className="s">{p.deviceType === "singleDevice" ? "This device only" : "Synced"}{p.createdAt ? ` · Added ${ago(p.createdAt)}` : ""}</div>
								</div>
								<button type="button" className="icon-btn sm" aria-label="Remove passkey" onClick={() => deletePasskey(p.id)}><Trash2 className="lucide" /></button>
							</div>
						))}
					</div>
				)}
			</section>
			<div className="rwac-sec-div" />

			<section className="rwac-sec" style={{ marginTop: 0 }}>
				<h2 className="rwac-h2">Sessions</h2>
				<p className="rwac-desc lg">View everything that has access to your account</p>
				<div className="rwac-sess" role="table">
					<div className="rwac-sess-h"><span>Name</span><span>IP Address</span><span>First Used</span><span /></div>
					{sessions.isLoading && <div className="rwac-sess-r"><span>Loading…</span></div>}
					{mine.map((s) => (
						<div key={s.id} className="rwac-sess-r">
							<div className="nm">
								<Globe className="lucide" />
								<span>{parseUA(s.userAgent)}{s.isCurrent && <span className="dev">(This Device)</span>}</span>
							</div>
							<span className="mono" style={{ fontSize: 14 }}>{s.ipAddress || "—"}</span>
							<span>{ago(s.createdAt)}</span>
							<Menu label="Session actions" triggerClassName="icon-btn" align="right" width={200} trigger={<MoreVertical className="lucide" />}>
								{s.isCurrent ? (
									<button type="button" className="mi" disabled style={{ opacity: 0.5 }}><LogOut className="lucide" />Current session</button>
								) : (
									<button type="button" className="mi danger" onClick={() => act(async () => { await revoke.mutateAsync({ sessionId: s.id }); await sessions.refetch(); }, "Session revoked")}>
										<LogOut className="lucide" />Revoke session
									</button>
								)}
							</Menu>
						</div>
					))}
				</div>
			</section>

			<TwoFactorDialog open={twoFa} enabled={enabled} onClose={() => setTwoFa(false)} />
		</>
	);
}

function TwoFactorDialog({ open, enabled, onClose }: { open: boolean; enabled: boolean; onClose: () => void }) {
	const utils = api.useUtils();
	const me = useMe();
	const copy = useCopy();
	const [step, setStep] = useState<"password" | "verify" | "codes" | "manage">("password");
	const [password, setPassword] = useState("");
	const [qr, setQr] = useState<string | null>(null);
	const [secret, setSecret] = useState("");
	const [otp, setOtp] = useState("");
	const [codes, setCodes] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const close = () => {
		setStep("password");
		setPassword("");
		setQr(null);
		setSecret("");
		setOtp("");
		setCodes([]);
		onClose();
	};
	const run = async (fn: () => Promise<void>) => {
		setBusy(true);
		try {
			await fn();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};
	const start = () =>
		run(async () => {
			if (enabled) {
				const r = await authClient.twoFactor.generateBackupCodes({ password });
				if (r.error) throw new Error(r.error.message ?? "Incorrect password");
				setCodes(r.data?.backupCodes ?? []);
				setStep("manage");
				return;
			}
			const { data, error } = await authClient.twoFactor.enable({ password });
			if (!data) throw new Error(error?.message ?? "Error enabling 2FA");
			setCodes(data.backupCodes ?? []);
			setQr(await QRCode.toDataURL(data.totpURI, { margin: 0, width: 256 }));
			setSecret(data.totpURI.split("secret=")[1]?.split("&")[0] ?? "");
			setStep("verify");
		});
	const verify = () =>
		run(async () => {
			const r = await authClient.twoFactor.verifyTotp({ code: otp });
			if (r.error) throw new Error(r.error.code === "INVALID_CODE" ? "Invalid verification code" : (r.error.message ?? "Verification failed"));
			await utils.user.get.invalidate();
			toast.success("Two-factor authentication enabled");
			setStep("codes");
		});
	const disable = () =>
		run(async () => {
			const r = await authClient.twoFactor.disable({ password });
			if (r.error) throw new Error(r.error.message ?? "Failed to disable 2FA");
			await utils.user.get.invalidate();
			toast.success("Two-factor authentication disabled");
			close();
		});
	const codesText = () => `Skyline 2FA backup codes for ${me.user?.email ?? ""}\n\n${codes.map((c, i) => `${i + 1}. ${c}`).join("\n")}\n`;

	const codesBox = (
		<>
			<div className="rwac-codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
			<button type="button" className="btn sm" style={{ marginTop: 12 }} onClick={() => { copy(codesText()); toast.success("Backup codes copied"); }}><Copy className="lucide" />Copy codes</button>
		</>
	);

	return (
		<Dialog open={open} onClose={close}>
			<DialogHead title={enabled && step !== "codes" ? "Manage two-factor authentication" : "Set up two-factor authentication"} onClose={close} />
			<div className="dialog-body">
				{step === "password" && (
					<form onSubmit={(e) => { e.preventDefault(); if (password) start(); }}>
						<p className="muted" style={{ margin: "0 0 16px" }}>Enter your password to {enabled ? "manage" : "set up"} two-factor authentication.</p>
						<label className="rwac-flabel" htmlFor="tfa-pw">Password</label>
						<input className="input" id="tfa-pw" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
					</form>
				)}
				{step === "verify" && (
					<>
						<p className="muted" style={{ margin: "0 0 16px" }}>Scan the QR code with an authenticator app (1Password, Authy, Google Authenticator…), then enter the 6-digit code it shows.</p>
						<div className="row" style={{ gap: 20, alignItems: "flex-start" }}>
							<div className="rwac-qr">{qr && <img src={qr} alt="2FA QR code" />}</div>
							<div className="grow">
								<label className="rwac-flabel" htmlFor="otp">Verification code</label>
								<input className="input mono" id="otp" inputMode="numeric" maxLength={6} placeholder="000000" autoComplete="one-time-code" autoFocus value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} />
								<p className="muted" style={{ margin: "12px 0 0", fontSize: 13 }}>Can't scan? Enter this key manually:</p>
								<button type="button" className="rwac-link-btn mono" style={{ fontSize: 12, wordBreak: "break-all", textAlign: "left" }} onClick={() => { copy(secret); toast.success("Setup key copied"); }}>{secret}</button>
							</div>
						</div>
					</>
				)}
				{step === "codes" && (
					<>
						<p className="muted" style={{ margin: "0 0 12px" }}>Save these backup codes somewhere safe. Each one signs you in once if you lose your authenticator.</p>
						{codesBox}
					</>
				)}
				{step === "manage" && (
					<>
						<p className="muted" style={{ margin: "0 0 12px" }}>New backup codes were generated; the previous ones no longer work.</p>
						{codesBox}
					</>
				)}
			</div>
			<div className="dialog-foot">
				{step === "password" && (
					<>
						<button type="button" className="btn" onClick={close}>Cancel</button>
						{enabled && <button type="button" className="btn danger" disabled={!password || busy} onClick={disable}>Disable 2FA</button>}
						<button type="button" className="btn primary" disabled={!password || busy} onClick={start}>{enabled ? "Regenerate backup codes" : "Continue"}</button>
					</>
				)}
				{step === "verify" && (
					<>
						<button type="button" className="btn" onClick={close}>Cancel</button>
						<button type="button" className="btn primary" disabled={otp.length !== 6 || busy} onClick={verify}>Verify &amp; Enable</button>
					</>
				)}
				{step === "codes" && <button type="button" className="btn primary" onClick={close}>Done</button>}
				{step === "manage" && <button type="button" className="btn primary" onClick={close}>Done</button>}
			</div>
		</Dialog>
	);
}
