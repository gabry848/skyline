import {
	EllipsisVertical,
	ExternalLink,
	GitBranch,
	KeyRound,
	Link2,
	Pencil,
	Plug,
	Plus,
	Settings,
	Trash2,
	Users,
} from "lucide-react";
import { useRouter } from "next/router";
import {
	type ComponentType,
	type ReactNode,
	useEffect,
	useMemo,
	useState,
} from "react";
import { toast } from "sonner";
import {
	BitbucketIcon,
	GiteaIcon,
	GitlabIcon,
} from "@/components/icons/data-tools-icons";
import { ago, cx, PRODUCT_NAME, type RouterOutputs } from "@/components/rw/lib";
import { PixelHero } from "@/components/rw/pixel-hero";
import { Logo, useMe } from "@/components/rw/shell";
import { Dialog, DialogHead, Menu } from "@/components/rw/ui";
import { api } from "@/utils/api";
import { getGiteaOAuthUrl } from "@/utils/gitea-utils";
import { DEFAULT_GITHUB_URL } from "@/utils/github-utils";
import { useUrl } from "@/utils/hooks/use-url";
import { GithubIcon } from "../account/icons";
import { LoadingRows, useAct } from "./common";
import {
	Advanced,
	ConfirmDialog,
	CopyField,
	errMsg,
	isEmail,
	isUrl,
	TextField,
	useHeld,
} from "./settings-form";

type Provider = RouterOutputs["gitProvider"]["getAll"][number];
type Kind = Provider["providerType"];
type GithubInfo = NonNullable<Provider["github"]>;
type AppStatus = RouterOutputs["rw"]["githubAppStatus"];
type Tone = "ok" | "warn" | "bad" | "dim";

const KINDS: Record<Kind, { label: string; Icon: ComponentType }> = {
	github: { label: "GitHub App", Icon: GithubIcon },
	gitlab: { label: "GitLab", Icon: GitlabIcon },
	bitbucket: { label: "Bitbucket", Icon: BitbucketIcon },
	gitea: { label: "Gitea", Icon: GiteaIcon },
};

const hostOf = (u?: string | null) => {
	if (!u) return "";
	try {
		return new URL(u).host;
	} catch {
		return u;
	}
};

// Providers created by the manifest flow store the app's html_url; older ones may hold the slug.
const appUrl = (g: GithubInfo) =>
	!g.githubAppName
		? ""
		: /^https?:\/\//.test(g.githubAppName)
			? g.githubAppName
			: `${g.githubUrl}/apps/${g.githubAppName}`;

const installUrl = (g: GithubInfo) =>
	`${appUrl(g)}/installations/new?state=gh_setup:${g.githubId}`;

const appSettingsUrl = (g: GithubInfo, s: AppStatus) =>
	s.app.ownerIsOrg
		? `${g.githubUrl}/organizations/${s.app.owner}/settings/apps/${s.app.slug}`
		: `${g.githubUrl}/settings/apps/${s.app.slug}`;

const gitlabAuthorizeUrl = (gitlabId: string) =>
	`/api/providers/gitlab/authorize?gitlabId=${encodeURIComponent(gitlabId)}`;

const authorizeUrlOf = (p: Provider) =>
	p.gitlab
		? gitlabAuthorizeUrl(p.gitlab.gitlabId)
		: p.gitea
			? getGiteaOAuthUrl(p.gitea.giteaId)
			: "";

function providerStatus(
	p: Provider,
	s: AppStatus | undefined,
	checking: boolean,
	err: string | undefined,
): { tone: Tone; label: string; title?: string } {
	const g = p.github;
	if (g) {
		if (!g.githubAppId)
			return {
				tone: "bad",
				label: "Setup incomplete",
				title: "GitHub did not hand the app credentials back to Skyline",
			};
		if (!g.githubInstallationId)
			return s?.unlinked.length
				? {
						tone: "warn",
						label: "Not linked",
						title: `Installed on ${s.unlinked.map((i) => `@${i.account}`).join(", ")}, but Skyline has no installation recorded`,
					}
				: { tone: "warn", label: "Not installed" };
		if (checking) return { tone: "dim", label: "Checking…" };
		if (err) return { tone: "warn", label: "Not verified", title: err };
		if (s?.missing)
			return {
				tone: "bad",
				label: "Uninstalled",
				title: "The installation Skyline uses no longer exists on GitHub",
			};
		if (s?.installation?.suspended) return { tone: "warn", label: "Suspended" };
		return { tone: "ok", label: "Installed" };
	}
	if (p.gitlab || p.gitea)
		return (p.gitlab ?? p.gitea)?.isConfigured
			? { tone: "ok", label: "Connected" }
			: { tone: "warn", label: "Not authorized" };
	return p.bitbucket?.isDeprecated
		? {
				tone: "warn",
				label: "App password",
				title:
					"Bitbucket app passwords are deprecated and announced to stop working after 9 June 2026: switch to an API token",
			}
		: { tone: "ok", label: "API token" };
}

