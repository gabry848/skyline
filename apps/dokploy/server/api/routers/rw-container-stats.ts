import { getAdvancedStats, IS_CLOUD } from "@skyline/server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { withPermission } from "@/server/api/trpc";
import { assertMonitoringAccess } from "@/server/api/utils/monitoring-access";

/* application.readAppMonitoring returns null unless a swarm service named appName is running, so
   compose containers never get their recorded history. This reads the same stats files with the
   same access check, for the service Metrics tab. */
export const rwContainerStatsProcedures = {
	containerStats: withPermission("monitoring", "read")
		.input(
			z.object({
				appName: z
					.string()
					.min(1)
					.regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, "Invalid app name."),
				serviceId: z.string().min(1),
			}),
		)
		.query(async ({ input, ctx }) => {
			if (IS_CLOUD) {
				throw new TRPCError({
					code: "UNAUTHORIZED",
					message: "Functionality not available in cloud version",
				});
			}
			await assertMonitoringAccess(ctx, input.appName, input.serviceId);
			return await getAdvancedStats(input.appName);
		}),
};
