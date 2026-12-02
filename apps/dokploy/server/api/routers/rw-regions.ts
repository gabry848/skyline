import { db } from "@skyline/server/db";
import { server } from "@skyline/server/db/schema";
import { getEntitySettings, setEntitySetting } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { adminProcedure, protectedProcedure } from "@/server/api/trpc";

export const LOCAL_SERVER_ID = "local";

export interface Region {
	name: string;
	/** ISO 3166-1 alpha-2 country code, shown as a flag. */
	country?: string;
}

/* A region is a location label on a VM: this one ("local") or a remote server. Services run in the
   region of the server they are deployed to. */
export const rwRegionProcedures = {
	regions: protectedProcedure.query(async ({ ctx }) => {
		const remotes = await db
			.select({ serverId: server.serverId, name: server.name, ipAddress: server.ipAddress, serverType: server.serverType, serverStatus: server.serverStatus })
			.from(server)
			.where(eq(server.organizationId, ctx.session.activeOrganizationId));
		const ids = [LOCAL_SERVER_ID, ...remotes.map((r) => r.serverId)];
		const regions = await getEntitySettings<Region>("server", ids, "region");
		return [
			{ serverId: LOCAL_SERVER_ID, name: "This VM", ipAddress: null as string | null, serverType: "deploy" as "deploy" | "build", serverStatus: "active" as "active" | "inactive", region: regions[LOCAL_SERVER_ID] ?? null },
			...remotes.map((r) => ({ ...r, region: regions[r.serverId] ?? null })),
		];
	}),

	setRegion: adminProcedure
		.input(
			z.object({
				serverId: z.string().min(1),
				region: z
					.object({ name: z.string().trim().min(1).max(80), country: z.string().regex(/^[A-Z]{2}$/).optional() })
					.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (input.serverId !== LOCAL_SERVER_ID) {
				const [row] = await db.select({ organizationId: server.organizationId }).from(server).where(eq(server.serverId, input.serverId));
				if (!row || row.organizationId !== ctx.session.activeOrganizationId) {
					throw new TRPCError({ code: "NOT_FOUND", message: "Server not found" });
				}
			}
			await setEntitySetting("server", input.serverId, "region", input.region);
			return true;
		}),
};