function useCallbackNotice() {
	const router = useRouter();
	const utils = api.useUtils();
	useEffect(() => {
		if (!router.isReady) return;
		const { github, connected, error } = router.query;
		if (!github && !connected && !error) return;
		if (github === "created")
			toast.success(
				"GitHub App created. Install it on the account or organization that owns your repositories.",
				{ id: "gp-callback" },
			);
		else if (github === "installed")
			toast.success("GitHub App installed", { id: "gp-callback" });
		else if (connected === "gitlab" || connected === "gitea")
			toast.success(`${KINDS[connected].label} connected`, {
				id: "gp-callback",
			});
		else if (typeof error === "string")
			toast.error(error, { id: "gp-callback" });
		void utils.gitProvider.getAll.invalidate();
		void router.replace(
			router.asPath.split("?")[0] ?? "/workspace/developer",
			undefined,
			{
				shallow: true,
			},
		);
	}, [router.isReady, router.query]);
}

export function GitProviders() {
	const me = useMe();
	const utils = api.useUtils();
	const providers = api.gitProvider.getAll.useQuery(undefined, {
		retry: false,
	});
	const perms = api.user.getPermissions.useQuery(undefined, { retry: false });
	const remove = api.gitProvider.remove.useMutation();
	const act = useAct();
	const [adding, setAdding] = useState<Kind | null>(null);
	const [editing, setEditing] = useState<Provider | null>(null);
	const [removing, setRemoving] = useState<Provider | null>(null);
	const removed = useHeld(removing, !!removing);
	useCallbackNotice();

	const list = providers.data ?? [];
	const canCreate = !!perms.data?.gitProviders.create;
	const canDelete = !!perms.data?.gitProviders.delete;
	const isAdmin = me.role === "owner" || me.role === "admin";
	const open = (k: Kind) => (p: Provider | null) =>
		p ? p.providerType === k : adding === k;
	const close = () => {
		setAdding(null);
		setEditing(null);
	};

	return (
		<section id="git-providers" style={{ paddingTop: 48 }}>
			<div className="row" style={{ justifyContent: "space-between" }}>
				<h2 className="rwws-h2">
					Git Providers <span className="rwws-cnt">{list.length}</span>
				</h2>
				{canCreate && (
					<Menu
						label="Add git provider"
						triggerClassName="btn rwws-soft"
						align="right"
						width={220}
						trigger={
							<>
								<Plus className="lucide" />
								Add Provider
							</>
						}
					>
						{(Object.keys(KINDS) as Kind[]).map((k) => {
							const { Icon, label } = KINDS[k];
							return (
								<button
									key={k}
									type="button"
									className="mi"
									onClick={() => setAdding(k)}
								>
									<span className="rwsp-mi-ico">
										<Icon />
									</span>
									{label}
								</button>
							);
						})}
					</Menu>
				)}
			</div>
			<p className="rwws-desc" style={{ marginTop: 8 }}>
				GitHub Apps, GitLab, Bitbucket and Gitea connections used to deploy from
				private repositories.
			</p>
			{providers.isLoading ? (
				<div style={{ marginTop: 24 }}>
					<LoadingRows n={2} h={64} />
				</div>
			) : list.length ? (
				<div className="list rwws-dv-list">
					{list.map((p) => (
						<ProviderRow
							key={p.gitProviderId}
							p={p}
							canManage={p.isOwner || isAdmin}
							canDelete={canDelete}
							onEdit={() => setEditing(p)}
							onRemove={() => setRemoving(p)}
						/>
					))}
				</div>
			) : (
				<div className="rwws-dash rwws-dv-empty">
					<GitBranch className="lucide" />
					<h3>No git providers</h3>
					<p>
						{canCreate ? (
							<button type="button" onClick={() => setAdding("github")}>
								Connect a GitHub App
							</button>
						) : (
							"Connect a GitHub App"
						)}{" "}
						or a GitLab, Bitbucket or Gitea account to deploy from private
						repositories.
					</p>
				</div>
			)}
			{providers.isError && (
				<p className="rwws-err">{providers.error.message}</p>
			)}

			<GithubCreateDialog open={adding === "github"} onClose={close} />
			<GithubEditDialog
				provider={editing?.github ? editing : null}
				onClose={close}
			/>
			<GitlabDialog
				open={open("gitlab")(editing)}
				provider={editing?.gitlab ? editing : null}
				onClose={close}
			/>
			<GiteaDialog
				open={open("gitea")(editing)}
				provider={editing?.gitea ? editing : null}
				onClose={close}
			/>
			<BitbucketDialog
				open={open("bitbucket")(editing)}
				provider={editing?.bitbucket ? editing : null}
				onClose={close}
			/>
			<ConfirmDialog
				open={!!removing}
				title={`Remove ${removed?.name ?? "provider"}`}
				text={
					<>
						Services that deploy from this{" "}
						{removed ? KINDS[removed.providerType].label : ""} connection stop
						pulling new commits.
						{removed?.sharedWithOrganization
							? " It is shared with the workspace, so every member loses it."
							: ""}
						{removed?.github
							? " The app itself stays on GitHub: uninstall or delete it there if you no longer need it."
							: ""}
					</>
				}
				action="Remove"
				onClose={() => setRemoving(null)}
				onConfirm={() =>
					act(async () => {
						if (!removing) return;
						await remove.mutateAsync({ gitProviderId: removing.gitProviderId });
						await utils.gitProvider.getAll.invalidate();
						setRemoving(null);
					}, "Git provider removed")
				}
			/>
		</section>
	);
}

