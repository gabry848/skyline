import type { McpServer } from "@modelcontextprotocol/server";
import { summarizeResult } from "@skyline/server/skyline/connected-apps";
import {
	addDatabase,
	addDomain,
	addVolume,
	BUILDER_NAMES,
	buildLogs,
	createEnvironment,
	createProject,
	createService,
	DATABASE_IMAGES,
	deleteVariables,
	deployService,
	deployTemplate,
	describeService,
	findEnvironment,
	findProject,
	listDeployments,
	listProjects,
	listVariables,
	OpsError,
	removeDomain,
	removeService,
	removeVolume,
	resolveScope,
	runtimeLogs,
	type ScopeRef,
	type SkylineApi,
	searchTemplates,
	setBuilder,
	setVariables,
	startService,
	stopService,
	whoami,
} from "@skyline/server/skyline/ops";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

export const SERVER_INSTRUCTIONS = [
	"Skyline is a self-hosted platform with Railway-style projects: a project has environments (production first), an environment has services (apps, compose stacks and databases).",
	"Every tool that acts on something takes `project`, optional `environment` (defaults to production) and `service`, each by name or ID. Call list_projects and list_services first when unsure.",
	"Destructive tools answer with a preview first; show it to the user and call again with confirm: true only after they agree.",
	"Changing variables, volumes, the builder or the source redeploys the service unless skip_deploy is set. Logs: type 'build' for the latest deployment's build, 'deploy' for the running container.",
].join("\n");

const scope = {
	project: z.string().describe("Project name or ID"),
	environment: z.string().optional().describe("Environment name or ID; defaults to production"),
};
const serviceScope = { ...scope, service: z.string().describe("Service name or ID") };
const confirm = z.boolean().optional().describe("Set to true only after the user approved the preview");

const ok = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const failure = (message: string) => ({ content: [{ type: "text" as const, text: message }], isError: true });

const run = async (fn: () => Promise<unknown>) => {
	try {
		return ok(await fn());
	} catch (e) {
		if (e instanceof OpsError || e instanceof TRPCError) return failure(e.message);
		console.error("[skyline-mcp]", e);
		return failure(e instanceof Error ? e.message : String(e));
	}
};

const preview = (what: string, permanent = true) =>
	`${what}\n${permanent ? "This cannot be undone. " : ""}Ask the user, then call this tool again with confirm: true.`;

const mask = (v: string) => (v.length <= 4 ? "••••" : `${v.slice(0, 2)}••••`);

export type CallLogger = (e: {
	name: string;
	write: boolean;
	ok: boolean;
	project?: string | null;
	service?: string | null;
	args?: unknown;
	result?: string | null;
	durationMs: number;
}) => void;

type ToolResult = { content: { type: string; text?: string }[]; isError?: boolean };
type ToolConfig = { inputSchema?: unknown; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } };

/** registerTool that also writes each call to the Connected apps call log. */
const loggedRegister = (server: McpServer, log: CallLogger | undefined) =>
	((name: string, config: ToolConfig, handler: (...a: unknown[]) => Promise<ToolResult> | ToolResult) =>
		server.registerTool(name, config as never, (async (...a: unknown[]) => {
			const started = performance.now();
			const res = await handler(...a);
			if (log) {
				const args = config.inputSchema ? (a[0] as Record<string, unknown>) : undefined;
				const ok = !res.isError;
				// A destructive tool without confirm only answers with a preview: nothing changed yet.
				const write = !config.annotations?.readOnlyHint && !(config.annotations?.destructiveHint && args?.confirm !== true);
				const text = res.content.map((c) => c.text ?? "").join("\n");
				log({
					name,
					write,
					ok,
					project: typeof args?.project === "string" ? args.project : null,
					service: typeof args?.service === "string" ? args.service : null,
					args,
					result: summarizeResult(text, { ok, write }),
					durationMs: performance.now() - started,
				});
			}
			return res;
		}) as never)) as McpServer["registerTool"];

