import { parse } from "dotenv";

export interface SystemVariableSource {
	appName: string;
	name: string;
	applicationId?: string;
	composeId?: string;
	environment: {
		environmentId: string;
		name: string;
		project: { projectId: string; name: string };
	};
	domains?: { host: string }[] | null;
	mounts?: { type: string; volumeName?: string | null; mountPath: string }[] | null;
}

/**
 * Variables Skyline provides to every application and compose service. A variable the user set
 * with the same name always wins.
 */
export const skylineSystemVariables = (s: SystemVariableSource): Record<string, string> => {
	const vars: Record<string, string> = {
		SKYLINE_PRIVATE_DOMAIN: s.appName,
		SKYLINE_PROJECT_NAME: s.environment.project.name,
		SKYLINE_PROJECT_ID: s.environment.project.projectId,
		SKYLINE_ENVIRONMENT_NAME: s.environment.name,
		SKYLINE_ENVIRONMENT_ID: s.environment.environmentId,
		SKYLINE_SERVICE_NAME: s.name,
		SKYLINE_SERVICE_ID: s.applicationId ?? s.composeId ?? "",
	};
	const domain = s.domains?.[0]?.host;
	if (domain) vars.SKYLINE_PUBLIC_DOMAIN = domain;
	const volume = s.mounts?.find((m) => m.type === "volume" && m.volumeName);
	if (volume) {
		vars.SKYLINE_VOLUME_NAME = volume.volumeName!;
		vars.SKYLINE_VOLUME_MOUNT_PATH = volume.mountPath;
	}
	return vars;
};

/** Prepends the system variables to a KEY=value list, skipping keys the list already defines. */
export const withSystemVariables = (env: string[], s: SystemVariableSource) => {
	const defined = new Set(Object.keys(parse(env.join("\n"))));
	const extra = Object.entries(skylineSystemVariables(s))
		.filter(([k]) => !defined.has(k))
		.map(([k, v]) => `${k}=${v}`);
	return [...extra, ...env];
};
