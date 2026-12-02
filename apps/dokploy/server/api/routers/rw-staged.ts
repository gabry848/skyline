import { findProjectById } from "@skyline/server";
import { listStagedChanges, removeStagedChanges, saveStagedChange } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { patchEnv } from "@/lib/env-patch";
import { protectedProcedure } from "@/server/api/trpc";

const assertProject = async (projectId: string, organizationId: string) => {
	const project = await findProjectById(projectId);
	if (project.organizationId !== organizationId) {
		throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this project" });
	}
};

const op = z.object({ path: z.string().regex(/^[A-Za-z0-9]+\.[A-Za-z0-9]+$/), input: z.unknown() });

/* Staged changes live in the database so they survive reloads; replaying them uses the same
   procedures and permission checks as applying them directly. */
export const rwStagedProcedures = {
	/** Read-modify-write of one variable, so staged variable edits replay correctly in any order. */
	envPatch: protectedProcedure
		.input(
			z.object({
				type: z.enum(["application", "compose", "postgres", "mysql", "mariadb", "mongo", "redis", "libsql"]),
				id: z.string().min(1),
				op: z.object({ key: z.string().min(1).max(500), value: z.string().max(100_000).optional(), del: z.boolean().optional() }),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			// Lazy and untyped: root imports this router, and typing the caller would make AppRouter circular.
			const root = (await import("../root")) as unknown as { appRouter: { createCaller: (c: unknown) => unknown } };
			const caller = root.appRouter.createCaller(ctx);
			const idKey = input.type === "application" ? "applicationId" : `${input.type}Id`;
			const router = (caller as unknown as Record<string, Record<string, (i: unknown) => Promise<Record<string, unknown>>>>)[input.type]!;
			const current = await router.one!({ [idKey]: input.id });
			const env = patchEnv(String(current.env ?? ""), input.op);
			if (input.type === "application") {
				return router.saveEnvironment!({
					applicationId: input.id,
					env,
					buildArgs: current.buildArgs ?? "",
					buildSecrets: current.buildSecrets ?? "",
					createEnvFile: current.createEnvFile ?? true,
				});
			}
			return router.saveEnvironment!({ [idKey]: input.id, env });
		}),

	stagedList: protectedProcedure
		.input(z.object({ projectId: z.string().min(1), environmentId: z.string().optional() }))
		.query(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			return listStagedChanges(input.projectId, input.environmentId);
		}),

	stagedSave: protectedProcedure
		.input(
			z.object({
				projectId: z.string().min(1),
				environmentId: z.string().optional(),
				id: z.string().min(1).max(500),
				serviceKey: z.string().max(200),
				label: z.string().max(300),
				detail: z.object({
					serviceName: z.string().max(300),
					from: z.string().max(5000).optional(),
					to: z.string().max(5000).optional(),
					value: z.unknown().optional(),
				}),
				op: z.object({ apply: z.array(op).max(50), redeploy: z.array(op).max(10), undo: z.array(op).max(10).optional() }),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			return saveStagedChange({
				id: `${input.projectId}:${input.id}`,
				organizationId: ctx.session.activeOrganizationId,
				userId: ctx.user.id,
				projectId: input.projectId,
				environmentId: input.environmentId ?? null,
				serviceKey: input.serviceKey,
				label: input.label,
				detail: input.detail,
				op: input.op as never,
			});
		}),

	stagedRemove: protectedProcedure
		.input(z.object({ projectId: z.string().min(1), ids: z.array(z.string().max(500)).max(500) }))
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			await removeStagedChanges(
				input.projectId,
				input.ids.map((id) => `${input.projectId}:${id}`),
			);
		}),
};
