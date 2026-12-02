import { findApplicationById, findComposeById, findEnvironmentById, prepareEnvironmentVariables } from "@skyline/server";
import { checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import {
	getServiceCommands,
	getVolumeAlert,
	isServiceIcon,
	listReferenceableVariables,
	SERVICE_ICON_MAX,
	setServiceCommands,
	setServiceIcon,
	setVolumeAlert,
	withResolvedReferences,
} from "@skyline/server/skyline";
import { withSystemVariables } from "@skyline/server/skyline/system-variables";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, withPermission } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import { loadMount } from "./rw-data";

const command = z.string().max(4000).nullable().optional();

export const rwServiceExtraProcedures = {
	serviceCommands: protectedProcedure.input(z.object({ applicationId: z.string().min(1) })).query(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.applicationId, { service: ["read"] });
		return getServiceCommands(input.applicationId);
	}),

	setServiceCommands: protectedProcedure
		.input(z.object({ applicationId: z.string().min(1), buildCommand: command, preDeployCommand: command }))
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.applicationId, { service: ["create"] });
			const { applicationId, ...patch } = input;
			const next = await setServiceCommands(applicationId, patch);
			await audit(ctx, { action: "update", resourceType: "application", resourceId: applicationId, metadata: { commands: Object.keys(patch) } });
			return next;
		}),

	setServiceIcon: protectedProcedure
		.input(
			z.object({
				type: z.enum(["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"]),
				id: z.string().min(1),
				icon: z
					.string()
					.max(SERVICE_ICON_MAX, "The icon must be smaller than 256 KB")
					.refine(isServiceIcon, "The icon must be a PNG, JPEG, WebP, GIF or SVG image")
					.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { service: ["create"] });
			await setServiceIcon(input.type, input.id, input.icon);
			await audit(ctx, { action: "update", resourceType: "service", resourceId: input.id, metadata: { icon: input.icon ? "custom" : "default" } });
		}),

	/** Names of the variables each service of the environment offers to `${{service.VAR}}`. */
	referenceVariables: withPermission("envVars", "read")
		.input(z.object({ environmentId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const environment = await findEnvironmentById(input.environmentId);
			if (environment.project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this environment" });
			}
			return listReferenceableVariables(environment);
		}),

	/** The variables the service's containers get: references resolved, Skyline variables added. For `skyline run`. */
	resolvedVariables: protectedProcedure
		.input(z.object({ type: z.enum(["application", "compose"]), id: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { envVars: ["read"] });
			const entity = input.type === "application" ? await findApplicationById(input.id) : await findComposeById(input.id);
			if (entity.environment.project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this service" });
			}
			const resolved = await withResolvedReferences(entity);
			const pairs = withSystemVariables(
				prepareEnvironmentVariables(resolved.env, resolved.environment.project.env, resolved.environment.env),
				resolved,
			);
			return Object.fromEntries(pairs.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
		}),

	volumeAlert: protectedProcedure.input(z.object({ mountId: z.string().min(1) })).query(async ({ ctx, input }) => {
		const { mount } = await loadMount(input.mountId);
		await checkServicePermissionAndAccess(ctx, mount.serviceId, { volume: ["read"] });
		return getVolumeAlert(input.mountId);
	}),

	setVolumeAlert: protectedProcedure
		.input(
			z.object({
				mountId: z.string().min(1),
				alert: z
					.object({
						enabled: z.boolean(),
						maxGb: z.number().positive().max(100_000).nullable().optional(),
						diskPercent: z.number().int().min(1).max(99).nullable().optional(),
					})
					.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { mount } = await loadMount(input.mountId);
			await checkServicePermissionAndAccess(ctx, mount.serviceId, { volume: ["create"] });
			await setVolumeAlert(input.mountId, input.alert);
			await audit(ctx, { action: "update", resourceType: "mount", resourceId: input.mountId, resourceName: mount.volumeName, metadata: { alert: input.alert } });
			return getVolumeAlert(input.mountId);
		}),
};