function ProviderRow({
	p,
	canManage,
	canDelete,
	onEdit,
	onRemove,
}: {
	p: Provider;
	canManage: boolean;
	canDelete: boolean;
	onEdit: () => void;
	onRemove: () => void;
}) {
	const utils = api.useUtils();
	const act = useAct();
	const share = api.gitProvider.toggleShare.useMutation();
	const link = api.rw.githubLinkInstallation.useMutation();
	const testGithub = api.github.testConnection.useMutation();
	const testGitlab = api.gitlab.testConnection.useMutation();
	const testGitea = api.gitea.testConnection.useMutation();
	const testBitbucket = api.bitbucket.testConnection.useMutation();
	const g = p.github;
	const status = api.rw.githubAppStatus.useQuery(
		{ githubId: g?.githubId ?? "" },
		{
			enabled: !!g?.githubAppId,
			retry: false,
			staleTime: 60_000,
			refetchOnWindowFocus: false,
		},
	);
	const s = status.data;
	const kind = KINDS[p.providerType];
	const st = providerStatus(
		p,
		s,
		status.isLoading && !!g?.githubAppId,
		status.error?.message,
	);
	const authorizeUrl = authorizeUrlOf(p);
	const connected = g
		? !!g.githubInstallationId
		: p.bitbucket
			? true
			: !!(p.gitlab ?? p.gitea)?.isConfigured;

	const test = async () => {
		const id = toast.loading(`Testing ${p.name}…`);
		try {
			let msg = "";
			if (p.github)
				msg = await testGithub.mutateAsync({ githubId: p.github.githubId });
			else if (p.gitlab) {
				const d = await utils.gitlab.one.fetch({ gitlabId: p.gitlab.gitlabId });
				msg = await testGitlab.mutateAsync({
					gitlabId: p.gitlab.gitlabId,
					groupName: d.groupName ?? undefined,
				});
			} else if (p.gitea)
				msg = await testGitea.mutateAsync({ giteaId: p.gitea.giteaId });
			else if (p.bitbucket) {
				const d = await utils.bitbucket.one.fetch({
					bitbucketId: p.bitbucket.bitbucketId,
				});
				msg = await testBitbucket.mutateAsync({
					bitbucketId: p.bitbucket.bitbucketId,
					bitbucketUsername: d.bitbucketUsername ?? undefined,
					bitbucketEmail: d.bitbucketEmail || undefined,
					workspaceName: d.bitbucketWorkspaceName || undefined,
				});
			}
			toast.success(`${p.name}: ${msg}`, { id });
		} catch (e) {
			toast.error(`${p.name}: ${errMsg(e)}`, {
				id,
				action:
					authorizeUrl && canManage
						? {
								label: "Authorize",
								onClick: () => location.assign(authorizeUrl),
							}
						: undefined,
			});
		}
	};

	const linkTo = (installationId: number, account: string) =>
		act(async () => {
			if (!g) return;
			await link.mutateAsync({ githubId: g.githubId, installationId });
			await Promise.all([
				utils.gitProvider.getAll.invalidate(),
				utils.rw.githubAppStatus.invalidate({ githubId: g.githubId }),
			]);
		}, `Linked the installation on @${account}`);

	const toggleShare = () =>
		act(
			async () => {
				await share.mutateAsync({
					gitProviderId: p.gitProviderId,
					sharedWithOrganization: !p.sharedWithOrganization,
				});
				await utils.gitProvider.getAll.invalidate();
			},
			p.sharedWithOrganization
				? "Provider is private again"
				: "Provider shared with the workspace",
		);

	let primary: ReactNode = null;
	if (canManage && g?.githubAppId && !g.githubInstallationId) {
		const un = s?.unlinked ?? [];
		primary = un.length ? (
			<Menu
				label="Link installation"
				triggerClassName="btn sm"
				align="right"
				width={240}
				trigger={
					<>
						<Link2 className="lucide" />
						Link
					</>
				}
			>
				{un.map((i) => (
					<button
						key={i.id}
						type="button"
						className="mi"
						onClick={() => linkTo(i.id, i.account)}
					>
						<span className="rwsp-mi-ico">
							<GithubIcon />
						</span>
						@{i.account}
					</button>
				))}
			</Menu>
		) : (
			<a className="btn sm primary" href={installUrl(g)}>
				Install
			</a>
		);
	} else if (canManage && g && s?.missing) {
		primary = (
			<a className="btn sm primary" href={installUrl(g)}>
				Reinstall
			</a>
		);
	} else if (canManage && authorizeUrl && !connected) {
		primary = (
			<a className="btn sm primary" href={authorizeUrl}>
				Authorize
			</a>
		);
	}

	const host = g
		? hostOf(g.githubUrl)
		: p.gitlab
			? hostOf(p.gitlab.gitlabUrl)
			: p.gitea
				? hostOf(p.gitea.giteaUrl)
				: "bitbucket.org";
	const inst = s?.installation;
	const reinstall = !!(g?.githubAppId && canManage && g.githubInstallationId);
	const reauthorize = !!(authorizeUrl && connected && canManage);
	const top = connected || !!inst || !!(g && s) || reinstall || reauthorize;
	const sub = [
		kind.label,
		host,
		inst
			? `@${inst.account} · ${inst.selection === "all" ? "all repositories" : "selected repositories"}`
			: "",
		p.bitbucket?.bitbucketUsername ? `@${p.bitbucket.bitbucketUsername}` : "",
		`added ${ago(p.createdAt)}`,
	].filter(Boolean);

	return (
		<div className="rwsp-row">
			<span className="rwsp-ico">
				<kind.Icon />
			</span>
			<div className="grow" style={{ minWidth: 0 }}>
				<div className="n">
					<span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
						{p.name}
					</span>
					{!p.isOwner && (
						<span className="rwsp-tag">
							<Users className="lucide" />
							Shared with you
						</span>
					)}
					{p.isOwner && p.sharedWithOrganization && (
						<span className="rwsp-tag">
							<Users className="lucide" />
							Shared
						</span>
					)}
				</div>
				<div className="d">{sub.join(" · ")}</div>
			</div>
			<span className={cx("rwsp-status", st.tone)} title={st.title}>
				<span className="dot" />
				{st.label}
			</span>
			{primary}
			{(top || canManage || p.isOwner) && (
				<Menu
					label={`${p.name} actions`}
					triggerClassName="icon-btn sm"
					align="right"
					width={250}
					trigger={<EllipsisVertical className="lucide" />}
				>
					{connected && (
						<button type="button" className="mi" onClick={() => void test()}>
							<Plug className="lucide" />
							Test connection
						</button>
					)}
					{inst && (
						<a
							className="mi"
							href={inst.htmlUrl}
							target="_blank"
							rel="noreferrer"
						>
							<ExternalLink className="lucide" />
							Configure installation
						</a>
					)}
					{g && s && (
						<a
							className="mi"
							href={appSettingsUrl(g, s)}
							target="_blank"
							rel="noreferrer"
						>
							<Settings className="lucide" />
							App settings on GitHub
						</a>
					)}
					{g && reinstall && (
						<a className="mi" href={installUrl(g)}>
							<Plus className="lucide" />
							Install on another account
						</a>
					)}
					{reauthorize && (
						<a className="mi" href={authorizeUrl}>
							<KeyRound className="lucide" />
							Authorize again
						</a>
					)}
					{canManage && (
						<>
							{top && <div className="msep" />}
							<button type="button" className="mi" onClick={onEdit}>
								<Pencil className="lucide" />
								Edit
							</button>
						</>
					)}
					{p.isOwner && (
						<button
							type="button"
							className="mi"
							role="menuitemcheckbox"
							aria-checked={p.sharedWithOrganization}
							data-keep
							disabled={share.isPending}
							onClick={() => void toggleShare()}
						>
							<Users className="lucide" />
							Share with workspace
							<span
								className={cx("switch", p.sharedWithOrganization && "on")}
								aria-hidden="true"
							/>
						</button>
					)}
					{canManage && canDelete && (
						<>
							<div className="msep" />
							<button type="button" className="mi danger" onClick={onRemove}>
								<Trash2 className="lucide" />
								Remove
							</button>
						</>
					)}
				</Menu>
			)}
		</div>
	);
}

