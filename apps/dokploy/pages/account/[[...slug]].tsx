import type { GetServerSidePropsContext } from "next";
import { useRouter } from "next/router";
import type { ComponentType } from "react";
import { ConnectedAppPage, ConnectedAppsPage } from "@/components/rw/pages/account/connected-apps";
import { AccountProfilePage } from "@/components/rw/pages/account/profile";
import { AccountLayout, type AccountSection } from "@/components/rw/pages/account/layout";
import { AccountNotificationsPage } from "@/components/rw/pages/account/notifications";
import { AccountSecurityPage } from "@/components/rw/pages/account/security";
import { AccountSshPage } from "@/components/rw/pages/account/ssh";
import { AccountTokensPage } from "@/components/rw/pages/account/tokens";
import { WorkspaceShell } from "@/components/rw/shell";
import { rwServerSideProps } from "@/components/rw/ssr";

const ROUTES: Record<AccountSection, [ComponentType, string]> = {
	"": [AccountProfilePage, "Account"],
	notifications: [AccountNotificationsPage, "Notifications"],
	tokens: [AccountTokensPage, "Tokens"],
	"connected-apps": [ConnectedAppsPage, "Connected apps"],
	"ssh-keys": [AccountSshPage, "SSH"],
	security: [AccountSecurityPage, "Security"],
};

export default function Account() {
	const { query } = useRouter();
	const parts = Array.isArray(query.slug) ? query.slug : [];
	const slug = (parts[0] ?? "") as AccountSection;
	const app = slug === "connected-apps" ? parts[1] : undefined;
	const [Page, title] = ROUTES[slug] ?? ROUTES[""];
	return (
		<WorkspaceShell active="account" title={title}>
			<AccountLayout section={slug in ROUTES ? slug : ""} wide={!!app}>
				{app ? <ConnectedAppPage key={app} slug={app} /> : <Page key={slug} />}
			</AccountLayout>
		</WorkspaceShell>
	);
}

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const slug = ctx.params?.slug;
	const parts = Array.isArray(slug) ? slug : [];
	const key = parts[0] ?? "";
	// connected-apps/<app> is the only nested page.
	if (!(key in ROUTES) || parts.length > (key === "connected-apps" ? 2 : 1)) return { notFound: true };
	return rwServerSideProps(ctx);
}
