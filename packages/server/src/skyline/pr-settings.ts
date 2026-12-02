import { getEntitySettings, setEntitySetting } from "./entity-settings";

export type PrDatabaseMode = "empty" | "snapshot";

/** Project-level PR Environments settings, stored in skyline.entity_settings (project, "prEnvironments"). */
export interface PrEnvironmentSettings {
	enabled: boolean;
	/** The persistent development environment that receives pull requests. */
	environmentId: string | null;
	/** Branch the development services track; null keeps the branch of their production service. */
	branch: string | null;
	databases: PrDatabaseMode;
	snapshotId: string | null;
	/** Reset the development databases (empty or snapshot) each time a pull request is opened or reopened. */
	resetOnPullRequest: boolean;
	/** Appended to copied volume names, so development never mounts production data. */
	volumeSuffix: string | null;
	/** "type:productionId" -> "type:developmentId" for every service copied into development. */
	twins: Record<string, string>;
}

export const PR_DEFAULTS: PrEnvironmentSettings = {
	enabled: false,
	environmentId: null,
	branch: null,
	databases: "empty",
	snapshotId: null,
	resetOnPullRequest: true,
	volumeSuffix: null,
	twins: {},
};

const KEY = "prEnvironments";
const SERVICE_KEY = "prEnvironments";

export const getPrSettings = async (projectId: string): Promise<PrEnvironmentSettings> => {
	const rows = await getEntitySettings<Partial<PrEnvironmentSettings>>("project", [projectId], KEY);
	return { ...PR_DEFAULTS, ...(rows[projectId] ?? {}) };
};

export const getPrSettingsMany = async (projectIds: string[]) => {
	const rows = await getEntitySettings<Partial<PrEnvironmentSettings>>("project", projectIds, KEY);
	return Object.fromEntries(
		projectIds.map((id) => [id, { ...PR_DEFAULTS, ...(rows[id] ?? {}) } as PrEnvironmentSettings]),
	);
};

export const savePrSettings = async (projectId: string, patch: Partial<PrEnvironmentSettings>) => {
	const next = { ...(await getPrSettings(projectId)), ...patch };
	await setEntitySetting("project", projectId, KEY, next);
	return next;
};

/** Per-service switch, keyed by the production service ("type:id"); absent means on. */
export const getServicePrEnabled = async (serviceKeys: string[]) => {
	const rows = await getEntitySettings<{ enabled: boolean }>("service", serviceKeys, SERVICE_KEY);
	return Object.fromEntries(serviceKeys.map((k) => [k, rows[k]?.enabled !== false]));
};

export const setServicePrEnabled = (serviceKey: string, enabled: boolean) =>
	setEntitySetting("service", serviceKey, SERVICE_KEY, enabled ? null : { enabled: false });

export const productionKeyOf = (s: PrEnvironmentSettings, developmentKey: string) =>
	Object.entries(s.twins).find(([, dev]) => dev === developmentKey)?.[0] ?? null;

/** True when previews of this application belong to the project's PR development environment. */
export const isPrDevelopmentEnvironment = async (projectId: string, environmentId: string) => {
	const s = await getPrSettings(projectId);
	return s.enabled && s.environmentId === environmentId;
};

/**
 * Previews of a development service run with that service's own variables (its development
 * databases), with the preview overrides and the preview URL on top: later lines win in dotenv.
 */
export const previewEnvLines = (base: string | null | undefined, preview: string | null | undefined, host: string | undefined) =>
	[base ?? "", preview ?? "", `DOKPLOY_DEPLOY_URL=${host}`, ...(host ? [`SKYLINE_PUBLIC_DOMAIN=${host}`] : [])]
		.filter((l) => l !== "")
		.join("\n");

export const previewVariables = async (
	app: {
		environmentId: string;
		environment: { projectId: string };
		env: string | null;
		buildArgs: string | null;
		buildSecrets: string | null;
		previewEnv: string | null;
		previewBuildArgs: string | null;
		previewBuildSecrets: string | null;
	},
	host: string | undefined,
) => {
	const own = await isPrDevelopmentEnvironment(app.environment.projectId, app.environmentId);
	return {
		env: previewEnvLines(own ? app.env : null, app.previewEnv, host),
		buildArgs: previewEnvLines(own ? app.buildArgs : null, app.previewBuildArgs, host),
		buildSecrets: previewEnvLines(own ? app.buildSecrets : null, app.previewBuildSecrets, host),
	};
};
