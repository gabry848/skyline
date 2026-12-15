import {
	filterEnvironmentServices,
	findEnvironmentById,
} from "@skyline/server";
import { db } from "@skyline/server/db";
import {
	applications,
	compose,
	deployments,
	domains,
	mounts,
} from "@skyline/server/db/schema";
import { findMemberByUserId } from "@skyline/server/services/permission";
import { getServiceIcons, getStoppedServices } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { desc, inArray, or } from "drizzle-orm";
import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "@/server/api/trpc";
import { rwWorkspaceProcedures } from "./rw-workspace";
import { rwLogProcedures } from "./rw-logs";
import { rwDataProcedures } from "./rw-data";
import { rwMetricsProcedures } from "./rw-metrics";
import { rwObservabilityProcedures } from "./rw-observability";
import { rwBackupProcedures } from "./rw-backups";
import { rwRegionProcedures } from "./rw-regions";
import { rwStagedProcedures } from "./rw-staged";
import { rwContainerStatsProcedures } from "./rw-container-stats";
import { rwFeatureProcedures } from "./rw-features";
import { rwPrEnvironmentProcedures } from "./rw-pr-environments";
import { rwSettingsPortProcedures } from "./rw-settings-ports";
import { rwDuplicateProcedures } from "./rw-duplicate";
import { rwDeployProcedures } from "./rw-deploy";
import { rwServiceExtraProcedures } from "./rw-service-extras";
import { rwCertificateProcedures } from "./rw-certificates";
import { rwDockerProcedures } from "./rw-docker";

export const RW_SERVICE_TYPES = [
	"application",
	"compose",
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
] as const;
export type RwServiceType = (typeof RW_SERVICE_TYPES)[number];

const ENV_KEYS: Record<RwServiceType, string> = {
	application: "applications",
	compose: "compose",
	postgres: "postgres",
	mysql: "mysql",
	mariadb: "mariadb",
	mongo: "mongo",
	redis: "redis",
	libsql: "libsql",
};

const idOf = (type: RwServiceType, row: Record<string, unknown>) =>
	String(row[type === "application" ? "applicationId" : `${type}Id`]);

