import { appsWildcardDomain } from "@skyline/server/skyline/names";
import { findProjectById } from "@skyline/server";
import { db } from "@skyline/server/db";
import { environments, previewDeployments } from "@skyline/server/db/schema";
import { checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import {
	applyPreviewFlags,
	createDevelopmentEnvironment,
	createSnapshot,
	deleteSnapshot,
	deployDevelopmentDatabase,
	findDatabaseProject,
	findProductionEnvironment,
	findSnapshot,
	getResetStatus,
	getServicePrEnabled,
	listSnapshots,
	loadEnvironmentServices,
	PR_DATABASE_TYPES,
	productionKeyOf,
	resetDevelopmentDatabases,
	resolvePrSettings,
	savePrSettings,
	setDevelopmentBranch,
	setServicePrEnabled,
	syncDevelopmentEnvironment,
} from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { adminProcedure, protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const assertProject = async (projectId: string, organizationId: string) => {
	const project = await findProjectById(projectId);
	if (project.organizationId !== organizationId) {
		throw new TRPCError({ code: "FORBIDDEN", message: "You are not allowed to access this project" });
	}
	return project;
};

const fail = (e: unknown): never => {
	if (e instanceof TRPCError) throw e;
	throw new TRPCError({ code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
};

const project = z.object({ projectId: z.string().min(1) });
const branchName = z
	.string()
	.trim()
	.min(1)
	.max(250)
	.regex(/^[\w./-]+$/, "Invalid branch name");

/* PR Environments: pull requests deploy into a persistent development environment (a copy of
   production with its own databases), never into production. */
export const rwPrEnvironmentProcedures = {
	prEnvironments: protectedProcedure.input(project).query(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		const s = await resolvePrSettings(input.projectId);
		const production = await findProductionEnvironment(input.projectId);
		const development = s.environmentId
			? await db.query.environments.findFirst({ where: eq(environments.environmentId, s.environmentId) })
			: null;
		const prod = production ? await loadEnvironmentServices(production.environmentId) : [];
		const dev = development ? await loadEnvironmentServices(development.environmentId) : [];
		const devByKey = new Map(dev.map((d) => [d.key, d]));
		const enabled = await getServicePrEnabled(prod.map((p) => p.key));
		const services = prod.map((p) => {
			const devKey = s.twins[p.key] && devByKey.has(s.twins[p.key]!) ? s.twins[p.key]! : null;
			const github = p.type === "application" && p.row.sourceType === "github";
			return {
				key: p.key,
				type: p.type,
				name: p.row.name as string,
				sourceType: (p.row.sourceType as string | undefined) ?? null,
				devKey,
				enabled: enabled[p.key] !== false,
				eligible: github,
			};
		});
		const devAppIds = dev.filter((d) => d.type === "application").map((d) => d.id);
		const previews = devAppIds.length
			? await db.query.previewDeployments.findMany({
					where: inArray(previewDeployments.applicationId, devAppIds),
					with: { domain: true },
					orderBy: desc(previewDeployments.createdAt),
				})
			: [];
		const appName = new Map(dev.map((d) => [d.id, d.row.name as string]));
		return {
			enabled: s.enabled,
			branch: s.branch,
			databases: s.databases,
			snapshotId: s.snapshotId,
			resetOnPullRequest: s.resetOnPullRequest,
			production: production ? { environmentId: production.environmentId, name: production.name } : null,
			development: development ? { environmentId: development.environmentId, name: development.name } : null,
			wildcard: appsWildcardDomain()?.replace(/^\*\./, "") || null,
			services,
			developmentOnly: dev.filter((d) => !Object.values(s.twins).includes(d.key)).map((d) => ({ key: d.key, name: d.row.name as string })),
			previews: previews.map((p) => ({
				previewDeploymentId: p.previewDeploymentId,
				applicationId: p.applicationId,
				serviceName: appName.get(p.applicationId) ?? p.appName,
				pullRequestNumber: p.pullRequestNumber,
				pullRequestTitle: p.pullRequestTitle,
				pullRequestURL: p.pullRequestURL,
				branch: p.branch,
				status: p.previewStatus,
				url: p.domain ? `${p.domain.https ? "https" : "http"}://${p.domain.host}` : null,
				createdAt: p.createdAt,
			})),
			lastReset: await getResetStatus(input.projectId),
		};
	}),

	prCreate: adminProcedure
		.input(
			project.extend({
				name: z.string().trim().min(1).max(60).regex(/^[\w-]+$/, "Use letters, numbers, - and _"),
				branch: branchName.nullable(),
				databases: z.enum(["empty", "snapshot"]),
				snapshotId: z.string().nullable(),
				resetOnPullRequest: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			if (input.databases === "snapshot") {
				const snap = input.snapshotId ? await findSnapshot(input.snapshotId) : null;
				if (!snap || snap.projectId !== input.projectId) throw new TRPCError({ code: "BAD_REQUEST", message: "Choose a snapshot" });
			}
			try {
				const result = await createDevelopmentEnvironment({
					...input,
					organizationId: ctx.session.activeOrganizationId,
					userId: ctx.user.id,
				});
				await audit(ctx, {
					action: "create",
					resourceType: "environment",
					resourceId: result.environmentId,
					resourceName: input.name,
					metadata: { prEnvironments: true },
				});
				return result;
			} catch (e) {
				return fail(e);
			}
		}),

	prSetEnabled: adminProcedure.input(project.extend({ enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		const s = await resolvePrSettings(input.projectId);
		if (input.enabled && !s.environmentId) throw new TRPCError({ code: "BAD_REQUEST", message: "Create the development environment first" });
		await savePrSettings(input.projectId, { enabled: input.enabled });
		await applyPreviewFlags(input.projectId);
		return true;
	}),

	prUpdate: adminProcedure
		.input(
			project.extend({
				databases: z.enum(["empty", "snapshot"]).optional(),
				snapshotId: z.string().nullable().optional(),
				resetOnPullRequest: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			const { projectId, ...patch } = input;
			if (patch.snapshotId) {
				const snap = await findSnapshot(patch.snapshotId);
				if (!snap || snap.projectId !== projectId) throw new TRPCError({ code: "NOT_FOUND", message: "Snapshot not found" });
			}
			if (patch.databases === "empty") patch.snapshotId = null;
			return savePrSettings(projectId, patch);
		}),

	prSetBranch: adminProcedure.input(project.extend({ branch: branchName.nullable() })).mutation(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		try {
			return await setDevelopmentBranch(
				{ projectId: input.projectId, organizationId: ctx.session.activeOrganizationId, userId: ctx.user.id },
				input.branch,
			);
		} catch (e) {
			return fail(e);
		}
	}),

	prSync: adminProcedure.input(project).mutation(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		try {
			return await syncDevelopmentEnvironment({
				projectId: input.projectId,
				organizationId: ctx.session.activeOrganizationId,
				userId: ctx.user.id,
			});
		} catch (e) {
			return fail(e);
		}
	}),

	/** The switch of one service; `serviceKey` may be the production service or its development copy. */
	prSetService: adminProcedure
		.input(project.extend({ serviceKey: z.string().regex(/^[a-z]+:[\w-]+$/), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			const s = await resolvePrSettings(input.projectId);
			const prodKey = s.twins[input.serviceKey] ? input.serviceKey : productionKeyOf(s, input.serviceKey);
			if (!prodKey) throw new TRPCError({ code: "NOT_FOUND", message: "This service has no copy in the development environment" });
			await setServicePrEnabled(prodKey, input.enabled);
			await applyPreviewFlags(input.projectId);
			return true;
		}),

	prSnapshots: protectedProcedure.input(project).query(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		return listSnapshots(input.projectId);
	}),

	prCreateSnapshot: adminProcedure
		.input(project.extend({ environmentId: z.string().min(1), label: z.string().trim().max(80).nullable() }))
		.mutation(async ({ ctx, input }) => {
			await assertProject(input.projectId, ctx.session.activeOrganizationId);
			const env = await db.query.environments.findFirst({ where: eq(environments.environmentId, input.environmentId) });
			if (!env || env.projectId !== input.projectId) throw new TRPCError({ code: "NOT_FOUND", message: "Environment not found" });
			try {
				return await createSnapshot({ ...input, userId: ctx.user.id, label: input.label || null });
			} catch (e) {
				return fail(e);
			}
		}),

	prDeleteSnapshot: adminProcedure.input(project.extend({ snapshotId: z.string().min(1) })).mutation(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		const snap = await findSnapshot(input.snapshotId);
		if (!snap || snap.projectId !== input.projectId) throw new TRPCError({ code: "NOT_FOUND", message: "Snapshot not found" });
		const s = await resolvePrSettings(input.projectId);
		if (s.snapshotId === input.snapshotId) {
			throw new TRPCError({ code: "BAD_REQUEST", message: "The development databases use this snapshot: choose another one first" });
		}
		await deleteSnapshot(input.snapshotId);
		return true;
	}),

	prResetDatabases: adminProcedure.input(project).mutation(async ({ ctx, input }) => {
		await assertProject(input.projectId, ctx.session.activeOrganizationId);
		const s = await resolvePrSettings(input.projectId);
		if (!s.environmentId) throw new TRPCError({ code: "BAD_REQUEST", message: "Create the development environment first" });
		void resetDevelopmentDatabases(input.projectId, "manual").catch((e) => console.error("Skyline: database reset failed:", e));
		return true;
	}),

	/** First deploy of a development database (staged by prCreate): deploy, then restore the snapshot. */
	prDeployDatabase: protectedProcedure
		.input(z.object({ type: z.enum(PR_DATABASE_TYPES), id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { deployment: ["create"] });
			const projectId = await findDatabaseProject(input.type, input.id);
			if (!projectId) throw new TRPCError({ code: "NOT_FOUND", message: "Database not found" });
			await assertProject(projectId, ctx.session.activeOrganizationId);
			try {
				return await deployDevelopmentDatabase(projectId, input.type, input.id);
			} catch (e) {
				return fail(e);
			}
		}),
};