function DialogFoot({
	onClose,
	onSave,
	saveLabel,
	disabled,
	form,
}: {
	onClose: () => void;
	onSave?: () => void;
	saveLabel: string;
	disabled: boolean;
	form?: string;
}) {
	return (
		<div className="dialog-foot">
			<div className="eq-btns">
				<button type="button" className="btn" onClick={onClose}>
					Cancel
				</button>
				<button
					type={form ? "submit" : "button"}
					form={form}
					className="btn primary"
					disabled={disabled}
					onClick={onSave}
				>
					{saveLabel}
				</button>
			</div>
		</div>
	);
}

function GithubCreateDialog({
	open,
	onClose,
}: {
	open: boolean;
	onClose: () => void;
}) {
	const origin = useUrl();
	const { data: org } = api.organization.active.useQuery();
	const { data: session } = api.user.session.useQuery();
	const [owner, setOwner] = useState<"user" | "org">("user");
	const [orgName, setOrgName] = useState("");
	const baseUrl = DEFAULT_GITHUB_URL;
	const name = useMemo(
		() =>
			`${PRODUCT_NAME.replace(/\s+/g, "-").slice(0, 12)}-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`,
		[open],
	);
	useEffect(() => {
		if (!open) return;
		setOwner("user");
		setOrgName("");
	}, [open]);

	const orgId = org?.id ?? "";
	const userId = session?.user?.id ?? "";
	const webhook = `${origin}/api/deploy/github`;
	const callback = `${origin}/api/providers/github/setup`;
	const manifest = JSON.stringify({
		redirect_url: `${callback}?organizationId=${orgId}&userId=${userId}&githubUrl=${encodeURIComponent(baseUrl)}`,
		name,
		url: origin,
		hook_attributes: { url: webhook },
		callback_urls: [callback],
		public: false,
		request_oauth_on_install: true,
		default_permissions: {
			contents: "read",
			metadata: "read",
			emails: "read",
			pull_requests: "write",
		},
		default_events: ["pull_request", "push"],
	});
	const slug = encodeURIComponent(orgName.trim());
	const state = `gh_init:${orgId}:${userId}`;
	const action =
		owner === "org"
			? `${baseUrl}/organizations/${slug}/settings/apps/new?state=${state}`
			: `${baseUrl}/settings/apps/new?state=${state}`;
	const valid =
		!!origin && !!orgId && !!userId && (owner === "user" || !!slug);

	return (
		<Dialog open={open} onClose={onClose}>
			<ProviderHero kind="github" />
			<div className="dialog-head">
				<h2>Connect GitHub</h2>
				<div className="rwsp-seg-sm" role="radiogroup" aria-label="Create the app under">
					<button type="button" role="radio" aria-checked={owner === "user"} className={cx(owner === "user" && "on")} onClick={() => setOwner("user")}>
						Personal
					</button>
					<button type="button" role="radio" aria-checked={owner === "org"} className={cx(owner === "org" && "on")} onClick={() => setOwner("org")}>
						Organization
					</button>
				</div>
			</div>
			<form id="rwsp-gh-manifest" className={cx("dialog-body", owner === "user" && "rwsp-empty")} action={action} method="post">
				<input type="hidden" name="manifest" value={manifest} />
				{owner === "org" && (
					<div className="rwsp-grid">
						<TextField label="Organization" value={orgName} onChange={setOrgName} placeholder="my-org" mono wide />
					</div>
				)}
			</form>
			<DialogFoot
				onClose={onClose}
				saveLabel="Continue on GitHub"
				disabled={!valid}
				form="rwsp-gh-manifest"
			/>
		</Dialog>
	);
}

