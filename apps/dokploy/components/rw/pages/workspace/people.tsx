import { ChevronDown, CircleAlert, CircleCheck, Copy, EllipsisVertical, Plus, Search, ShieldCheck, Trash2, UserMinus, X } from "lucide-react";
import { motion } from "motion/react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { ago, cx, SPRING } from "@/components/rw/lib";
import { Avatar, useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu, useCopy } from "@/components/rw/ui";
import { authClient } from "@/lib/auth-client";
import { api } from "@/utils/api";
import { MemberPermissionsDialog } from "./member-permissions";
import { roleLabel, useAct } from "./common";

const ROLES: [string, string, string][] = [
	["admin", "Admin", "Full access"],
	["member", "Member", "Access granted per project"],
];

export function PeoplePage() {
	const [permsFor, setPermsFor] = useState<{ userId: string; name: string } | null>(null);
	const me = useMe();
	const utils = api.useUtils();
	const members = api.user.all.useQuery(undefined, { retry: false });
	const isAdmin = me.role === "owner" || me.role === "admin";
	const invitations = api.organization.allInvitations.useQuery(undefined, { enabled: isAdmin, retry: false });
	const updateRole = api.organization.updateMemberRole.useMutation();
	const removeUser = api.user.remove.useMutation();
	const removeInvitation = api.organization.removeInvitation.useMutation();
	const act = useAct();
	const copy = useCopy();
	const [tab, setTab] = useState<"people" | "security">("people");
	const [searching, setSearching] = useState(false);
	const [q, setQ] = useState("");
	const [invite, setInvite] = useState(false);
	const qRef = useRef<HTMLInputElement>(null);

	const people = members.data ?? [];
	const list = useMemo(() => {
		const s = q.trim().toLowerCase();
		return people.filter((m) => !s || `${m.user.firstName ?? ""} ${m.user.lastName ?? ""} ${m.user.email}`.toLowerCase().includes(s));
	}, [people, q]);
	const pending = (invitations.data ?? []).filter((i) => i.status === "pending");
	const without2fa = people.filter((m) => !m.user.twoFactorEnabled).length;

	const refresh = () => Promise.all([utils.user.all.invalidate(), utils.organization.allInvitations.invalidate()]);
	const removeMember = (m: (typeof people)[number]) =>
		act(async () => {
			const orgCount = await utils.user.checkUserOrganizations.fetch({ userId: m.user.id });
			if (orgCount <= 1) await removeUser.mutateAsync({ userId: m.user.id });
			else {
				const { error } = await authClient.organization.removeMember({ memberIdOrEmail: m.id });
				if (error) throw new Error(error.message ?? "Error removing member");
			}
			await refresh();
		}, "Member removed");

	return (
		<main className="rwws-pp rwws-root">
			<h1 className="rwws-pp-title">People</h1>

			<div className="rwws-pp-bar" role="tablist" aria-label="Access">
				{(["people", "security"] as const).map((k) => (
					<button key={k} type="button" role="tab" aria-selected={tab === k} className={cx("rwws-pp-tab", tab === k && "on")} onClick={() => setTab(k)}>
						{k === "people" ? "People" : "Security"}
						{k === "people" && <span className="rwws-pp-cnt">{people.length}</span>}
						{tab === k && <motion.span layoutId="rwws-pp-ind" className="ind" transition={SPRING.tab} />}
					</button>
				))}
				<div className="rwws-pp-actions">
					{searching ? (
						<div className="search rwws-pp-sinput">
							<Search className="lucide" />
							<input ref={qRef} autoFocus placeholder="Search people..." value={q} onChange={(e) => setQ(e.target.value)} onBlur={() => !q && setSearching(false)} />
						</div>
					) : (
						<button type="button" className="rwws-pp-search" aria-label="Search people" onClick={() => setSearching(true)}><Search className="lucide" /></button>
					)}
					{isAdmin && <button type="button" className="btn primary" onClick={() => setInvite(true)}><Plus className="lucide" />Invite</button>}
				</div>
			</div>

			{tab === "people" ? (
				<>
					<div className="rwws-pp-table" role="table">
						<div className="rwws-pp-row h" role="row"><span>Person</span><span>Role</span><span>2FA</span><span /></div>
						{members.isLoading && <div className="rwws-pp-row b"><span className="muted">Loading…</span></div>}
						{members.isError && <div className="rwws-pp-row b"><span className="muted">{members.error.message}</span></div>}
						{list.map((m) => {
							const name = `${m.user.firstName ?? ""} ${m.user.lastName ?? ""}`.trim() || m.user.email.split("@")[0]!;
							const self = m.user.id === me.user?.id;
							const canEditRole = isAdmin && !self && m.role !== "owner" && !(me.role === "admin" && m.role === "admin");
							return (
								<div key={m.id} className="rwws-pp-row b" role="row">
									<div className="rwws-pp-person">
										<Avatar size={32} image={m.user.image} initial={name.slice(0, 1).toUpperCase()} />
										<div style={{ minWidth: 0 }}>
											<div className="n">{name}{self && <span className="muted" style={{ fontWeight: 400 }}> (you)</span>}</div>
											<div className="e">{m.role === "owner" ? "Workspace Owner" : m.user.email}</div>
										</div>
									</div>
									{canEditRole ? (
										<Menu label="Change role" triggerClassName="rwws-pp-role" width={300} trigger={<>{roleLabel(m.role)}<ChevronDown className="lucide" style={{ width: 14, height: 14 }} /></>}>
											{ROLES.map(([k, l, d]) => (
												<button
													key={k}
													type="button"
													className={cx("mi", m.role === k && "sel")}
													onClick={() => act(async () => { await updateRole.mutateAsync({ memberId: m.id, role: k }); await refresh(); }, `Role changed to ${l}`)}
												>
													{l}<span className="right">{d}</span>
												</button>
											))}
										</Menu>
									) : (
										<span className="rwws-pp-role">{roleLabel(m.role)}</span>
									)}
									<span className={cx("rwws-pp-2fa", m.user.twoFactorEnabled && "on")}>
										{m.user.twoFactorEnabled ? <><CircleCheck className="lucide" />On</> : <><CircleAlert className="lucide" />Off</>}
									</span>
									{canEditRole ? (
										<Menu label="Member actions" triggerClassName="icon-btn sm" align="right" width={220} trigger={<EllipsisVertical className="lucide" />}>
											{m.role === "member" && (
												<button type="button" className="mi" onClick={() => setPermsFor({ userId: m.user.id, name })}><ShieldCheck className="lucide" />Permissions</button>
											)}
											<button type="button" className="mi danger" onClick={() => removeMember(m)}><UserMinus className="lucide" />Remove from workspace</button>
										</Menu>
									) : <span />}
								</div>
							);
						})}
						{!members.isLoading && !list.length && q && <div className="rwws-pp-row b"><span className="muted">No people match "{q}"</span></div>}
					</div>

					{pending.length > 0 && (
						<>
							<h2 className="rwws-pp-sub">Pending invitations <span className="rwws-pp-cnt">{pending.length}</span></h2>
							<div className="rwws-pp-table" role="table">
								<div className="rwws-pp-row inv h" role="row"><span>Email</span><span>Role</span><span>Expires</span><span /></div>
								{pending.map((i) => {
									const expired = new Date(i.expiresAt).getTime() < Date.now();
									const link = `${location.origin}/invitation?token=${i.id}`;
									return (
										<div key={i.id} className="rwws-pp-row inv b" role="row">
											<div className="rwws-pp-person"><Avatar size={32} initial={i.email.slice(0, 1).toUpperCase()} /><div style={{ minWidth: 0 }}><div className="n">{i.email}</div><div className="e">Invited {ago(i.createdAt)}</div></div></div>
											<span className="rwws-pp-role">{roleLabel(i.role)}</span>
											<span className="muted" style={{ fontSize: 13 }}>{expired ? "Expired" : new Date(i.expiresAt).toLocaleString("en-US")}</span>
											<Menu label="Invitation actions" triggerClassName="icon-btn sm" align="right" width={220} trigger={<EllipsisVertical className="lucide" />}>
												{!expired && <button type="button" className="mi" onClick={() => { copy(link); toast.success("Invitation link copied"); }}><Copy className="lucide" />Copy invite link</button>}
												{!expired && (
													<button
														type="button"
														className="mi"
														onClick={() => act(async () => { const r = await authClient.organization.cancelInvitation({ invitationId: i.id }); if (r.error) throw new Error(r.error.message); await refresh(); }, "Invitation cancelled")}
													>
														<X className="lucide" />Cancel invitation
													</button>
												)}
												<div className="msep" />
												<button type="button" className="mi danger" onClick={() => act(async () => { await removeInvitation.mutateAsync({ invitationId: i.id }); await refresh(); }, "Invitation removed")}><Trash2 className="lucide" />Remove</button>
											</Menu>
										</div>
									);
								})}
							</div>
						</>
					)}
				</>
			) : (
				<div className="rwws-pp-sec">
					<div className="it">
						<ShieldCheck className="lucide" style={{ color: without2fa ? "var(--yellow-text)" : "var(--green-text)" }} />
						<div className="grow">
							<h3>{without2fa ? `${without2fa} of ${people.length} members without 2FA` : "Every member has 2FA enabled"}</h3>
							<p>Each member turns on 2FA from Account Settings → Security.</p>
						</div>
					</div>
				</div>
			)}

			<InviteDialog open={invite} onClose={() => setInvite(false)} onDone={refresh} />
		{permsFor && <MemberPermissionsDialog userId={permsFor.userId} name={permsFor.name} onClose={() => setPermsFor(null)} />}
		</main>
	);
}

function InviteDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => Promise<unknown> }) {
	const me = useMe();
	const { data: org } = api.organization.active.useQuery();
	const { data: isCloud } = api.settings.isCloud.useQuery();
	const { data: providers } = api.notification.getEmailProviders.useQuery(undefined, { enabled: open, retry: false });
	const inviteMember = api.organization.inviteMember.useMutation();
	const sendInvitation = api.user.sendInvitation.useMutation();
	const createWithCredentials = api.user.createUserWithCredentials.useMutation();
	const copy = useCopy();
	const [mode, setMode] = useState<"invitation" | "credentials">("invitation");
	const [email, setEmail] = useState("");
	const [role, setRole] = useState("member");
	const [password, setPassword] = useState("");
	const [notificationId, setNotificationId] = useState("");
	const [link, setLink] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const emailProviders = (providers ?? []).filter((p) => p.email || p.resend);
	const valid = /^\S+@\S+\.\S+$/.test(email.trim()) && (mode === "invitation" || password.length >= 8);

	const close = () => {
		setEmail("");
		setPassword("");
		setLink(null);
		onClose();
	};
	const submit = async () => {
		setBusy(true);
		try {
			if (mode === "credentials") {
				await createWithCredentials.mutateAsync({ email: email.trim().toLowerCase(), password, role });
				toast.success("User created with initial credentials");
				await onDone();
				close();
				return;
			}
			const inv = await inviteMember.mutateAsync({ email: email.trim().toLowerCase(), role });
			const url = `${location.origin}/invitation?token=${inv?.id}`;
			if (!isCloud && notificationId && inv?.id) {
				await sendInvitation.mutateAsync({ invitationId: inv.id, notificationId }).then(
					() => toast.success("Invitation created and email sent"),
					(e: Error) => toast.error(e.message),
				);
			} else toast.success("Invitation created");
			await onDone();
			setLink(url);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const roles = ROLES.filter(([k]) => k !== "admin" || me.role === "owner" || me.role === "admin");
	return (
		<Dialog open={open} onClose={close}>
			<DialogHead title={`Invite to ${org?.name ?? "workspace"}`} onClose={close} />
			{link ? (
				<div className="dialog-body">
					<p className="muted" style={{ margin: "0 0 12px" }}>Share this link with {email}. It expires in 48 hours.</p>
					<div className="row" style={{ gap: 8 }}>
						<input className="input sm mono" readOnly value={link} onFocus={(e) => e.target.select()} />
						<button type="button" className="btn" onClick={() => { copy(link); toast.success("Copied to clipboard"); }}><Copy className="lucide" />Copy</button>
					</div>
				</div>
			) : (
				<div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
					{!isCloud && (
						<div className="rwws-seg2">
							<button type="button" className={cx(mode === "invitation" && "on")} onClick={() => setMode("invitation")}>Invitation link</button>
							<button type="button" className={cx(mode === "credentials" && "on")} onClick={() => setMode("credentials")}>Initial password</button>
						</div>
					)}
					<div><label className="field-label" htmlFor="inv-email">Email</label><input id="inv-email" className="input" type="email" placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></div>
					<div>
						<label className="field-label">Role</label>
						<Menu label="Role" triggerClassName="select input" width={512} trigger={<><span>{roleLabel(role)}</span><ChevronDown className="lucide" /></>}>
							{roles.map(([k, l, d]) => (
								<button key={k} type="button" className={cx("mi", role === k && "sel")} onClick={() => setRole(k)}>{l}<span className="right">{d}</span></button>
							))}
						</Menu>
					</div>
					{mode === "credentials" ? (
						<div><label className="field-label" htmlFor="inv-pw">Initial password</label><input id="inv-pw" className="input" type="password" placeholder="At least 8 characters" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></div>
					) : (
						!isCloud && (
							<div>
								<label className="field-label">Send email with</label>
								<Menu label="Email provider" triggerClassName="select input" width={512} trigger={<><span>{emailProviders.find((p) => p.notificationId === notificationId)?.name ?? "Don't send, copy the link"}</span><ChevronDown className="lucide" /></>}>
									<button type="button" className={cx("mi", !notificationId && "sel")} onClick={() => setNotificationId("")}>Don't send, copy the link</button>
									{emailProviders.map((p) => (
										<button key={p.notificationId} type="button" className={cx("mi", notificationId === p.notificationId && "sel")} onClick={() => setNotificationId(p.notificationId)}>{p.name}<span className="right">{p.email ? "SMTP" : "Resend"}</span></button>
									))}
								</Menu>
							</div>
						)
					)}
				</div>
			)}
			<div className="dialog-foot">
				{link ? (
					<button type="button" className="btn primary" onClick={close}>Done</button>
				) : (
					<>
						<button type="button" className="btn" onClick={close}>Cancel</button>
						<button type="button" className="btn primary" disabled={!valid || busy} onClick={submit}>{mode === "credentials" ? "Create User" : "Send Invite"}</button>
					</>
				)}
			</div>
		</Dialog>
	);
}
