import {
	assertGitProviderAccess,
	canViewGitProviderSecrets,
	deriveGithubApiUrl,
	findGithubById,
	updateGithub,
} from "@skyline/server";
import { createAppAuth } from "@octokit/auth-app";
import { TRPCError } from "@trpc/server";
import { Octokit } from "octokit";
import { z } from "zod";
import { protectedProcedure, withPermission } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

type Github = Awaited<ReturnType<typeof findGithubById>>;
type Account = { login?: string; slug?: string; type?: string } | null;

const accountName = (a: Account) => a?.login ?? a?.slug ?? "";

const statusOf = (e: unknown) =>
	typeof e === "object" && e && "status" in e ? Number(e.status) : 0;

// Installation details need the app's own JWT: the installation token that authGithub
// returns cannot read /app or list installations.
function appClient(gh: Github) {
	if (!gh.githubAppId || !gh.githubPrivateKey) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: "This GitHub App has no app ID or private key in Skyline",
		});
	}
	return new Octokit({
		authStrategy: createAppAuth,
		auth: { appId: gh.githubAppId, privateKey: gh.githubPrivateKey },
		baseUrl: deriveGithubApiUrl(gh.githubUrl),
	});
}

const asGithubError = (e: unknown) =>
	new TRPCError({
		code: "BAD_REQUEST",
		message: `GitHub: ${e instanceof Error ? e.message : String(e)}`,
	});

export const rwSettingsPortProcedures = {
	githubAppStatus: protectedProcedure
		.input(z.object({ githubId: z.string().min(1) }))
		.query(async ({ ctx, input }) => {
			const gh = await findGithubById(input.githubId);
			await assertGitProviderAccess(ctx.session, gh.gitProvider);
			const app = appClient(gh);
			try {
				const { data: info } = await app.request("GET /app");
				const owner = info?.owner as Account;
				const appInfo = {
					slug: info?.slug ?? "",
					name: info?.name ?? "",
					htmlUrl: info?.html_url ?? "",
					owner: accountName(owner),
					ownerIsOrg: owner?.type === "Organization",
				};
				let installation: {
					id: number;
					account: string;
					selection: string;
					htmlUrl: string;
					suspended: boolean;
				} | null = null;
				let missing = false;
				if (gh.githubInstallationId) {
					try {
						const { data } = await app.request(
							"GET /app/installations/{installation_id}",
							{ installation_id: Number(gh.githubInstallationId) },
						);
						installation = {
							id: data.id,
							account: accountName(data.account as Account),
							selection: data.repository_selection,
							htmlUrl: data.html_url,
							suspended: !!data.suspended_at,
						};
					} catch (e) {
						if (statusOf(e) !== 404) throw e;
						missing = true;
					}
				}
				const unlinked =
					installation === null
						? (await app.request("GET /app/installations")).data.map((i) => ({
								id: i.id,
								account: accountName(i.account as Account),
							}))
						: [];
				return { app: appInfo, installation, missing, unlinked };
			} catch (e) {
				throw asGithubError(e);
			}
		}),

	// An app installed from GitHub's own pages reaches the setup callback without our
	// state, so nothing records its installation ID; this links it afterwards.
	githubLinkInstallation: withPermission("gitProviders", "create")
		.input(
			z.object({
				githubId: z.string().min(1),
				installationId: z.number().int().positive(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const gh = await findGithubById(input.githubId);
			await assertGitProviderAccess(ctx.session, gh.gitProvider);
			if (!(await canViewGitProviderSecrets(ctx.session, gh.gitProvider))) {
				throw new TRPCError({
					code: "FORBIDDEN",
					message: "Only the provider's owner or a workspace admin can link it",
				});
			}
			const app = appClient(gh);
			try {
				await app.request("GET /app/installations/{installation_id}", {
					installation_id: input.installationId,
				});
			} catch (e) {
				throw asGithubError(e);
			}
			await updateGithub(gh.githubId, {
				githubInstallationId: String(input.installationId),
			});
			await audit(ctx, {
				action: "update",
				resourceType: "gitProvider",
				resourceId: gh.gitProvider.gitProviderId,
				resourceName: gh.gitProvider.name,
			});
			return true;
		}),
};
