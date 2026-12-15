import { type ChildProcess, spawn } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { and, eq } from "drizzle-orm";
import { quote } from "shell-quote";
import { db } from "../db";
import { deployments } from "../db/schema";
import { ExecError } from "../utils/process/ExecError";
import { execAsyncRemote } from "../utils/process/execAsync";
import { isLongCommand, writeCommandFile } from "../utils/process/long-command";
import { appendStep } from "./deploy-steps";
import { notRunSinceStopped } from "./service-power";

/**
 * Stopping a deployment from Skyline. "cancel" asks the build to stop (SIGTERM, then SIGKILL
 * after 10 s); "kill" ends it at once (SIGKILL). Dokploy's own killBuild ran
 * `pkill -f "docker build"`, which hit every build on the server, and its cancelDeployment
 * only works in Dokploy Cloud.
 */
export type BuildStop = "cancel" | "kill";

type RunningBuild = { child: ChildProcess; stop?: BuildStop };

// Shared through globalThis: in dev the module can be evaluated twice (see the deployment queue).
const shared = globalThis as { __skylineBuilds?: { running: Map<string, RunningBuild>; stops: Map<string, BuildStop> } };
shared.__skylineBuilds ??= { running: new Map(), stops: new Map() };
const state = shared.__skylineBuilds;

const SIGKILL_AFTER_MS = 10_000;

const stopMessage = (stop: BuildStop) => (stop === "kill" ? "Build killed from Skyline" : "Deployment cancelled from Skyline");

/**
 * Runs one shell step of a deployment. Locally the shell leads its own process group, so stopBuild
 * ends the whole tree (git, docker build, nixpacks…) of this deployment and nothing else.
 * A step on a remote server runs over SSH as before and cannot be stopped from here.
 */
export const runBuild = async (deploymentId: string, command: string, serverId?: string | null): Promise<void> => {
	const requested = state.stops.get(deploymentId);
	if (requested) throw new ExecError(stopMessage(requested), { command });
	if (serverId) {
		await execAsyncRemote(serverId, command);
		return;
	}
	const file = isLongCommand(command) ? await writeCommandFile(command) : null;
	await new Promise<void>((resolve, reject) => {
		const child = spawn("/bin/sh", ["-c", file?.command ?? command], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
		const build: RunningBuild = { child };
		state.running.set(deploymentId, build);
		let stderr = "";
		child.stderr?.on("data", (d: Buffer) => {
			stderr = (stderr + d.toString()).slice(-8000);
		});
		child.on("error", (error) => {
			state.running.delete(deploymentId);
			reject(error);
		});
		child.on("close", (code, signal) => {
			state.running.delete(deploymentId);
			if (build.stop) state.stops.set(deploymentId, build.stop);
			if (code === 0) return resolve();
			reject(
				new ExecError(build.stop ? stopMessage(build.stop) : `Command execution failed: exit code ${code ?? signal}`, {
					command,
					stderr,
					exitCode: code ?? undefined,
				}),
			);
		});
	}).finally(() => file?.cleanup());
};

/** Stops the step running now for this deployment. False when none is running in this process. */
export const stopBuild = (deploymentId: string, mode: BuildStop): boolean => {
	const build = state.running.get(deploymentId);
	const pid = build?.child.pid;
	if (!build || !pid) return false;
	build.stop = build.stop === "kill" ? "kill" : mode;
	const send = (signal: NodeJS.Signals) => {
		try {
			process.kill(-pid, signal);
		} catch {
			// the group already exited
		}
	};
	send(mode === "kill" ? "SIGKILL" : "SIGTERM");
	// Children that ignore SIGTERM outlive the shell, so the whole group gets SIGKILL even after the shell exited.
	if (mode === "cancel") setTimeout(() => send("SIGKILL"), SIGKILL_AFTER_MS).unref();
	return true;
};

/** For a deployment whose job is running between two steps: the next step refuses to start. */
export const requestStop = (deploymentId: string, mode: BuildStop) => {
	state.stops.set(deploymentId, mode);
};

/** How the user stopped this deployment, if they did. Read once, by the deploy's error handler. */
export const takeBuildStop = (deploymentId: string): BuildStop | undefined => {
	const stop = state.stops.get(deploymentId);
	state.stops.delete(deploymentId);
	return stop;
};

/**
 * Closes a stopped deployment: a line and a failed step in its log, status "cancelled".
 * Returns the status for its service: "done" while an earlier deployment is still the live one, "stopped"
 * when the deploy was starting a stopped service.
 */
export const settleStoppedDeployment = async (
	d: { deploymentId: string; logPath: string; applicationId?: string | null; composeId?: string | null },
	serverId: string | null | undefined,
	stop: BuildStop,
): Promise<"done" | "idle" | "stopped"> => {
	const line = `\n${stopMessage(stop)}\n`;
	try {
		if (serverId) await execAsyncRemote(serverId, `printf %s ${quote([line])} >> ${quote([d.logPath])}`);
		else await appendFile(d.logPath, line);
	} catch {}
	await appendStep(d.logPath, serverId, "failed");
	await db
		.update(deployments)
		.set({ status: "cancelled", finishedAt: new Date().toISOString() })
		.where(eq(deployments.deploymentId, d.deploymentId));
	const owner = d.applicationId
		? eq(deployments.applicationId, d.applicationId)
		: d.composeId
			? eq(deployments.composeId, d.composeId)
			: undefined;
	if (!owner) return "idle";
	if (d.applicationId ? await notRunSinceStopped("application", d.applicationId) : await notRunSinceStopped("compose", d.composeId!)) return "stopped";
	const live = await db.query.deployments.findFirst({
		where: and(owner, eq(deployments.status, "done")),
		columns: { deploymentId: true },
	});
	return live ? "done" : "idle";
};
