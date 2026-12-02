import { findEnvironmentById } from "@skyline/server";
import { checkProjectAccess, checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import { duplicateService } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

export const rwDuplicateProcedures = {
	/** Creates the copy undeployed; the client stages its first deploy like any new service. */
	duplicateService: protectedProcedure
		.input(z.object({ environmentId: z.string().min(1), serviceKey: z.string().regex(/^[a-z]+:.+$/) }))
		.mutation(async ({ ctx, input }) => {
			const env = await findEnvironmentById(input.environmentId);
			if (env.project.organizationId !== ctx.session.activeOrganizationId) {
				throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this environment" });
			}
			await checkProjectAccess(ctx, "create");
			await checkServicePermissionAndAccess(ctx, input.serviceKey.slice(input.serviceKey.indexOf(":") + 1), { service: ["read"] });
			try {
				const copy = await duplicateService({ environmentId: input.environmentId, serviceKey: input.serviceKey, userId: ctx.user.id });
				await audit(ctx, {
					action: "create",
					resourceType: "service",
					resourceId: copy.id,
					resourceName: copy.name,
					metadata: { duplicatedFrom: input.serviceKey },
				});
				return copy;
			} catch (e) {
				throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
			}
		}),
};
