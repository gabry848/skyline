import { db } from "@skyline/server/db";
import { apikey, organization } from "@skyline/server/db/schema";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { protectedProcedure } from "@/server/api/trpc";

const metaOrg = (metadata: string | null) => {
	try {
		const m = JSON.parse(metadata ?? "{}") as { organizationId?: string };
		return m.organizationId ?? null;
	} catch {
		return null;
	}
};

// The workspace Tokens page needs data no stock router exposes in one call: API keys with their organization.
export const rwWorkspaceProcedures = {
	apiTokens: protectedProcedure
		.input(z.object({ scope: z.enum(["workspace", "mine"]) }))
		.query(async ({ ctx, input }) => {
			const isAdmin = ctx.user.role === "owner" || ctx.user.role === "admin";
			const rows = await db.query.apikey.findMany({
				where: input.scope === "mine" || !isAdmin ? eq(apikey.referenceId, ctx.user.id) : undefined,
				columns: {
					id: true,
					name: true,
					start: true,
					prefix: true,
					enabled: true,
					expiresAt: true,
					createdAt: true,
					lastRequest: true,
					metadata: true,
					referenceId: true,
				},
				with: { user: { columns: { id: true, email: true, firstName: true, lastName: true } } },
				orderBy: desc(apikey.createdAt),
			});
			const withOrg = rows.map(({ metadata, ...r }) => ({ ...r, organizationId: metaOrg(metadata) }));
			const scoped =
				input.scope === "workspace"
					? withOrg.filter((r) => r.organizationId === ctx.session.activeOrganizationId)
					: withOrg;
			const orgIds = [...new Set(scoped.map((r) => r.organizationId).filter((x): x is string => !!x))];
			const orgs = orgIds.length
				? await db.query.organization.findMany({
						where: inArray(organization.id, orgIds),
						columns: { id: true, name: true },
					})
				: [];
			return scoped.map((r) => ({
				...r,
				organizationName: orgs.find((o) => o.id === r.organizationId)?.name ?? null,
				isMine: r.referenceId === ctx.user.id,
			}));
		}),
};
