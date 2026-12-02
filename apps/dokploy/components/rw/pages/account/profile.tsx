import { MoreHorizontal, Unlink } from "lucide-react";
import { useRouter } from "next/router";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Avatar, useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { authClient } from "@/lib/auth-client";
import { api } from "@/utils/api";
import { maskEmail, useAct } from "../workspace/common";
import { AccountTitle } from "./layout";
import { GithubIcon, GoogleIcon } from "./icons";

type LinkedAccount = { id: string; providerId: string; accountId: string };

export function AccountProfilePage() {
	const me = useMe();
	const utils = api.useUtils();
	const update = api.user.update.useMutation();
	const act = useAct();
	const [first, setFirst] = useState("");
	const [last, setLast] = useState("");
	const [image, setImage] = useState("");
	const [email, setEmail] = useState("");
	const [editEmail, setEditEmail] = useState(false);
	const u = me.user;
	useEffect(() => {
		if (!u) return;
		setFirst(u.firstName ?? "");
		setLast(u.lastName ?? "");
		setImage(u.image ?? "");
		setEmail(u.email);
	}, [u]);
	const dirty = !!u && (first !== (u.firstName ?? "") || last !== (u.lastName ?? "") || image !== (u.image ?? "") || email.trim().toLowerCase() !== u.email);
	const validImage = /^https?:\/\/.+|^data:image\//.test(image.trim());

	const saveInfo = () =>
		act(async () => {
			await update.mutateAsync({
				firstName: first.trim(),
				lastName: last.trim(),
				image: image.trim() || null,
				...(editEmail && email.trim() ? { email: email.trim().toLowerCase() } : {}),
			});
			await utils.user.get.invalidate();
			setEditEmail(false);
		}, "Account info updated");

	return (
		<>
			<AccountTitle>Account Settings</AccountTitle>

			<section className="rwac-sec">
				<h2 className="rwac-h2">Account Information</h2>
				<form style={{ marginTop: 32 }} onSubmit={(e) => { e.preventDefault(); if (dirty) saveInfo(); }}>
					<div className="rwac-fgrid">
						<div><label className="rwac-flabel" htmlFor="a-first">First name</label><input className="input" id="a-first" placeholder="name" value={first} onChange={(e) => setFirst(e.target.value)} autoComplete="off" /></div>
						<div><label className="rwac-flabel" htmlFor="a-last">Last name</label><input className="input" id="a-last" placeholder="last name" value={last} onChange={(e) => setLast(e.target.value)} autoComplete="off" /></div>
						<div>
							<label className="rwac-flabel" htmlFor="a-email">
								Email
								{!editEmail && <button type="button" className="rwac-link-btn" style={{ fontWeight: 500 }} onClick={() => setEditEmail(true)}>Change</button>}
							</label>
							{editEmail ? (
								<input className="input" id="a-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" />
							) : (
								<input className="input rwac-mask" id="a-email" value={maskEmail(u?.email)} readOnly />
							)}
						</div>
						<div>
							<label className="rwac-flabel" htmlFor="a-avatar">Avatar URL</label>
							<div className="row" style={{ gap: 16 }}>
								<input className="input" id="a-avatar" placeholder="https://avatar-url.png" value={image} onChange={(e) => setImage(e.target.value)} autoComplete="off" />
								<Avatar size={42} image={validImage ? image.trim() : null} initial={(first || me.initial).slice(0, 1).toUpperCase()} />
							</div>
						</div>
					</div>
					<button type="submit" className="btn primary" style={{ marginTop: 24 }} disabled={!dirty || update.isPending}>Update Info</button>
				</form>
			</section>

			<PasswordSection />

			<AccountIntegrations />

			<DangerSection />
		</>
	);
}

function IntCard({ icon, name, sub, children }: { icon: ReactNode; name: ReactNode; sub: ReactNode; children?: ReactNode }) {
	return (
		<div className="rwac-card rwac-int">
			<span className="rwac-ico-box">{icon}</span>
			<div className="rwac-int-txt">
				<div className="rwac-int-name">{name}</div>
				{typeof sub === "string" ? <p className="rwac-int-sub">{sub}</p> : <div className="rwac-int-sub">{sub}</div>}
			</div>
			{children}
		</div>
	);
}