function GithubEditDialog({
	provider: current,
	onClose,
}: {
	provider: Provider | null;
	onClose: () => void;
}) {
	const provider = useHeld(current, !!current);
	const utils = api.useUtils();
	const act = useAct();
	const update = api.github.update.useMutation();
	const [name, setName] = useState("");
	const [app, setApp] = useState("");
	const g = provider?.github;
	useEffect(() => {
		if (!current) return;
		setName(current.name);
		setApp(current.github?.githubAppName ?? "");
	}, [current]);
	const valid = !!name.trim() && !!app.trim();
	const save = () =>
		act(async () => {
			if (!provider || !g) return;
			await update.mutateAsync({
				githubId: g.githubId,
				gitProviderId: provider.gitProviderId,
				name: name.trim(),
				githubAppName: app.trim(),
			});
			await utils.gitProvider.getAll.invalidate();
			onClose();
		}, "GitHub App saved");

	return (
		<Dialog open={!!current} onClose={onClose}>
			<DialogHead title="Edit GitHub App" onClose={onClose} />
			<div className="dialog-body">
				<div className="rwsp-grid">
					<TextField label="Name" value={name} onChange={setName} wide />
					<TextField
						label="App URL"
						value={app}
						onChange={setApp}
						mono
						wide
					/>
				</div>
			</div>
			<DialogFoot
				onClose={onClose}
				onSave={() => void save()}
				saveLabel="Save"
				disabled={!valid || update.isPending}
			/>
		</Dialog>
	);
}

const GITLAB_EMPTY = {
	name: "GitLab",
	url: "https://gitlab.com",
	internal: "",
	appId: "",
	secret: "",
	group: "",
};

