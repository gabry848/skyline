import { listAuditLogs } from "@skyline/server/services/audit-log";
import { z } from "zod";
import { adminProcedure, createTRPCRouter } from "@/server/api/trpc";

export const auditLogRouter = createTRPCRouter({
	all: adminProcedure
		.input(
			z.object({
				limit: z.number().int().min(1).max(200).default(50),
				offset: z.number().int().min(0).default(0),
				from: z.date().optional(),
				to: z.date().optional(),
				userId: z.string().optional(),
				action: z.string().optional(),
				resourceType: z.string().optional(),
			}),
		)
		.query(({ ctx, input }) =>
			listAuditLogs({
				...input,
				action: input.action as Parameters<typeof listAuditLogs>[0]["action"],
				resourceType: input.resourceType as Parameters<
					typeof listAuditLogs
				>[0]["resourceType"],
				organizationId: ctx.session.activeOrganizationId,
			}),
		),
});