// The canvas needs every service of an environment with its primary domain, volumes and
// latest deployment in one round trip; the stock routers would need one query per service.
export const rwRouter = createTRPCRouter({
	...rwWorkspaceProcedures,
	...rwLogProcedures,
	...rwDataProcedures,
	...rwObservabilityProcedures,
	...rwMetricsProcedures,
	...rwStagedProcedures,
	...rwRegionProcedures,
	...rwBackupProcedures,
	...rwContainerStatsProcedures,
	...rwFeatureProcedures,
	...rwPrEnvironmentProcedures,
	...rwDuplicateProcedures,
	...rwDeployProcedures,
	...rwServiceExtraProcedures,
	...rwSettingsPortProcedures,
	...rwCertificateProcedures,
	...rwDockerProcedures,
	canvas: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1) }))
		.query(async ({ input, ctx }) => {
			let environment = await findEnvironmentById(input.environmentId);
			if (
				environment.project.organizationId !== ctx.session.activeOrganizationId
			) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "You are not allowed to access this environment",
				});
			}
			if (ctx.user.role !== "owner" && ctx.user.role !== "admin") {
				const { accessedEnvironments, accessedServices } =
					await findMemberByUserId(
						ctx.user.id,
						ctx.session.activeOrganizationId,
					);
				if (!accessedEnvironments.includes(environment.environmentId)) {
					throw new TRPCError({
						code: "FORBIDDEN",
						message: "You are not allowed to access this environment",
					});
				}
				environment = filterEnvironmentServices(
					environment,
					accessedServices,
				) as typeof environment;
			}

			const env = environment as unknown as Record<
				string,
				Record<string, unknown>[] | undefined
			>;
			const services = RW_SERVICE_TYPES.flatMap((type) =>
				(env[ENV_KEYS[type]] ?? []).map((row) => ({
					type,
					id: idOf(type, row),
					name: String(row.name),
					description: (row.description as string | null) ?? null,
					status: (row.applicationStatus ?? row.composeStatus ?? "idle") as
						| "idle"
						| "running"
						| "done"
						| "error"
						| "stopped",
					createdAt: String(row.createdAt ?? ""),
					icon: (row.icon as string | null) ?? null,
					appName: (row.appName as string | null | undefined) ?? null,
				})),
			);

			const appIds = services
				.filter((s) => s.type === "application")
				.map((s) => s.id);
			const composeIds = services
				.filter((s) => s.type === "compose")
				.map((s) => s.id);

			const customIconsP = getServiceIcons(services);
			const stoppedP = getStoppedServices(services.filter((s) => s.status === "stopped"));
			const [appRows, composeRows, domainRows, mountRows, deploymentRows] =
				await Promise.all([
					appIds.length
						? db.query.applications.findMany({
								where: inArray(applications.applicationId, appIds),
								columns: {
									applicationId: true,
									appName: true,
									sourceType: true,
									repository: true,
									owner: true,
									branch: true,
									dockerImage: true,
									customGitUrl: true,
									buildType: true,
									replicas: true,
								},
							})
						: [],
					composeIds.length
						? db.query.compose.findMany({
								where: inArray(compose.composeId, composeIds),
								columns: {
									composeId: true,
									appName: true,
									sourceType: true,
									repository: true,
									owner: true,
									branch: true,
									composeType: true,
								},
							})
						: [],
					appIds.length || composeIds.length
						? db.query.domains.findMany({
								where: or(
									appIds.length
										? inArray(domains.applicationId, appIds)
										: undefined,
									composeIds.length
										? inArray(domains.composeId, composeIds)
										: undefined,
								),
								columns: {
									domainId: true,
									host: true,
									https: true,
									port: true,
									path: true,
									serviceName: true,
									applicationId: true,
									composeId: true,
								},
							})
						: [],
					services.length
						? db.query.mounts.findMany({
								where: or(
									...RW_SERVICE_TYPES.map((type) => {
										const ids = services
											.filter((s) => s.type === type)
											.map((s) => s.id);
										const col = (mounts as unknown as Record<string, never>)[
											type === "application" ? "applicationId" : `${type}Id`
										];
										return ids.length && col ? inArray(col, ids) : undefined;
									}),
								),
							})
						: [],
					appIds.length || composeIds.length
						? db.query.deployments.findMany({
								where: or(
									appIds.length
										? inArray(deployments.applicationId, appIds)
										: undefined,
									composeIds.length
										? inArray(deployments.composeId, composeIds)
										: undefined,
								),
								columns: {
									deploymentId: true,
									applicationId: true,
									composeId: true,
									title: true,
									status: true,
									createdAt: true,
								},
								orderBy: desc(deployments.createdAt),
								limit: 400,
							})
						: [],
				]);

			const customIcons = await customIconsP;
			const stopped = await stoppedP;
			const apps = new Map(appRows.map((a) => [a.applicationId, a]));
			const composes = new Map(composeRows.map((c) => [c.composeId, c]));

			return {
				environment: {
					environmentId: environment.environmentId,
					name: environment.name,
					projectId: environment.projectId,
				},
				services: services.map((s) => {
					const app = s.type === "application" ? apps.get(s.id) : undefined;
					const comp = s.type === "compose" ? composes.get(s.id) : undefined;
					const own = (row: {
						applicationId?: string | null;
						composeId?: string | null;
					}) =>
						(s.type === "application" && row.applicationId === s.id) ||
						(s.type === "compose" && row.composeId === s.id);
					const mountKey =
						s.type === "application" ? "applicationId" : `${s.type}Id`;
					const customIcon = customIcons[`${s.type}:${s.id}`];
					return {
						...s,
						// Compose services created from a template carry the template's logo in `icon`.
						icon: customIcon ?? s.icon,
						customIcon: !!customIcon,
						stoppedAt: stopped[`${s.type}:${s.id}`]?.at ?? null,
						/** Something changed while it was stopped, so starting it deploys. */
						deployOnStart: !!stopped[`${s.type}:${s.id}`]?.pending,
						appName: app?.appName ?? comp?.appName ?? s.appName,
						source: app
							? {
									kind: app.sourceType,
									repository: app.repository,
									owner: app.owner,
									branch: app.branch,
									image: app.dockerImage,
									gitUrl: app.customGitUrl,
									buildType: app.buildType,
								}
							: comp
								? {
										kind: comp.sourceType,
										repository: comp.repository,
										owner: comp.owner,
										branch: comp.branch,
										composeType: comp.composeType,
									}
								: { kind: "database" as const },
						replicas: app?.replicas ?? 1,
						domains: domainRows.filter(own),
						volumes: mountRows
							.filter(
								(m) =>
									(m as unknown as Record<string, unknown>)[mountKey] === s.id,
							)
							.filter((m) => m.type === "volume")
							.map((m) => ({
								mountId: m.mountId,
								volumeName: m.volumeName,
								mountPath: m.mountPath,
							})),
						lastDeployment: deploymentRows.find(own) ?? null,
					};
				}),
			};
		}),
});
