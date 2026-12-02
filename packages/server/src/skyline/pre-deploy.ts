import { nanoid } from "nanoid";
import { quote } from "shell-quote";
import { resolveServiceNetworks } from "../services/network";
import { type ApplicationNested, getImageName } from "../utils/builders";
import { prepareEnvironmentVariables } from "../utils/docker/utils";
import { execAsync, execAsyncRemote } from "../utils/process/execAsync";
import { runBuild } from "./deploy-control";
import { appendStep } from "./deploy-steps";
import { getServiceCommands } from "./service-commands";
import { withResolvedReferences } from "./service-references";
import { withSystemVariables } from "./system-variables";

/**
 * Shell step that runs the pre-deploy command in a container of the image just built, with the
 * service's variables and first network but none of its volumes. A non-zero exit fails the
 * deploy, so the running version is never replaced.
 */
export const getPreDeployCommand = async (rawApplication: ApplicationNested, command: string, containerName: string) => {
	const application = await withResolvedReferences(rawApplication);
	const env = withSystemVariables(
		prepareEnvironmentVariables(application.env, application.environment.project.env, application.environment.env),
		application,
	);
	const network = (await resolveServiceNetworks(application))[0]?.Target;
	const args = [
		"run",
		"--rm",
		"--name",
		containerName,
		...(network ? ["--network", network] : []),
		...env.flatMap((pair) => ["-e", pair]),
		"--entrypoint",
		"/bin/sh",
		await getImageName(application),
		"-c",
		command,
	];
	return `
echo ${quote([`Running pre-deploy command: ${command}`])} ;
docker ${quote(args)} || {
	echo "❌ Pre-deploy command failed, the running version was kept" ;
	exit 1;
}
echo "✅ Pre-deploy command completed" ;
`;
};

/** Runs the application's pre-deploy command, if it has one, between the build and the deploy. */
export const runPreDeployStep = async (
	application: ApplicationNested,
	deployment: { deploymentId: string; logPath: string },
	serverId: string | null | undefined,
) => {
	const { preDeployCommand } = await getServiceCommands(application.applicationId);
	if (!preDeployCommand?.trim()) return;
	await appendStep(deployment.logPath, serverId, "pre-deploy");
	const name = `${application.appName}-predeploy-${nanoid(6)}`;
	const script = await getPreDeployCommand(application, preDeployCommand, name);
	try {
		await runBuild(deployment.deploymentId, `(${script}) >> ${deployment.logPath} 2>&1`, serverId);
	} catch (error) {
		// Stopping the deploy ends the docker client, not always the container it started.
		const rm = `docker rm -f ${quote([name])} >/dev/null 2>&1 || true`;
		try {
			if (serverId) await execAsyncRemote(serverId, rm);
			else await execAsync(rm);
		} catch {}
		throw error;
	}
};