function PasswordSection() {
	const hasPassword = api.user.hasPassword.useQuery();
	const update = api.user.update.useMutation();
	const act = useAct();
	const [cur, setCur] = useState("");
	const [next, setNext] = useState("");
	const [confirm, setConfirm] = useState("");
	const mismatch = !!confirm && next !== confirm;
	const valid = !!cur && next.length >= 8 && next === confirm;
	if (hasPassword.data === false) return null;
	return (
		<section className="rwac-sec">
			<h2 className="rwac-h2">Password</h2>
			<p className="rwac-desc">Changing your password signs you out of every other session.</p>
			<form
				style={{ marginTop: 24 }}
				onSubmit={async (e) => {
					e.preventDefault();
					if (!valid) return;
					const ok = await act(() => update.mutateAsync({ currentPassword: cur, password: next }), "Password updated");
					if (ok !== undefined) {
						setCur("");
						setNext("");
						setConfirm("");
					}
				}}
			>
				<div className="rwac-fgrid">
					<div><label className="rwac-flabel" htmlFor="pw-cur">Current password</label><input className="input" id="pw-cur" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" /></div>
					<div />
					<div><label className="rwac-flabel" htmlFor="pw-new">New password</label><input className="input" id="pw-new" type="password" placeholder="At least 8 characters" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" /></div>
					<div>
						<label className="rwac-flabel" htmlFor="pw-confirm">Confirm new password</label>
						<input className="input" id="pw-confirm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
						{mismatch && <p className="rwws-err">Passwords do not match</p>}
					</div>
				</div>
				<button type="submit" className="btn primary" style={{ marginTop: 24 }} disabled={!valid || update.isPending}>Change Password</button>
			</form>
		</section>
	);
}

function AccountIntegrations() {
	const [accounts, setAccounts] = useState<LinkedAccount[] | null>(null);
	const { data: providers } = api.gitProvider.getAll.useQuery(undefined, { retry: false });
	const load = useCallback(async () => {
		try {
			const { data } = await authClient.listAccounts();
			const list = Array.isArray(data) ? data : ((data as { accounts?: LinkedAccount[] } | null)?.accounts ?? []);
			setAccounts(list as LinkedAccount[]);
		} catch {
			setAccounts([]);
		}
	}, []);
	useEffect(() => {
		load();
	}, [load]);
	const link = async (provider: "github" | "google") => {
		const { error } = await authClient.linkSocial({ provider, callbackURL: "/account" });
		if (error) toast.error(error.message ?? `Could not connect ${provider}: the server needs ${provider.toUpperCase()}_CLIENT_ID/SECRET`);
	};
	const unlink = async (a: LinkedAccount) => {
		const { error } = await authClient.unlinkAccount({ providerId: a.providerId, accountId: a.accountId });
		if (error) toast.error(error.message ?? "Failed to unlink account");
		else {
			toast.success("Account disconnected");
			load();
		}
	};
	const gh = accounts?.find((a) => a.providerId === "github");
	const google = accounts?.find((a) => a.providerId === "google");
	const ghApps = (providers ?? []).filter((p) => p.providerType === "github");
	const canUnlink = (accounts?.length ?? 0) > 1;
	const card = (a: LinkedAccount | undefined, label: string) =>
		a ? (
			<Menu label={`${label} options`} triggerClassName="icon-btn" align="right" width={220} trigger={<MoreHorizontal className="lucide" />}>
				<button type="button" className="mi danger" disabled={!canUnlink} onClick={() => unlink(a)}><Unlink className="lucide" />{canUnlink ? "Disconnect" : "Only sign-in method"}</button>
			</Menu>
		) : (
			<button type="button" className="btn rwac-pout rwac-f16 rwac-h40" onClick={() => link(label === "GitHub" ? "github" : "google")}>Connect</button>
		);

	return (
		<section className="rwac-sec">
			<h2 className="rwac-h2">Account Integrations</h2>
			<div className="rwac-int-list">
				<IntCard
					icon={<GithubIcon />}
					name="GitHub"
					sub={
						<>
							<p className="rwac-int-sub">{gh ? <>Connected · account <b>{gh.accountId}</b></> : "Use GitHub to log in to your account"}</p>
							<p className="rwac-int-sub" style={{ marginTop: 8 }}>
								{ghApps.length ? <>GitHub App installed ({ghApps.map((p) => p.name).join(", ")}) – </> : "No GitHub App installed – "}
								<a className="rwac-link-btn" href="/workspace/developer">Configure</a>
							</p>
						</>
					}
				>
					{card(gh, "GitHub")}
				</IntCard>
				<IntCard icon={<GoogleIcon />} name="Google" sub={google ? <p className="rwac-int-sub">Connected · account <b>{google.accountId}</b></p> : "Use Google to log in to your account"}>
					{card(google, "Google")}
				</IntCard>
			</div>
		</section>
	);
}