export function registerSkylineTools(server: McpServer, api: SkylineApi, log?: CallLogger) {
	const tool = loggedRegister(server, log);
	const svc = async (a: ScopeRef) => {
		const r = await resolveScope(api, a, { service: "required" });
		return { ...r, service: r.service! };
	};
	const read = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
	const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
	const destroy = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

	tool("whoami", { description: "The signed-in user and workspace", annotations: read }, () => run(() => whoami(api)));

	tool("list_projects", { description: "Projects of the workspace with their environments", annotations: read }, () =>
		run(async () => (await listProjects(api)).map((p) => ({ id: p.id, name: p.name, description: p.description, environments: p.environments.map((e) => e.name) }))),
	);

	tool(
		"list_services",
		{ description: "Services of an environment with status, source, domains and their HTTPS certificates, volumes and latest deployment", inputSchema: z.object(scope), annotations: read },
		(a) =>
			run(async () => {
				const r = await resolveScope(api, a);
				return { project: r.project.name, environment: r.environment.name, services: await Promise.all(r.services.map((s) => describeService(api, s))) };
			}),
	);

	tool(
		"get_service",
		{ description: "One service: status, source, domains and their HTTPS certificates, volumes, latest deployment and variable names", inputSchema: z.object(serviceScope), annotations: read },
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				return { ...(await describeService(api, service)), variables: Object.keys(await listVariables(api, service)) };
			}),
	);

	tool(
		"list_deployments",
		{ description: "Recent deployments of an app or compose stack, newest first", inputSchema: z.object({ ...serviceScope, limit: z.number().int().min(1).max(100).optional() }), annotations: read },
		(a) => run(async () => listDeployments(api, (await svc(a)).service, a.limit ?? 10)),
	);

	tool(
		"get_logs",
		{
			description: "Build log of a deployment or runtime log of the running service",
			inputSchema: z.object({
				...serviceScope,
				type: z.enum(["build", "deploy"]).default("deploy").describe("build: the deployment's build log; deploy: the running container"),
				deployment_id: z.string().optional().describe("Build log of this deployment instead of the latest"),
				lines: z.number().int().min(1).max(2000).optional(),
				since: z.string().regex(/^\d+[smhd]$/).optional().describe("Runtime logs only, like 15m, 2h or 1d"),
				search: z.string().regex(/^[a-zA-Z0-9 ._-]{1,200}$/).optional().describe("Runtime logs only: keep lines containing this text"),
			}),
			annotations: read,
		},
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				if (a.type === "build") {
					const { deploymentId, deployment, newerQueued, text } = await buildLogs(api, service, { deploymentId: a.deployment_id, lines: a.lines });
					const about = deployment ? ` (${deployment.status}, started ${deployment.createdAt})` : "";
					const newer = newerQueued ? "\nA newer deploy of this service is waiting in the queue; this log is from the one before it." : "";
					return `Build log of deployment ${deploymentId}${about}:${newer}\n${text || "(empty)"}`;
				}
				return (await runtimeLogs(api, service, { lines: a.lines, since: a.since, search: a.search })) || "(no output)";
			}),
	);

	tool(
		"list_variables",
		{
			description: "Variables of a service. Values are masked unless reveal is true",
			inputSchema: z.object({ ...serviceScope, reveal: z.boolean().optional().describe("Show the real values (secrets included)") }),
			annotations: read,
		},
		(a) =>
			run(async () => {
				const vars = await listVariables(api, (await svc(a)).service);
				return a.reveal ? vars : Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v.includes("${{") ? v : mask(v)]));
			}),
	);

	tool(
		"set_variables",
		{
			description: "Set variables on a service; values may reference others like ${{Postgres.DATABASE_URL}} or ${{project.KEY}}. Redeploys unless skip_deploy",
			inputSchema: z.object({ ...serviceScope, variables: z.record(z.string(), z.string()), skip_deploy: z.boolean().optional() }),
			annotations: write,
		},
		(a) => run(async () => setVariables(api, (await svc(a)).service, a.variables, { skipDeploy: a.skip_deploy })),
	);

	tool(
		"delete_variables",
		{ description: "Delete variables from a service. Redeploys unless skip_deploy", inputSchema: z.object({ ...serviceScope, keys: z.array(z.string()).min(1), skip_deploy: z.boolean().optional(), confirm }), annotations: destroy },
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				if (!a.confirm) return preview(`Delete ${a.keys.join(", ")} from ${service.name}${a.skip_deploy ? "" : " and redeploy it"}.`);
				return deleteVariables(api, service, a.keys, { skipDeploy: a.skip_deploy });
			}),
	);

	tool(
		"deploy",
		{
			description: "Deploy a service. fresh: fetch the source again (new commit or image); otherwise rebuild the current source",
			inputSchema: z.object({ ...serviceScope, fresh: z.boolean().optional() }),
			annotations: write,
		},
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				await deployService(api, service, { fresh: a.fresh });
				return `Deploy of ${service.name} queued. Follow it with list_deployments and get_logs type build.`;
			}),
	);

	tool(
		"set_builder",
		{
			description:
				"Choose how an app is built: railpack, dockerfile (its Dockerfile), nixpacks, static, heroku or paketo. A new service that gets an upload with a Dockerfile uses it without this. Redeploys unless skip_deploy",
			inputSchema: z.object({ ...serviceScope, builder: z.enum(BUILDER_NAMES), skip_deploy: z.boolean().optional() }),
			annotations: write,
		},
		(a) => run(async () => setBuilder(api, (await svc(a)).service, a.builder, { skipDeploy: a.skip_deploy })),
	);

	tool("start_service", { description: "Start a stopped service, deploying the changes that arrived while it was stopped", inputSchema: z.object(serviceScope), annotations: write }, (a) =>
		run(async () => {
			const { service } = await svc(a);
			await startService(api, service);
			return service.status === "stopped" ? `${service.name} is starting. If something changed while it was stopped, it deploys first: follow it with list_deployments.` : `${service.name} started`;
		}),
	);

	tool("stop_service", { description: "Stop a service to free its resources. Nothing is deleted; pushes and settings changes wait until start_service", inputSchema: z.object({ ...serviceScope, confirm }), annotations: destroy }, (a) =>
		run(async () => {
			const { service } = await svc(a);
			if (!a.confirm) return preview(`Stop ${service.name}: it goes offline until it is started again. Its deployment, variables and volumes are kept.`, false);
			await stopService(api, service);
			return `${service.name} stopped`;
		}),
	);

	tool("remove_service", { description: "Delete a service with its deployments and domains", inputSchema: z.object({ ...serviceScope, confirm }), annotations: destroy }, (a) =>
		run(async () => {
			const { service, project, environment } = await svc(a);
			if (!a.confirm) return preview(`Delete ${service.name} (${service.type}) from ${project.name}/${environment.name}, with its deployments and domains. Volumes are kept.`);
			await removeService(api, service);
			return `${service.name} deleted`;
		}),
	);

	tool(
		"create_project",
		{ description: "Create a project; it starts with a production environment", inputSchema: z.object({ name: z.string().min(1), description: z.string().optional() }), annotations: write },
		(a) => run(() => createProject(api, a.name, a.description)),
	);

	tool(
		"create_environment",
		{
			description: "Create an environment, empty or as a copy of another one with its services",
			inputSchema: z.object({ project: scope.project, name: z.string().min(1), copy_from: z.string().optional().describe("Environment to copy") }),
			annotations: write,
		},
		(a) =>
			run(async () => {
				const project = findProject(await listProjects(api), a.project);
				return createEnvironment(api, project, a.name, a.copy_from ? findEnvironment(project, a.copy_from) : undefined);
			}),
	);

	tool(
		"create_service",
		{
			description: "Create an app from a Docker image or a Git repository (owner/repo or a URL) and deploy it",
			inputSchema: z.object({
				...scope,
				name: z.string().optional(),
				image: z.string().optional().describe("Docker image, like nginx:1.29"),
				repo: z.string().optional().describe("owner/repo on GitHub or a Git URL"),
				branch: z.string().optional(),
				builder: z.enum(BUILDER_NAMES).optional().describe("How to build the repository or later uploads; railpack by default"),
				deploy: z.boolean().optional().describe("Deploy right away (default true)"),
			}),
			annotations: write,
		},
		(a) =>
			run(async () => {
				const { environment } = await resolveScope(api, a);
				return createService(api, environment, a);
			}),
	);

	tool(
		"add_database",
		{
			description: "Add a database and deploy it; other services connect with ${{<name>.DATABASE_URL}}",
			inputSchema: z.object({ ...scope, type: z.enum(Object.keys(DATABASE_IMAGES) as [keyof typeof DATABASE_IMAGES]), name: z.string().optional() }),
			annotations: write,
		},
		(a) =>
			run(async () => {
				const { environment } = await resolveScope(api, a);
				return addDatabase(api, environment, a.type, { name: a.name });
			}),
	);

	tool(
		"search_templates",
		{ description: "Search the template catalog (compose stacks)", inputSchema: z.object({ query: z.string().optional() }), annotations: read },
		(a) => run(async () => (await searchTemplates(api, a.query)).slice(0, 30)),
	);

	tool(
		"deploy_template",
		{ description: "Deploy a template from the catalog as a compose stack", inputSchema: z.object({ ...scope, template_id: z.string() }), annotations: write },
		(a) =>
			run(async () => {
				const { environment } = await resolveScope(api, a);
				return deployTemplate(api, environment, a.template_id);
			}),
	);

	tool(
		"generate_domain",
		{
			description:
				"Give a service a public URL: a generated domain, or `domain` for a custom one. The HTTPS certificate usually takes a few seconds: until get_service shows it as valid, browsers show a security warning",
			inputSchema: z.object({
				...serviceScope,
				domain: z.string().optional().describe("Custom domain; its DNS must point to Skyline"),
				port: z.number().int().min(1).max(65535).optional().describe("Port the service listens on"),
				compose_service: z.string().optional().describe("For compose stacks: the container that receives the traffic"),
			}),
			annotations: write,
		},
		(a) => run(async () => addDomain(api, (await svc(a)).service, { host: a.domain, port: a.port, serviceName: a.compose_service })),
	);

	tool(
		"delete_domain",
		{ description: "Remove a domain from a service", inputSchema: z.object({ ...serviceScope, domain: z.string().describe("The host, like app.example.com"), confirm }), annotations: destroy },
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				const d = service.domains.find((x) => x.host === a.domain || x.domainId === a.domain);
				if (!d) throw new OpsError(`${service.name} has no domain ${a.domain}. Domains: ${service.domains.map((x) => x.host).join(", ") || "none"}`);
				if (!a.confirm) return preview(`Remove ${d.host} from ${service.name}; the URL stops working.`);
				await removeDomain(api, d.domainId);
				return `${d.host} removed`;
			}),
	);

	tool(
		"create_volume",
		{ description: "Attach a persistent volume to a service and redeploy it", inputSchema: z.object({ ...serviceScope, mount_path: z.string(), name: z.string().optional() }), annotations: write },
		(a) => run(async () => addVolume(api, (await svc(a)).service, a.mount_path, a.name)),
	);

	tool(
		"remove_volume",
		{ description: "Detach and delete a volume's mount from a service", inputSchema: z.object({ ...serviceScope, volume: z.string().describe("Volume name or mount path"), confirm }), annotations: destroy },
		(a) =>
			run(async () => {
				const { service } = await svc(a);
				const v = service.volumes.find((x) => x.volumeName === a.volume || x.mountPath === a.volume || x.mountId === a.volume);
				if (!v) throw new OpsError(`${service.name} has no volume ${a.volume}`);
				if (!a.confirm) return preview(`Remove the volume ${v.volumeName} (${v.mountPath}) from ${service.name}.`);
				await removeVolume(api, v.mountId);
				return `${v.volumeName} removed from ${service.name}; redeploy it to apply`;
			}),
	);
}
