import type { DomainCertificate } from "../certificates/status";
import { fail, isDatabase, type ServiceType, type SkylineApi } from "./api";

export type Project = { id: string; name: string; description: string | null; environments: Environment[] };
export type Environment = { id: string; name: string; projectId: string };
export type Service = {
	type: ServiceType;
	id: string;
	name: string;
	appName: string;
	status: string;
	source: Record<string, unknown> & { kind: string };
	replicas: number;
	domains: { domainId: string; host: string; https: boolean; port: number | null; path: string | null; serviceName: string | null }[];
	volumes: { mountId: string; volumeName: string | null; mountPath: string }[];
	lastDeployment: { deploymentId: string; title: string; status: string; createdAt: string } | null;
};

/** What to act on; each part is a name or an ID, and the CLI fills it from the directory link. */
export type ScopeRef = { project?: string; environment?: string; service?: string };

type Row = Record<string, unknown>;

export const listProjects = async (api: SkylineApi): Promise<Project[]> => {
	const rows = await api.query<Row[]>("project.all");
	return rows.map((p) => ({
		id: String(p.projectId),
		name: String(p.name),
		description: (p.description as string | null) ?? null,
		environments: ((p.environments as Row[] | undefined) ?? []).map((e) => ({
			id: String(e.environmentId),
			name: String(e.name),
			projectId: String(p.projectId),
		})),
	}));
};

const pick = <T extends { id: string; name: string }>(items: T[], ref: string, what: string, where: string): T => {
	const byId = items.find((x) => x.id === ref);
	if (byId) return byId;
	const exact = items.filter((x) => x.name === ref);
	if (exact.length === 1) return exact[0]!;
	const folded = items.filter((x) => x.name.toLowerCase() === ref.toLowerCase());
	if (folded.length === 1) return folded[0]!;
	if (exact.length > 1 || folded.length > 1) return fail(`More than one ${what} is called "${ref}" ${where}; use its ID`);
	const names = items.map((x) => x.name).join(", ");
	return fail(`No ${what} "${ref}" ${where}.${names ? ` Available: ${names}` : ""}`);
};

export const findProject = (projects: Project[], ref: string) => pick(projects, ref, "project", "in this workspace");

/** The named environment, or "production", or the project's first one. */
export const findEnvironment = (project: Project, ref?: string) => {
	if (ref) return pick(project.environments, ref, "environment", `in ${project.name}`);
	return project.environments.find((e) => e.name === "production") ?? project.environments[0] ?? fail(`${project.name} has no environments`);
};

export const listServices = async (api: SkylineApi, environmentId: string): Promise<Service[]> => {
	const canvas = await api.query<{ services: Row[] }>("rw.canvas", { environmentId });
	return canvas.services.map((s) => ({
		type: s.type as ServiceType,
		id: String(s.id),
		name: String(s.name),
		appName: String(s.appName ?? ""),
		status: String(s.status ?? "idle"),
		source: (s.source as Service["source"]) ?? { kind: "unknown" },
		replicas: Number(s.replicas ?? 1),
		domains: (s.domains as Service["domains"]) ?? [],
		volumes: (s.volumes as Service["volumes"]) ?? [],
		lastDeployment: (s.lastDeployment as Service["lastDeployment"]) ?? null,
	}));
};

export const findService = (services: Service[], ref: string, environment: string) =>
	pick(services, ref, "service", `in ${environment}`);

export type Resolved = { project: Project; environment: Environment; services: Service[]; service?: Service };

/**
 * Resolves names or IDs to the project, environment and (optionally) service. With a single
 * service in the environment, it is taken when none is given, as Railway does.
 */
export const resolveScope = async (api: SkylineApi, ref: ScopeRef, opts: { service?: "required" | "optional" } = {}): Promise<Resolved> => {
	if (!ref.project) fail("No project given. Link this directory with `skyline link` or pass a project");
	const project = findProject(await listProjects(api), ref.project!);
	const environment = findEnvironment(project, ref.environment);
	const services = await listServices(api, environment.id);
	let service: Service | undefined;
	if (ref.service) service = findService(services, ref.service, `${project.name}/${environment.name}`);
	else if (opts.service === "required") {
		if (services.length === 1) service = services[0];
		else fail(`Pick a service in ${project.name}/${environment.name}: ${services.map((s) => s.name).join(", ") || "none yet"}`);
	}
	return { project, environment, services, service };
};

/** Certificates of the service's HTTPS domains, or undefined without any and on older panels, which lack this query. */
export const listCertificates = async (api: SkylineApi, s: Pick<Service, "type" | "id">) => {
	const rows = await api.query<DomainCertificate[]>("rw.domainCertificates", { type: s.type, id: s.id }).catch(() => []);
	return rows.length ? rows.map(({ domainId, ...c }) => c) : undefined;
};

export const describeService = async (api: SkylineApi, s: Service) => ({
	name: s.name,
	id: s.id,
	type: s.type,
	kind: isDatabase(s.type) ? "database" : s.type === "compose" ? "compose" : "service",
	status: s.status,
	source: s.source,
	replicas: s.replicas,
	privateDomain: s.appName,
	domains: s.domains.map((d) => `${d.https ? "https" : "http"}://${d.host}${d.path && d.path !== "/" ? d.path : ""}`),
	certificates: s.domains.some((d) => d.https) ? await listCertificates(api, s) : undefined,
	volumes: s.volumes.map((v) => ({ name: v.volumeName, mountPath: v.mountPath, id: v.mountId })),
	lastDeployment: s.lastDeployment,
});
