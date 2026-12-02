import { toast } from "sonner";
import { api } from "@/utils/api";

const STOPPED = {
	stopping: { cancel: "Cancelling deployment…", kill: "Build killed" },
	requested: { cancel: "Cancel requested: the deploy stops before its next step", kill: "Kill requested: the deploy stops before its next step" },
	closed: { cancel: "Deployment closed as cancelled", kill: "Deployment closed as cancelled" },
} as const;

/** Cancel (SIGTERM, then SIGKILL after 10 s) or kill (SIGKILL) a running deployment. */
export function useStopDeployment() {
	const utils = api.useUtils();
	const stop = api.rw.stopDeployment.useMutation();
	return async (deploymentId: string, mode: "cancel" | "kill") => {
		try {
			const { result } = await stop.mutateAsync({ deploymentId, mode });
			toast.success(STOPPED[result][mode]);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
		void utils.deployment.invalidate();
		void utils.rw.deployQueue.invalidate();
		void utils.rw.canvas.invalidate();
	};
}
