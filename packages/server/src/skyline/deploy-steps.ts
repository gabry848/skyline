import { quote } from "shell-quote";
import { execAsync, execAsyncRemote } from "../utils/process/execAsync";

/**
 * Deploy phases written into the deployment log as `##skyline-step <phase> <UTC time>` lines,
 * so the UI can show each phase with its real duration.
 */
export type DeployStep = "initialization" | "build" | "pre-deploy" | "deploy" | "post-deploy" | "done" | "failed";

const marker = (step: DeployStep) =>
	`echo "##skyline-step ${step} $(date -u +%Y-%m-%dT%H:%M:%SZ)";`;

/** Shell snippet to put inside a deploy command. */
export const stepMarker = (step: DeployStep) => marker(step);

/** Appends a marker from Node, between shell commands. Never fails the deploy. */
export const appendStep = async (logPath: string, serverId: string | null | undefined, step: DeployStep) => {
	const cmd = `${marker(step).replace(/;$/, "")} >> ${quote([logPath])}`;
	try {
		if (serverId) await execAsyncRemote(serverId, cmd);
		else await execAsync(cmd);
	} catch {}
};
