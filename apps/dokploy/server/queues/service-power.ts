import type { PendingDeploy } from "@skyline/server/skyline";
import { TRPCError } from "@trpc/server";
import type { DeploymentJob } from "./queue-types";
import { myQueue } from "./queueSetup";

type Service = { type: "application" | "compose"; id: string };

export const ownsJob = (s: Service) => (data: DeploymentJob) =>
	s.type === "compose"
		? data.applicationType === "compose" && data.composeId === s.id
		: data.applicationType === "application" && data.applicationId === s.id;

/** A deploy finishing after the stop would bring the service back, so the waiting ones go and a running one refuses the stop. */
export const dropQueuedDeploys = async (type: Service["type"], id: string) => {
	const mine = ownsJob({ type, id });
	if ((await myQueue.getJobs(["active"])).some((job) => mine(job.data))) {
		throw new TRPCError({ code: "CONFLICT", message: "A deployment is running. Cancel it or wait for it to finish, then stop the service" });
	}
	return myQueue.removeWaiting(mine) > 0;
};

export const queueStartDeploy = async (type: Service["type"], id: string, serverId: string | null | undefined, kind: PendingDeploy) => {
	const job = {
		...(type === "compose" ? { applicationType: type, composeId: id } : { applicationType: type, applicationId: id }),
		titleLog: "Start service",
		descriptionLog: "",
		type: kind,
		server: !!serverId,
		serverId: serverId ?? undefined,
	} satisfies DeploymentJob;
	await myQueue.add("deployments", job, { removeOnComplete: true, removeOnFail: true });
};
