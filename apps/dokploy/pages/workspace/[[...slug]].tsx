import type { GetServerSidePropsContext } from "next";
import { useRouter } from "next/router";
import type { ComponentType } from "react";
import { AuditLogsPage } from "@/components/rw/pages/workspace/audit-logs";
import { BackupsPage } from "@/components/rw/pages/workspace/backups";
import { DeveloperPage } from "@/components/rw/pages/workspace/developer";
import { DockerPage } from "@/components/rw/pages/workspace/docker";
import { DomainsPage } from "@/components/rw/pages/workspace/domains";
import { GeneralPage } from "@/components/rw/pages/workspace/general";
import { PeoplePage } from "@/components/rw/pages/workspace/people";
import { ServerPage } from "@/components/rw/pages/workspace/server";
import { WorkspaceSshKeysPage } from "@/components/rw/pages/workspace/ssh-keys";
import { TemplatesPage } from "@/components/rw/pages/workspace/templates";
import { WorkspaceTokensPage } from "@/components/rw/pages/workspace/tokens";
import { SandboxesSection } from "@/components/rw/project/sections/sandboxes";
import { WorkspaceShell } from "@/components/rw/shell";
import { rwServerSideProps } from "@/components/rw/ssr";

type Active = "templates" | "sandboxes" | "people" | "settings";
const ROUTES: Record<string, [Active, ComponentType, string]> = {
	"": ["settings", GeneralPage, "Workspace · General"],
	server: ["settings", ServerPage, "Workspace · Server"],
	docker: ["settings", DockerPage, "Workspace · Docker"],
	backups: ["settings", BackupsPage, "Workspace · Backups"],
	templates: ["templates", TemplatesPage, "Templates"],
	sandboxes: ["sandboxes", SandboxesSection, "Sandboxes"],
	people: ["people", PeoplePage, "People"],
	domains: ["settings", DomainsPage, "Workspace · Domains"],
	tokens: ["settings", WorkspaceTokensPage, "Workspace · Tokens"],
	"audit-logs": ["settings", AuditLogsPage, "Workspace · Audit Logs"],
	developer: ["settings", DeveloperPage, "Workspace · Developer"],
	"ssh-keys": ["settings", WorkspaceSshKeysPage, "Workspace · SSH Keys"],
};

export default function Workspace() {
	const { query } = useRouter();
	const slug = Array.isArray(query.slug) ? query.slug.join("/") : "";
	const [active, Page, title] = ROUTES[slug] ?? ROUTES[""]!;
	return (
		<WorkspaceShell active={active} sub={active === "settings" ? slug : undefined} title={title}>
			<Page key={slug} />
		</WorkspaceShell>
	);
}

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const slug = ctx.params?.slug;
	const key = Array.isArray(slug) ? slug.join("/") : "";
	if (!(key in ROUTES)) return { notFound: true };
	return rwServerSideProps(ctx);
}