function GitlabDialog({
	open,
	provider: current,
	onClose,
}: {
	open: boolean;
	provider: Provider | null;
	onClose: () => void;
}) {
	const provider = useHeld(current, open);
	const origin = useUrl();
	const utils = api.useUtils();
	const act = useAct();
	const gitlabId = provider?.gitlab?.gitlabId ?? "";
	const one = api.gitlab.one.useQuery(
		{ gitlabId },
		{ enabled: open && !!gitlabId, retry: false },
	);
	const member = api.user.get.useQuery();
	const create = api.gitlab.create.useMutation();
	const update = api.gitlab.update.useMutation();
	const [f, setF] = useState(GITLAB_EMPTY);
	const set = (k: keyof typeof GITLAB_EMPTY) => (v: string) =>
		setF((x) => ({ ...x, [k]: v }));
	useEffect(() => {
		if (!open) return;
		const d = one.data;
		setF(
			d
				? {
						name: d.gitProvider.name,
						url: d.gitlabUrl,
						internal: d.gitlabInternalUrl ?? "",
						appId: d.applicationId ?? "",
						secret: "",
						group: d.groupName ?? "",
					}
				: GITLAB_EMPTY,
		);
	}, [open, one.data]);

	const editing = !!provider;
	const redirectUri =
		one.data?.redirectUri || `${origin}/api/providers/gitlab/callback`;
	const url = f.url.trim().replace(/\/+$/, "");
	const valid =
		!!f.name.trim() &&
		isUrl(url) &&
		(!f.internal.trim() || isUrl(f.internal.trim())) &&
		(editing || (!!f.appId.trim() && !!f.secret.trim())) &&
		!!origin;
	const save = () =>
		act(
			async () => {
				const base = {
					name: f.name.trim(),
					gitlabUrl: url,
					groupName: f.group.trim(),
				};
				if (provider) {
					await update.mutateAsync({
						...base,
						gitlabId,
						gitProviderId: provider.gitProviderId,
						gitlabInternalUrl: f.internal.trim() || null,
						applicationId: f.appId.trim() || undefined,
						secret: f.secret.trim() || undefined,
					});
					await utils.gitProvider.getAll.invalidate();
					onClose();
					return;
				}
				await create.mutateAsync({
					...base,
					gitlabInternalUrl: f.internal.trim() || undefined,
					applicationId: f.appId.trim(),
					secret: f.secret.trim(),
					redirectUri,
					authId: member.data?.id ?? "",
				});
				await utils.gitProvider.getAll.invalidate();
				const created = utils.gitProvider.getAll
					.getData()
					?.find(
						(p) => p.gitlab && !p.gitlab.isConfigured && p.name === base.name,
					);
				onClose();
				if (created?.gitlab)
					location.assign(gitlabAuthorizeUrl(created.gitlab.gitlabId));
			},
			editing
				? "GitLab provider saved"
				: "GitLab provider added: authorize it on GitLab",
		);

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<ProviderHero kind="gitlab" />
			<DialogHead
				title={editing ? "Edit GitLab" : "Connect GitLab"}
				onClose={onClose}
			/>
			<div className="dialog-body rwsp-scroll">
				{!editing && (
					<SetupLink
						href={`${isUrl(url) ? url : GITLAB_EMPTY.url}/-/profile/applications`}
						label="Create the application on GitLab"
						scopes={["api", "read_user", "read_repository"]}
					/>
				)}
				<div className="rwsp-grid">
					<TextField label="Application ID" value={f.appId} onChange={set("appId")} mono />
					<TextField
						label="Secret"
						value={f.secret}
						onChange={set("secret")}
						type="password"
						mono
						placeholder={editing ? "Leave blank to keep the current secret" : ""}
					/>
				</div>
				<Advanced open={editing}>
					<div className="rwsp-grid">
						<CopyField label="Redirect URI" value={redirectUri} />
						<TextField label="Name" value={f.name} onChange={set("name")} placeholder="GitLab" />
						<TextField label="GitLab URL" value={f.url} onChange={set("url")} placeholder="https://gitlab.com" mono />
						<TextField label="Groups" value={f.group} onChange={set("group")} placeholder="my-org, my-org/team" mono />
						<TextField label="Internal URL" value={f.internal} onChange={set("internal")} placeholder="http://gitlab:80" mono />
					</div>
				</Advanced>
				{editing && f.appId !== (one.data?.applicationId ?? "") && (
					<p className="rwsp-help">
						A new application ID needs a new authorization after saving.
					</p>
				)}
			</div>
			<DialogFoot
				onClose={onClose}
				onSave={() => void save()}
				saveLabel={editing ? "Save" : "Add and authorize"}
				disabled={!valid || create.isPending || update.isPending}
			/>
		</Dialog>
	);
}

