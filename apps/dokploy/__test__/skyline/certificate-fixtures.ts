import type { Domain } from "@skyline/server";

/** Stands in for the entity-settings module, whose table lives in Postgres. */
export const settings = new Map<string, unknown>();
const keyOf = (type: string, id: string, key: string) => `${type}/${id}/${key}`;

export const entitySettingsInMemory = {
	getEntitySettings: async (type: string, ids: string[], key: string) =>
		Object.fromEntries(ids.filter((id) => settings.has(keyOf(type, id, key))).map((id) => [id, structuredClone(settings.get(keyOf(type, id, key)))])),
	listEntitySettings: async (type: string, key: string) => [...settings].filter(([k]) => k.startsWith(`${type}/`) && k.endsWith(`/${key}`)).map(([, value]) => structuredClone(value)),
	setEntitySetting: async (type: string, id: string, key: string, value: unknown) => {
		if (value === null) settings.delete(keyOf(type, id, key));
		else settings.set(keyOf(type, id, key), structuredClone(value));
	},
};

let keys = 0;

export const domainFor = (host: string, overrides: Partial<Domain> = {}): Domain => ({
	domainId: `domain-${host}`,
	host,
	https: true,
	enabled: true,
	certificateType: "letsencrypt",
	applicationId: "app-1",
	composeId: null,
	previewDeploymentId: null,
	domainType: "application",
	createdAt: "",
	path: "/",
	internalPath: "/",
	stripPath: false,
	port: 80,
	customEntrypoint: null,
	customCertResolver: null,
	serviceName: null,
	uniqueConfigKey: ++keys,
	middlewares: null,
	forwardAuthEnabled: false,
	...overrides,
});

/** The domain as the watcher reads it from the database, with the service it belongs to. */
export const domainRow = (domain: Domain, serverId: string | null = null) => {
	const owner = {
		name: "web",
		serverId,
		environment: { environmentId: "env-1", name: "production", project: { projectId: "project-1", name: "shop", organizationId: "org-1" } },
	};
	return { ...domain, application: domain.applicationId ? owner : null, compose: domain.composeId ? owner : null, previewDeployment: null };
};