function DangerSection() {
	const router = useRouter();
	const me = useMe();
	const hasPassword = api.user.hasPassword.useQuery();
	const request = api.user.requestAccountDeletionCode.useMutation();
	const del = api.user.deleteAccount.useMutation();
	const [open, setOpen] = useState(false);
	const [step, setStep] = useState<"confirm" | "code">("confirm");
	const [typed, setTyped] = useState("");
	const [password, setPassword] = useState("");
	const [code, setCode] = useState("");
	const name = me.name || me.user?.email || "";
	const close = () => {
		setOpen(false);
		setStep("confirm");
		setTyped("");
		setPassword("");
		setCode("");
	};
	return (
		<section className="rwac-sec">
			<h2 className="rwac-h2">Danger</h2>
			<p className="rwac-desc">Permanently delete your account and everything it owns. This cannot be undone.</p>
			<button type="button" className="btn danger" style={{ marginTop: 24 }} onClick={() => setOpen(true)}>Delete Account</button>
			<Dialog open={open} onClose={close}>
				<DialogHead title="Delete Account" danger onClose={close} />
				{step === "confirm" ? (
					<div className="dialog-body">
						<p className="muted" style={{ margin: "0 0 16px" }}>This will permanently delete your account, your workspace and all of its projects and services. We email you a confirmation code first.</p>
						<label className="rwac-flabel" htmlFor="del-confirm" style={{ display: "block" }}>Type <b style={{ color: "var(--fg)" }}>{name}</b> to confirm</label>
						<input className="input" id="del-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
						{hasPassword.data && (
							<>
								<label className="rwac-flabel" htmlFor="del-pw" style={{ marginTop: 16 }}>Password</label>
								<input className="input" id="del-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
							</>
						)}
					</div>
				) : (
					<div className="dialog-body">
						<p className="muted" style={{ margin: "0 0 16px" }}>Enter the code we sent to {maskEmail(me.user?.email)}.</p>
						<label className="rwac-flabel" htmlFor="del-code">Confirmation code</label>
						<input className="input mono" id="del-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" />
					</div>
				)}
				<div className="dialog-foot">
					<button type="button" className="btn" onClick={close}>Cancel</button>
					{step === "confirm" ? (
						<button
							type="button"
							className="btn danger"
							disabled={typed !== name || (hasPassword.data && !password) || request.isPending}
							onClick={async () => {
								try {
									await request.mutateAsync({ password: password || undefined });
									setStep("code");
								} catch (e) {
									toast.error(e instanceof Error ? e.message : String(e));
								}
							}}
						>
							Send code
						</button>
					) : (
						<button
							type="button"
							className="btn danger"
							disabled={!code.trim() || del.isPending}
							onClick={async () => {
								try {
									await del.mutateAsync({ code: code.trim() });
									await authClient.signOut();
									router.push("/");
								} catch (e) {
									toast.error(e instanceof Error ? e.message : String(e));
								}
							}}
						>
							Delete Account
						</button>
					)}
				</div>
			</Dialog>
		</section>
	);
}