const GITEA_EMPTY = {
	name: "Gitea",
	url: "https://gitea.com",
	internal: "",
	clientId: "",
	secret: "",
};

function GiteaDialog({
	open,
	provider: current,
	onClose,
}: {
	open: boolean;
	provider: Provider | null;
	onClose: () => void;
}) {
	const provider = useHeld(current, open);
	const origin = useUrl();
	const utils = api.useUtils();
	const act = useAct();
	const giteaId = provider?.gitea?.giteaId ?? "";
	const one = api.gitea.one.useQuery(
		{ giteaId },
		{ enabled: open && !!giteaId, retry: false },
	);
	const create = api.gitea.create.useMutation();
	const update = api.gitea.update.useMutation();
	const [f, setF] = useState(GITEA_EMPTY);
	const set = (k: keyof typeof GITEA_EMPTY) => (v: string) =>
		setF((x) => ({ ...x, [k]: v }));
	useEffect(() => {
		if (!open) return;
		const d = one.data;
		setF(
			d
				? {
						name: d.gitProvider.name,
						url: d.giteaUrl,
						internal: d.giteaInternalUrl ?? "",
						clientId: d.clientId ?? "",
						secret: "",
					}
				: GITEA_EMPTY,
		);
	}, [open, one.data]);

	const editing = !!provider;
	const redirectUri =
		one.data?.redirectUri || `${origin}/api/providers/gitea/callback`;
	const url = f.url.trim().replace(/\/+$/, "");
	const valid =
		!!f.name.trim() &&
		isUrl(url) &&
		(!f.internal.trim() || isUrl(f.internal.trim())) &&
		(editing || (!!f.clientId.trim() && !!f.secret.trim())) &&
		!!origin;
	const save = () =>
		act(
			async () => {
				const base = {
					name: f.name.trim(),
					giteaUrl: url,
					clientId: f.clientId.trim(),
				};
				if (provider) {
					await update.mutateAsync({
						...base,
						giteaId,
						gitProviderId: provider.gitProviderId,
						giteaInternalUrl: f.internal.trim() || null,
						clientSecret: f.secret.trim() || undefined,
					});
					await utils.gitProvider.getAll.invalidate();
					onClose();
					return;
				}
				const r = await create.mutateAsync({
					...base,
					giteaInternalUrl: f.internal.trim() || undefined,
					clientSecret: f.secret.trim(),
					redirectUri,
				});
				await utils.gitProvider.getAll.invalidate();
				onClose();
				if (r?.giteaId) location.assign(getGiteaOAuthUrl(r.giteaId));
			},
			editing
				? "Gitea provider saved"
				: "Gitea provider added: authorize it on Gitea",
		);

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<ProviderHero kind="gitea" />
			<DialogHead
				title={editing ? "Edit Gitea" : "Connect Gitea"}
				onClose={onClose}
			/>
			<div className="dialog-body rwsp-scroll">
				{!editing && (
					<SetupLink
						href={`${isUrl(url) ? url : GITEA_EMPTY.url}/user/settings/applications`}
						label="Create the OAuth2 application on Gitea"
					/>
				)}
				<div className="rwsp-grid">
					<TextField label="Client ID" value={f.clientId} onChange={set("clientId")} mono />
					<TextField
						label="Client secret"
						value={f.secret}
						onChange={set("secret")}
						type="password"
						mono
						placeholder={editing ? "Leave blank to keep the current secret" : ""}
					/>
				</div>
				<Advanced open={editing}>
					<div className="rwsp-grid">
						<TextField label="Gitea URL" value={f.url} onChange={set("url")} placeholder="https://gitea.example.com" mono wide />
						<CopyField label="Redirect URI" value={redirectUri} />
						<TextField label="Name" value={f.name} onChange={set("name")} placeholder="Gitea" />
						<TextField label="Internal URL" value={f.internal} onChange={set("internal")} placeholder="http://gitea:3000" mono />
					</div>
				</Advanced>
			</div>
			<DialogFoot
				onClose={onClose}
				onSave={() => void save()}
				saveLabel={editing ? "Save" : "Add and authorize"}
				disabled={!valid || create.isPending || update.isPending}
			/>
		</Dialog>
	);
}

const BITBUCKET_EMPTY = {
	name: "Bitbucket",
	username: "",
	email: "",
	token: "",
	appPassword: "",
	workspace: "",
};

