import type { GetServerSidePropsContext } from "next";
import { useRouter } from "next/router";
import { useEffect, useState } from "react";
import { ProjectCanvas } from "@/components/rw/project/canvas";
import { parseRoute, ProjectProvider } from "@/components/rw/project/context";
import { ActivityDrawer } from "@/components/rw/project/drawers";
import { PaneHost } from "@/components/rw/project/panes";
import { LogsSection } from "@/components/rw/project/sections/logs";
import { ObservabilitySection } from "@/components/rw/project/sections/observability";
import { SettingsSection } from "@/components/rw/project/sections/settings";
import { ServicePowerProvider } from "@/components/rw/project/service-power";
import { StagedProvider } from "@/components/rw/project/staged";
import { ProjectShell } from "@/components/rw/shell";
import { rwServerSideProps } from "@/components/rw/ssr";
import { api } from "@/utils/api";

const ACTIVITY_KEY = "rw-activity-open";

export default function ProjectPage() {
	const router = useRouter();
	const projectId = String(router.query.projectId ?? "");
	const slug = router.query.slug as string[] | undefined;
	const route = parseRoute(slug, router.query);
	const { data: project } = api.project.one.useQuery({ projectId }, { enabled: !!projectId });
	const { data: envs } = api.environment.byProjectId.useQuery({ projectId }, { enabled: !!projectId });
	const qEnv = typeof router.query.environmentId === "string" ? router.query.environmentId : undefined;
	const environmentId = qEnv ?? envs?.find((e) => e.isDefault)?.environmentId ?? envs?.[0]?.environmentId;

	const [activity, setActivity] = useState(false);
	useEffect(() => {
		try {
			setActivity(localStorage.getItem(ACTIVITY_KEY) === "1");
		} catch {
			/* per-browser preference only */
		}
	}, []);
	const toggleActivity = () =>
		setActivity((v) => {
			try {
				localStorage.setItem(ACTIVITY_KEY, v ? "0" : "1");
			} catch {
				/* per-browser preference only */
			}
			return !v;
		});

	return (
		<ProjectProvider projectId={projectId} projectName={project?.name ?? ""} environmentId={environmentId} route={route}>
			<StagedProvider>
			<ServicePowerProvider>
				<ProjectShell
					projectId={projectId}
					projectName={project?.name ?? ""}
					environmentId={environmentId}
					section={route.section}
					activityOpen={activity}
					onToggleActivity={toggleActivity}
				>
					{route.section === "architecture" && (
						<>
							<ProjectCanvas />
							<div id="panel-host">
								<PaneHost />
							</div>
						</>
					)}
					{route.section === "observability" && <ObservabilitySection />}
					{route.section === "logs" && <LogsSection />}
					{route.section === "settings" && <SettingsSection />}
					<ActivityDrawer open={activity} />
				</ProjectShell>
			</ServicePowerProvider>
			</StagedProvider>
		</ProjectProvider>
	);
}

export async function getServerSideProps(ctx: GetServerSidePropsContext) {
	const slug = ctx.params?.slug;
	if (Array.isArray(slug) && slug[0] === "sandboxes") return { redirect: { destination: "/workspace/sandboxes", permanent: false } };
	return rwServerSideProps(ctx);
}
