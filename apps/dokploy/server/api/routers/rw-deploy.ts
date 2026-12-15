import { findApplicationById, findComposeById, findDeploymentById, updateApplicationStatus, updateCompose } from "@skyline/server";
import { checkServicePermissionAndAccess } from "@skyline/server/services/permission";
import { deferDeployWhileStopped, requestStop, settleStoppedDeployment, STOPPABLE_TYPES, stopBuild } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";
import { getPartition } from "@/server/queues/in-memory-queue";
import { myQueue } from "@/server/queues/queueSetup";
import { ownsJob as owns } from "@/server/queues/service-power";

const service = z.object({ type: z.enum(["application", "compose"]), id: z.string().min(1) });
type Service = z.infer<typeof service>;

const jobsWithState = async () => {
	const jobs = await myQueue.getJobs();
	return Promise.all(jobs.map(async (job) => ({ job, state: await job.getState() })));
};

const buildServerOf = async (s: Service) => {
	if (s.type === "compose") return (await findComposeById(s.id)).serverId;
	const app = await findApplicationById(s.id);
	return app.buildServerId || app.serverId;
};

export const rwDeployProcedures = {
	/**
	 * For the redeploy that follows a settings change: a stopped service stays stopped and takes the change
	 * when it starts. `deferred` is false when the service is not stopped and the caller should redeploy it.
	 */
	deferRedeploy: protectedProcedure
		.input(z.object({ type: z.enum(STOPPABLE_TYPES), id: z.string().min(1) }))
		.mutation(async ({ ctx, input }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { deployment: ["create"] });
			return { deferred: await deferDeployWhileStopped(input.type, input.id, "redeploy") };
		}),

	/**
	 * The service's deploys waiting in the queue. The queue builds one service at a time per server,
	 * so `ahead` counts the jobs running or waiting before each one on the same server.
	 */
	deployQueue: protectedProcedure.input(service).query(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.id, { deployment: ["read"] });
		const all = await jobsWithState();
		const mine = owns(input);
		const waiting = all.filter((x) => x.state === "waiting" && mine(x.job.data));
		return {
			running: all.some((x) => x.state === "active" && mine(x.job.data)),
			waiting: waiting.map(({ job }) => {
				const partition = getPartition(job.data);
				const same = all.filter((x) => getPartition(x.job.data) === partition);
				const before = same.filter((x) => x.state === "waiting").findIndex((x) => x.job.id === job.id);
				return {
					jobId: job.id,
					title: job.data.titleLog,
					description: job.data.descriptionLog,
					kind: job.data.type,
					queuedAt: new Date(job.timestamp).toISOString(),
					ahead: same.filter((x) => x.state === "active").length + Math.max(0, before),
				};
			}),
		};
	}),

	removeQueuedDeploy: protectedProcedure.input(service.extend({ jobId: z.string().min(1) })).mutation(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.id, { deployment: ["cancel"] });
		const job = (await myQueue.getJobs(["waiting"])).find((j) => j.id === input.jobId && owns(input)(j.data));
		if (!job) throw new TRPCError({ code: "NOT_FOUND", message: "This deploy is no longer in the queue" });
		await job.remove();
		await audit(ctx, { action: "cancel", resourceType: input.type, resourceId: input.id });
		return true;
	}),

	clearDeployQueue: protectedProcedure.input(service).mutation(async ({ ctx, input }) => {
		await checkServicePermissionAndAccess(ctx, input.id, { deployment: ["cancel"] });
		const removed = myQueue.removeWaiting(owns(input));
		if (removed) await audit(ctx, { action: "cancel", resourceType: input.type, resourceId: input.id });
		return { removed };
	}),

	/**
	 * Stops a running deployment: "cancel" asks its build to stop, "kill" ends it at once.
	 * A deployment still marked running without a job behind it (Skyline restarted mid-build)
	 * is closed as cancelled, so a stuck build never blocks the service.
	 */
	stopDeployment: protectedProcedure
		.input(z.object({ deploymentId: z.string().min(1), mode: z.enum(["cancel", "kill"]) }))
		.mutation(async ({ ctx, input }) => {
			const d = await findDeploymentById(input.deploymentId);
			const s: Service | null = d.applicationId
				? { type: "application", id: d.applicationId }
				: d.composeId
					? { type: "compose", id: d.composeId }
					: null;
			if (!s) throw new TRPCError({ code: "BAD_REQUEST", message: "Only application and compose deployments can be stopped" });
			await checkServicePermissionAndAccess(ctx, s.id, { deployment: ["cancel"] });
			if (d.status !== "running") throw new TRPCError({ code: "BAD_REQUEST", message: "This deployment is not running" });

			const done = (result: "stopping" | "requested" | "closed") =>
				audit(ctx, { action: "cancel", resourceType: "deployment", resourceId: d.deploymentId }).then(() => ({ result }));

			if (stopBuild(d.deploymentId, input.mode)) return done("stopping");
			const active = (await jobsWithState()).some((x) => x.state === "active" && owns(s)(x.job.data));
			if (active) {
				// between two steps, or a step running on a remote server: the next step won't start
				requestStop(d.deploymentId, input.mode);
				return done("requested");
			}
			const status = await settleStoppedDeployment(d, await buildServerOf(s), input.mode);
			if (s.type === "application") await updateApplicationStatus(s.id, status);
			else await updateCompose(s.id, { composeStatus: status });
			return done("closed");
		}),
};