function BitbucketDialog({
	open,
	provider: current,
	onClose,
}: {
	open: boolean;
	provider: Provider | null;
	onClose: () => void;
}) {
	const provider = useHeld(current, open);
	const utils = api.useUtils();
	const act = useAct();
	const bitbucketId = provider?.bitbucket?.bitbucketId ?? "";
	const one = api.bitbucket.one.useQuery(
		{ bitbucketId },
		{ enabled: open && !!bitbucketId, retry: false },
	);
	const member = api.user.get.useQuery();
	const create = api.bitbucket.create.useMutation();
	const update = api.bitbucket.update.useMutation();
	const [f, setF] = useState(BITBUCKET_EMPTY);
	const set = (k: keyof typeof BITBUCKET_EMPTY) => (v: string) =>
		setF((x) => ({ ...x, [k]: v }));
	useEffect(() => {
		if (!open) return;
		const d = one.data;
		setF(
			d
				? {
						name: d.gitProvider.name,
						username: d.bitbucketUsername ?? "",
						email: d.bitbucketEmail ?? "",
						token: "",
						appPassword: "",
						workspace: d.bitbucketWorkspaceName ?? "",
					}
				: BITBUCKET_EMPTY,
		);
	}, [open, one.data]);

	const editing = !!provider;
	const legacy = !!provider?.bitbucket?.isDeprecated;
	const email = f.email.trim();
	const valid =
		!!f.name.trim() &&
		!!f.username.trim() &&
		(!email || isEmail(email)) &&
		(editing ? !f.token.trim() || !!email : !!f.token.trim() && !!email);
	const save = () =>
		act(
			async () => {
				const base = {
					name: f.name.trim(),
					bitbucketUsername: f.username.trim(),
					bitbucketEmail: email || undefined,
					bitbucketWorkspaceName: f.workspace.trim(),
				};
				if (provider) {
					await update.mutateAsync({
						...base,
						bitbucketId,
						gitProviderId: provider.gitProviderId,
						apiToken: f.token.trim() || undefined,
						appPassword: f.appPassword.trim() || undefined,
					});
				} else {
					await create.mutateAsync({
						...base,
						apiToken: f.token.trim(),
						authId: member.data?.id ?? "",
					});
				}
				await utils.gitProvider.getAll.invalidate();
				onClose();
			},
			editing ? "Bitbucket provider saved" : "Bitbucket provider added",
		);

	return (
		<Dialog open={open} onClose={onClose} size="wide">
			<ProviderHero kind="bitbucket" />
			<DialogHead
				title={editing ? "Edit Bitbucket" : "Connect Bitbucket"}
				onClose={onClose}
			/>
			<div className="dialog-body rwsp-scroll">
				{!editing && (
					<SetupLink
						href="https://id.atlassian.com/manage-profile/security/api-tokens"
						label="Create an API token for Bitbucket"
						scopes={["read:repository:bitbucket", "read:pullrequest:bitbucket", "read:webhook:bitbucket", "write:webhook:bitbucket", "read:workspace:bitbucket"]}
					/>
				)}
				<div className="rwsp-grid">
					<TextField label="Bitbucket username" value={f.username} onChange={set("username")} mono />
					<TextField label="Atlassian account email" value={f.email} onChange={set("email")} type="email" />
					<TextField
						label="API token"
						value={f.token}
						onChange={set("token")}
						type="password"
						mono
						wide
						placeholder={editing ? "Leave blank to keep the current token" : ""}
					/>
					{legacy && (
						<TextField
							label="App password (deprecated)"
							value={f.appPassword}
							onChange={set("appPassword")}
							type="password"
							mono
							placeholder="Leave blank to keep the current one"
							help="Bitbucket is retiring app passwords: add an API token above to switch."
						/>
					)}
				</div>
				<Advanced open={editing}>
					<div className="rwsp-grid">
						<TextField label="Name" value={f.name} onChange={set("name")} placeholder="Bitbucket" />
						<TextField label="Workspace" value={f.workspace} onChange={set("workspace")} placeholder="my-team" mono />
					</div>
				</Advanced>
			</div>
			<DialogFoot
				onClose={onClose}
				onSave={() => void save()}
				saveLabel={editing ? "Save" : "Add Bitbucket"}
				disabled={!valid || create.isPending || update.isPending}
			/>
		</Dialog>
	);
}

function SetupLink({ href, label, scopes }: { href: string; label: string; scopes?: string[] }) {
	return (
		<div className="rwsp-setup">
			<a className="btn sm" href={href} target="_blank" rel="noreferrer">
				{label}
				<ExternalLink className="lucide" />
			</a>
			{scopes && (
				<span className="rwsp-scopes" aria-label="Required scopes">
					{scopes.map((x) => (
						<code key={x}>{x}</code>
					))}
				</span>
			)}
		</div>
	);
}


const HERO_SEED: Record<Kind, number> = { github: 11, gitlab: 23, bitbucket: 37, gitea: 53 };

function ProviderHero({ kind }: { kind: Kind }) {
	const { Icon } = KINDS[kind];
	return (
		<PixelHero seed={HERO_SEED[kind]}>
			<span className="tile">
				<Logo size={28} />
			</span>
			<span className="wire" />
			<span className="tile">
				<Icon />
			</span>
		</PixelHero>
	);
}
