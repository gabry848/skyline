import {
	backupOverview,
	backupStorageStatus,
	backupStorageUsage,
	getBackupStorage,
	panelBackup,
	setupBackupStorage,
	setupPanelBackup,
} from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { adminProcedure } from "@/server/api/trpc";

export const rwBackupProcedures = {
	backupStorage: adminProcedure.query(() => backupStorageStatus()),

	backupStorageUsage: adminProcedure.query(async () => {
		try {
			return await backupStorageUsage();
		} catch {
			return null;
		}
	}),

	backupOverview: adminProcedure.query(({ ctx }) => backupOverview(ctx.session.activeOrganizationId)),

	panelBackup: adminProcedure.query(({ ctx }) => panelBackup(ctx.session.activeOrganizationId)),

	setupPanelBackup: adminProcedure.mutation(async ({ ctx }) => {
		try {
			return await setupPanelBackup(ctx.session.activeOrganizationId, ctx.user.id);
		} catch (e) {
			throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
		}
	}),

	setupBackupStorage: adminProcedure
		.input(
			z.object({
				serverId: z.string().min(1),
				publicHost: z
					.string()
					.trim()
					.regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, "Enter a host name such as backups.example.com")
					.nullish(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (await getBackupStorage()) {
				throw new TRPCError({ code: "CONFLICT", message: "Skyline backup storage is already set up" });
			}
			try {
				return await setupBackupStorage({ organizationId: ctx.session.activeOrganizationId, ...input });
			} catch (e) {
				throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
			}
		}),
};
