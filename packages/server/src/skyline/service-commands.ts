import { getEntitySettings, setEntitySetting } from "./entity-settings";

/** Commands Skyline adds to an application's build and deploy. */
export type ServiceCommands = {
	/** Replaces the build step of Railpack and Nixpacks. */
	buildCommand?: string | null;
	/** Runs in a one-off container of the new image before it replaces the running one. */
	preDeployCommand?: string | null;
};

const KEY = "commands";
const keyOf = (applicationId: string) => `application:${applicationId}`;

export const BUILD_COMMAND_BUILDERS = ["railpack", "nixpacks"] as const;

export const getServiceCommands = async (applicationId: string): Promise<ServiceCommands> =>
	(await getEntitySettings<ServiceCommands>("service", [keyOf(applicationId)], KEY))[keyOf(applicationId)] ?? {};

export const setServiceCommands = async (applicationId: string, patch: ServiceCommands) => {
	const next: ServiceCommands = { ...(await getServiceCommands(applicationId)), ...patch };
	const clean = Object.fromEntries(Object.entries(next).filter(([, v]) => typeof v === "string" && v.trim())) as ServiceCommands;
	await setEntitySetting("service", keyOf(applicationId), KEY, Object.keys(clean).length ? clean : null);
	return clean;
};
