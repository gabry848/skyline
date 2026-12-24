import { spawn } from "node:child_process";
import { basename, resolve } from "node:path";
import {
	addDatabase,
	addDomain,
	addVolume,
	BUILDER_NAMES,
	BUILDERS,
	builderName,
	buildLogs,
	type CertificateStatus,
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
	findService,
	listDeployments,
	listProjects,
	listServices,
	listVariables,
	OpsError,
	type Project,
	parseBuilder,
	pendingDeploy,
	removeService,
	removeVolume,
	resolveScope,
	restartService,
	runtimeLogs,
	type Service,
	type SkylineApi,
	searchTemplates,
	setVariables,
	startService,
	stopService,
	whoami,
} from "@skyline/server/skyline/ops";
import type { Command } from "commander";
import { accessToken, oauthLogin, openBrowser, renewedAccessToken } from "./auth";
import { type Config, findLink, hostOf, type Link, normalizeHost, readConfig, type ScopeFlags, scopeFor, updateConfig } from "./config";
import { discover, httpApi } from "./http";
import { type Agent, installMcp, runMcpProxy } from "./mcp";
import { ago, bold, choose, confirm, dim, green, info, type Out, print, red, table, yellow } from "./output";
import { zipDirectory } from "./zip";

type Opts = Record<string, unknown> & ScopeFlags & { json?: boolean; yes?: boolean };

const outOf = (cmd: Command): Out => {
	const o = cmd.optsWithGlobals<Opts>();
	return { json: !!o.json, yes: !!o.yes };
};

const session = () => {
	const config = readConfig();
	const host = hostOf(config);
	if (!host) throw new OpsError("Not logged in. Run `skyline login --host https://your-skyline`");
	return { config, host, api: httpApi(host, () => accessToken(), fetch, (stale) => renewedAccessToken(stale)) };
};

const scopeOf = (cmd: Command, config: Config) => {
	const o = cmd.optsWithGlobals<Opts>();
	const ref = scopeFor(config, process.cwd(), { project: o.project, environment: o.environment, service: o.service });
	if (!ref.project) throw new OpsError("This directory is not linked. Run `skyline link`, or pass -p <project>");
	return ref;
};

/**
 * `none` ignores the linked service (environment-level commands). A linked service that no longer
 * exists is dropped with a warning instead of failing commands that do not need it.
 */
const resolved = async (cmd: Command, need: "required" | "optional" | "none" = "optional") => {
	const s = session();
	const ref = scopeOf(cmd, s.config);
	const o = cmd.optsWithGlobals<Opts>();
	const fromLink = !o.service && !process.env.SKYLINE_SERVICE;
	if (need === "none" && fromLink) ref.service = undefined;
	try {
		return { ...s, ...(await resolveScope(s.api, ref, { service: need === "none" ? "optional" : need })) };
	} catch (e) {
		if (!(e instanceof OpsError) || !fromLink || !ref.service || !e.message.startsWith("No service")) throw e;
		if (need === "required") throw new OpsError("The linked service no longer exists. Pick another with `skyline service link`, or pass -s");
		info(yellow("The linked service no longer exists; run `skyline service link` to pick another"));
		return { ...s, ...(await resolveScope(s.api, { ...ref, service: undefined }, { service: "optional" })) };
	}
};

const withService = async (cmd: Command) => {
	const r = await resolved(cmd, "required");
	return { ...r, service: r.service! };
};

const statusColor = (s: string) => (s === "done" || s === "running" ? green(s) : s === "error" ? red(s) : yellow(s));

const certificateState = (c: CertificateStatus) =>
	c.status === "valid" ? dim(`certificate valid until ${c.validTo.slice(0, 10)}`) : (c.status === "failed" ? red : yellow)(`certificate ${c.status}`);

const scopeOptions = (c: Command, service = true) => {
	c.option("-p, --project <project>", "project name or ID").option("-e, --environment <environment>", "environment name or ID");
	if (service) c.option("-s, --service <service>", "service name or ID");
	return c;
};

const saveLink = (dir: string, link: Link) =>
	updateConfig((c) => {
		c.links = { ...(c.links ?? {}), [resolve(dir)]: link };
	});

const linkOf = (project: Project, environment: { id: string; name: string }, service?: Service): Link => ({
	projectId: project.id,
	projectName: project.name,
	environmentId: environment.id,
	environmentName: environment.name,
	...(service ? { serviceId: service.id, serviceName: service.name } : {}),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const readStdin = async () => {
	let data = "";
	for await (const chunk of process.stdin) data += chunk;
	return data.trim();
};

/** Prints a deployment's build log as it grows; resolves with its final status. */
const followBuild = async (api: SkylineApi, service: Service, out: Out, opts: { before?: Set<string>; deploymentId?: string } = {}) => {
	let deploymentId = opts.deploymentId;
	for (let i = 0; !deploymentId && i < 60; i++) {
		const latest = (await listDeployments(api, service, 1))[0];
		if (latest && !opts.before?.has(latest.id)) deploymentId = latest.id;
		else await sleep(2000);
	}
	if (!deploymentId) throw new OpsError("The deployment did not start within two minutes; check the queue in the panel");
	let printed = 0;
	for (;;) {
		const { text } = await buildLogs(api, service, { deploymentId, lines: 10000 });
		const lines = text.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();
		for (const line of lines.slice(printed)) print(out, line, { type: "log", deploymentId, line });
		printed = Math.max(printed, lines.length);
		const d = (await listDeployments(api, service, 20)).find((x) => x.id === deploymentId);
		if (d && d.status !== "running" && d.status !== "queued") return { deploymentId, status: d.status, error: d.errorMessage };
		await sleep(2000);
	}
};

export function registerCommands(program: Command) {
	program
		.command("login")
		.description("Log in to a Skyline panel (browser, device code, or an API token)")
		.option("--host <url>", "panel URL, like https://skyline.example.com")
		.option("--token <token>", "use an API token (Account › Tokens) instead of the browser; - reads it from stdin")
		.option("-b, --browserless", "log in with a code, without opening a browser")
		.action(async (o: { host?: string; token?: string; browserless?: boolean }, cmd: Command) => {
			const out = outOf(cmd);
			const config = readConfig();
			const raw = o.host ?? process.env.SKYLINE_HOST ?? config.host;
			if (!raw) throw new OpsError("Pass the panel URL: skyline login --host https://your-skyline");
			const host = normalizeHost(raw);
			const d = await discover(host);
			const given = o.token === "-" ? await readStdin() : o.token?.trim();
			if (o.token !== undefined && !given) throw new OpsError("The token is empty");
			const auth = given ? ({ type: "token", token: given } as const) : await oauthLogin(d, { browserless: o.browserless }, info);
			const token = auth.type === "token" ? auth.token : auth.accessToken;
			const me = await whoami(httpApi(host, async () => token)).catch((e) => {
				throw new OpsError(
					auth.type === "oauth"
						? `Auth0 accepted the login, but Skyline did not (${e instanceof Error ? e.message : e}). The Auth0 email must belong to a Skyline user.`
						: `Skyline refused the token: ${e instanceof Error ? e.message : e}`,
				);
			});
			updateConfig((c) => {
				c.host = host;
				c.auth = auth;
			});
			print(out, `Logged in to ${host} as ${bold(me.email)}${me.workspace ? ` (${me.workspace.name})` : ""}`, { host, ...me });
		});

	program
		.command("logout")
		.description("Forget the stored credentials")
		.action((_o, cmd: Command) => {
			updateConfig((c) => {
				delete c.auth;
			});
			print(outOf(cmd), "Logged out", { loggedOut: true });
		});

	program
		.command("whoami")
		.description("Show the logged-in user")
		.action(async (_o, cmd: Command) => {
			const { api, host } = session();
			const me = await whoami(api);
			print(outOf(cmd), `${bold(me.email)}${me.name ? ` (${me.name})` : ""} · ${me.workspace?.name ?? "no workspace"} · ${host}`, { host, ...me });
		});

	program
		.command("list")
		.description("List the projects of the workspace")
		.action(async (_o, cmd: Command) => {
			const { api } = session();
			const projects = await listProjects(api);
			print(
				outOf(cmd),
				() => (projects.length ? table([[dim("PROJECT"), dim("ENVIRONMENTS"), dim("ID")], ...projects.map((p) => [p.name, p.environments.map((e) => e.name).join(", "), p.id])]) : console.log("No projects yet. Create one with `skyline init <name>`")),
				projects,
			);
		});

	program
		.command("init")
		.argument("<name>", "project name")
		.description("Create a project and link this directory to it")
		.action(async (name: string, _o, cmd: Command) => {
			const { api } = session();
			const created = await createProject(api, name);
			const project = findProject(await listProjects(api), created.id);
			const environment = findEnvironment(project);
			saveLink(process.cwd(), linkOf(project, environment));
			print(outOf(cmd), `Created ${bold(project.name)} and linked ${process.cwd()} (${environment.name})`, { project, environment });
		});

	scopeOptions(program.command("link"))
		.description("Link this directory to a project, environment and service")
		.action(async (o: Opts, cmd: Command) => {
			const { api, config } = session();
			const projects = await listProjects(api);
			// `link -s web` (or -e) in a linked directory keeps the linked project and environment.
			const current = o.project ? undefined : findLink(config, process.cwd())?.link;
			const keep = !!current && !!(o.service || o.environment);
			const projectRef = o.project ?? (keep ? current?.projectId : undefined);
			const project = projectRef ? findProject(projects, projectRef) : await choose("project", projects, (p) => p.name);
			const envRef = o.environment ?? (keep ? current?.environmentId : undefined);
			const environment = envRef ? findEnvironment(project, envRef) : project.environments.length > 1 && process.stdin.isTTY ? await choose("environment", project.environments, (e) => e.name) : findEnvironment(project);
			const services = await listServices(api, environment.id);
			let service: Service | undefined;
			if (o.service) service = findService(services, o.service, `${project.name}/${environment.name}`);
			else if (services.length && process.stdin.isTTY) {
				const none = { name: "(no service)" } as Service;
				const pick = await choose("service", [none, ...services], (s) => s.name);
				service = pick === none ? undefined : pick;
			}
			saveLink(process.cwd(), linkOf(project, environment, service));
			print(outOf(cmd), `Linked ${process.cwd()} to ${bold(project.name)}/${environment.name}${service ? `/${service.name}` : ""}`, linkOf(project, environment, service));
		});

	program
		.command("unlink")
		.description("Remove the link of this directory")
		.action((_o, cmd: Command) => {
			const found = findLink(readConfig(), process.cwd());
			if (!found) throw new OpsError("This directory is not linked");
			updateConfig((c) => {
				delete c.links?.[found.path];
			});
			print(outOf(cmd), `Unlinked ${found.path}`, { unlinked: found.path });
		});

	scopeOptions(program.command("status"))
		.description("Show the linked project, environment and its services")
		.action(async (_o, cmd: Command) => {
			const r = await resolved(cmd);
			const services = await Promise.all(r.services.map((s) => describeService(r.api, s)));
			print(
				outOf(cmd),
				() => {
					console.log(`${bold(r.project.name)} / ${r.environment.name}${r.service ? ` / ${bold(r.service.name)}` : ""}  ${dim(r.host)}`);
					if (!services.length) return console.log(dim("No services yet. Add one with `skyline add`"));
					const urlOf = (s: (typeof services)[number], i: number) => {
						const certificate = s.certificates?.find((c) => c.host === r.services[i]!.domains[0]?.host);
						return `${s.domains[0] ?? ""}${certificate ? `  ${certificateState(certificate)}` : ""}`;
					};
					table([
						[dim("SERVICE"), dim("TYPE"), dim("STATUS"), dim("URL")],
						...services.map((s, i) => [`${s.id === r.service?.id ? "› " : "  "}${s.name}`, s.kind, statusColor(s.status), urlOf(s, i)]),
					]);
					for (const c of services.flatMap((s) => s.certificates ?? [])) if (c.status !== "valid") console.log(`\n${c.host}  ${certificateState(c)}: ${c.reason}`);
				},
				{ project: r.project, environment: r.environment, service: services.find((s) => s.id === r.service?.id) ?? null, services },
			);
		});

	scopeOptions(program.command("open"))
		.description("Open the project (or the service) in the panel")
		.option("--print", "print the URL instead of opening it")
		.action(async (o: Opts & { print?: boolean }, cmd: Command) => {
			const r = await resolved(cmd);
			const path = r.service ? `/project/${r.project.id}/service/${r.service.type}/${r.service.id}/deployments` : `/project/${r.project.id}`;
			const url = `${r.host}${path}?environmentId=${r.environment.id}`;
			if (!o.print) openBrowser(url);
			print(outOf(cmd), url, { url });
		});

	scopeOptions(program.command("up"))
		.argument("[path]", "directory to deploy", ".")
		.description("Upload a directory and deploy it to the linked service")
		.option("-d, --detach", "do not follow the build")
		.option("--new", "create a new service for this directory")
		.option("--builder <builder>", `${BUILDER_NAMES.join(", ")}; a new service uses the Dockerfile if there is one, otherwise railpack`)
		.action(async (path: string, o: Opts & { detach?: boolean; new?: boolean; builder?: string }, cmd: Command) => {
			const out = outOf(cmd);
			const root = resolve(path);
			const builder = o.builder ? parseBuilder(o.builder) : undefined;
			const r = await resolved(cmd);
			let service = r.service;
			if (service && service.type !== "application") throw new OpsError(`${service.name} is a ${service.type}; \`skyline up\` deploys apps`);
			if (!service) {
				const apps = r.services.filter((s) => s.type === "application");
				if (o.new || !apps.length) {
					const created = await createService(r.api, r.environment, { name: basename(root) });
					service = (await listServices(r.api, r.environment.id)).find((s) => s.id === created.id)!;
					info(`Created ${service.name}`);
					if (!findLink(readConfig(), process.cwd())?.link.serviceId) saveLink(process.cwd(), linkOf(r.project, r.environment, service));
				} else service = await choose("service", apps, (s) => s.name);
			}
			const { files, bytes, zip } = zipDirectory(root);
			info(`Uploading ${files.length} files (${(bytes / 1024 / 1024).toFixed(1)} MB) to ${service.name}…`);
			const before = new Set((await listDeployments(r.api, service, 50)).map((d) => d.id));
			const form = new FormData();
			form.append("applicationId", service.id);
			if (builder) form.append("buildType", BUILDERS[builder]);
			form.append("zip", new Blob([zip], { type: "application/zip" }), `${basename(root) || "app"}.zip`);
			// Panels without builder detection answer `true`.
			const sent = (await r.api.upload("application.dropDeployment", form)) as { buildType?: string; dockerfileDetected?: boolean } | true;
			if (typeof sent === "object" && sent.buildType) {
				if (sent.dockerfileDetected) info("Found a Dockerfile: building with it (--builder picks another builder)");
				else if (!builder && files.includes("Dockerfile") && sent.buildType !== "dockerfile")
					info(yellow(`${service.name} builds with ${builderName(sent.buildType)}, not with the Dockerfile; use it with --builder dockerfile`));
			}
			const url = `${r.host}/project/${r.project.id}/service/application/${service.id}/deployments?environmentId=${r.environment.id}`;
			if (o.detach) return print(out, `Deploy queued: ${url}`, { type: "result", status: "queued", service: service.name, url });
			const result = await followBuild(r.api, service, out, { before });
			print(out, result.status === "done" ? green(`Deployed ${service.name}`) : red(`Deploy ${result.status}${result.error ? `: ${result.error}` : ""}`), { type: "result", ...result, url });
			if (result.status !== "done") process.exitCode = 1;
		});

	scopeOptions(program.command("redeploy"))
		.description("Deploy the service again")
		.option("--fresh", "fetch the source again (new commit or image) instead of rebuilding")
		.option("-f, --follow", "follow the build log")
		.action(async (o: Opts & { fresh?: boolean; follow?: boolean }, cmd: Command) => {
			const out = outOf(cmd);
			const { api, service } = await withService(cmd);
			const before = new Set((await listDeployments(api, service, 50)).map((d) => d.id));
			await deployService(api, service, { fresh: o.fresh });
			if (!o.follow || (service.type !== "application" && service.type !== "compose")) return print(out, `Deploy of ${service.name} queued`, { queued: true, service: service.name });
			const result = await followBuild(api, service, out, { before });
			print(out, result.status === "done" ? green(`Deployed ${service.name}`) : red(`Deploy ${result.status}`), { type: "result", ...result });
			if (result.status !== "done") process.exitCode = 1;
		});

	scopeOptions(program.command("restart"))
		.description("Restart the service without rebuilding")
		.action(async (_o, cmd: Command) => {
			const { api, service } = await withService(cmd);
			await restartService(api, service);
			print(outOf(cmd), `Restarted ${service.name}`, { restarted: service.name });
		});

	scopeOptions(program.command("down"))
		.description("Stop the service; it stays offline, with its data, until started or redeployed")
		.action(async (_o, cmd: Command) => {
			const out = outOf(cmd);
			const { api, service } = await withService(cmd);
			await confirm(out, `Stop ${service.name}?`);
			await stopService(api, service);
			print(out, `Stopped ${service.name}`, { stopped: service.name });
		});

	scopeOptions(program.command("start"))
		.description("Start a stopped service, deploying the changes that arrived while it was stopped")
		.action(async (_o, cmd: Command) => {
			const { api, service } = await withService(cmd);
			await startService(api, service);
			print(outOf(cmd), `Started ${service.name}`, { started: service.name });
		});

	scopeOptions(program.command("logs"))
		.description("Show the runtime log, or the build log with -b")
		.option("-b, --build", "build log of the latest deployment")
		.option("--deployment <id>", "build log of this deployment")
		.option("-n, --lines <n>", "number of lines", "100")
		.option("--since <time>", "runtime log since 15m, 2h, 1d")
		.option("--filter <text>", "runtime log lines containing this text")
		.option("-f, --follow", "keep printing new lines")
		.action(async (o: Opts & { build?: boolean; deployment?: string; lines: string; since?: string; filter?: string; follow?: boolean }, cmd: Command) => {
			const out = outOf(cmd);
			const { api, service } = await withService(cmd);
			const lines = Math.max(1, Math.min(10000, Number(o.lines) || 100));
			if (o.build || o.deployment) {
				if (o.follow) {
					const recent = o.deployment ? [] : await listDeployments(api, service, 50);
					const waitForNew = !o.deployment && (!recent.length || (await pendingDeploy(api, service)));
					if (waitForNew) info(dim(recent.length ? `A newer deploy of ${service.name} is queued; waiting for it to start…` : `Waiting for the first deployment of ${service.name}…`));
					const result = await followBuild(api, service, out, { deploymentId: o.deployment, before: waitForNew ? new Set(recent.map((d) => d.id)) : undefined });
					return print(out, dim(`Deployment ${result.status}`), { type: "result", ...result });
				}
				const logs = await buildLogs(api, service, { deploymentId: o.deployment, lines }).catch((e: unknown) => {
					const waitable = !o.deployment && !service.lastDeployment && (service.type === "application" || service.type === "compose");
					throw e instanceof OpsError && waitable ? new OpsError(`${e.message}. \`skyline logs -b -f\` waits for it`) : e;
				});
				const { deploymentId, deployment, newerQueued, text } = logs;
				if (deployment && !out.json)
					info(dim(`Deployment ${deployment.id} · ${deployment.status} · ${ago(deployment.createdAt)}`) + (newerQueued ? yellow(" · a newer deploy is queued; `skyline logs -b -f` follows it") : ""));
				return print(out, text || dim("(empty)"), { deploymentId, status: deployment?.status, newerQueued, lines: text.split("\n") });
			}
			const read = () => runtimeLogs(api, service, { lines, since: o.since, search: o.filter });
			const first = (await read()).split("\n").filter(Boolean);
			if (!o.follow) return print(out, first.join("\n") || dim("(no output)"), { lines: first });
			const seen = new Set(first);
			for (const l of first) print(out, l, { line: l });
			for (;;) {
				await sleep(2000);
				for (const l of (await read()).split("\n").filter(Boolean)) {
					if (seen.has(l)) continue;
					seen.add(l);
					print(out, l, { line: l });
				}
				if (seen.size > 20_000) for (const l of [...seen].slice(0, 10_000)) seen.delete(l);
			}
		});

	const vars = scopeOptions(program.command("variables")).alias("variable").alias("vars").description("List, set or delete the service's variables");
	scopeOptions(vars.command("list", { isDefault: true }))
		.description("List variables (values masked unless --reveal)")
		.option("--kv", "print KEY=value lines")
		.option("--reveal", "show the values")
		.action(async (o: Opts & { kv?: boolean; reveal?: boolean }, cmd: Command) => {
			const { api, service } = await withService(cmd);
			const all = await listVariables(api, service);
			const shown = o.reveal || o.kv ? all : Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.includes("${{") ? v : v ? "••••••" : ""]));
			print(
				outOf(cmd),
				() => {
					const entries = Object.entries(shown);
					if (!entries.length) return console.log(dim(`${service.name} has no variables`));
					if (o.kv) for (const [k, v] of entries) console.log(`${k}=${v}`);
					else table(entries.map(([k, v]) => [bold(k), v]));
				},
				shown,
			);
		});
	scopeOptions(vars.command("set"))
		.argument("<pairs...>", "KEY=value")
		.option("--skip-deploys", "do not redeploy")
		.description("Set variables and redeploy")
		.action(async (pairs: string[], o: Opts & { skipDeploys?: boolean }, cmd: Command) => {
			const values: Record<string, string> = {};
			for (const p of pairs) {
				const i = p.indexOf("=");
				if (i < 1) throw new OpsError(`Expected KEY=value, got ${p}`);
				values[p.slice(0, i)] = p.slice(i + 1);
			}
			const { api, service } = await withService(cmd);
			const r = await setVariables(api, service, values, { skipDeploy: o.skipDeploys });
			print(outOf(cmd), `Set ${r.set.join(", ")} on ${service.name}${r.deployed ? "; redeploying" : ""}`, r);
		});
	scopeOptions(vars.command("delete"))
		.argument("<keys...>")
		.option("--skip-deploys", "do not redeploy")
		.description("Delete variables and redeploy")
		.action(async (keys: string[], o: Opts & { skipDeploys?: boolean }, cmd: Command) => {
			const out = outOf(cmd);
			const { api, service } = await withService(cmd);
			await confirm(out, `Delete ${keys.join(", ")} from ${service.name}?`);
			const r = await deleteVariables(api, service, keys, { skipDeploy: o.skipDeploys });
			print(out, `Deleted ${r.deleted.join(", ")} from ${service.name}${r.deployed ? "; redeploying" : ""}`, r);
		});

	scopeOptions(program.command("domain"))
		.argument("[host]", "custom domain; omit for a generated one")
		.option("--port <port>", "port the service listens on")
		.option("--service-name <name>", "compose stacks: the container that receives the traffic")
		.description("Give the service a public URL")
		.action(async (host: string | undefined, o: Opts & { port?: string; serviceName?: string }, cmd: Command) => {
			const { api, service } = await withService(cmd);
			const r = await addDomain(api, service, { host, port: o.port ? Number(o.port) : undefined, serviceName: o.serviceName });
			const waiting = r.certificate && r.certificate.status !== "valid" ? `\n${dim("Its HTTPS certificate is not ready yet: `skyline status` tells when it is")}` : "";
			print(outOf(cmd), `${service.name} is reachable at ${bold(r.url)}${host ? dim(" (point its DNS to this server)") : ""}${waiting}`, r);
		});

	scopeOptions(program.command("add"), false)
		.description("Add a database, an image or a repository to the environment")
		.option("-d, --database <type>", `database: ${Object.keys(DATABASE_IMAGES).join(", ")}`)
		.option("-i, --image <image>", "Docker image")
		.option("-r, --repo <repo>", "owner/repo on GitHub or a Git URL")
		.option("-b, --branch <branch>", "branch for --repo")
		.option("--builder <builder>", `how to build --repo: ${BUILDER_NAMES.join(", ")} (default railpack)`)
		.option("-n, --name <name>", "service name")
		.action(async (o: Opts & { database?: string; image?: string; repo?: string; branch?: string; builder?: string; name?: string }, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const picked = [o.database, o.image, o.repo].filter(Boolean).length;
			if (picked !== 1) throw new OpsError("Pass one of -d <database>, -i <image> or -r <repo>");
			if (o.builder && !o.repo) throw new OpsError("--builder goes with --repo; for a directory, pass it to `skyline up`");
			let created: { id: string; name: string; type: string; deployed: boolean };
			if (o.database) {
				if (!(o.database in DATABASE_IMAGES)) throw new OpsError(`Unknown database ${o.database}; use ${Object.keys(DATABASE_IMAGES).join(", ")}`);
				created = await addDatabase(r.api, r.environment, o.database as keyof typeof DATABASE_IMAGES, { name: o.name });
			} else created = await createService(r.api, r.environment, { name: o.name, image: o.image, repo: o.repo, branch: o.branch, builder: o.builder ? parseBuilder(o.builder) : undefined });
			print(outOf(cmd), `Added ${bold(created.name)} to ${r.project.name}/${r.environment.name}${created.deployed ? "; deploying" : ""}`, created);
		});

	const svc = program.command("service").description("Manage the services of the environment");
	scopeOptions(svc.command("list", { isDefault: true }), false)
		.description("List services")
		.action(async (_o, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const rows = await Promise.all(r.services.map((s) => describeService(r.api, s)));
			print(outOf(cmd), () => (rows.length ? table([[dim("SERVICE"), dim("TYPE"), dim("STATUS"), dim("ID")], ...rows.map((s) => [s.name, s.kind, statusColor(s.status), s.id])]) : console.log(dim("No services"))), rows);
		});
	scopeOptions(svc.command("link"), false)
		.argument("[service]", "service name or ID")
		.description("Link this directory to a service")
		.action(async (name: string | undefined, _o, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const service = name ? findService(r.services, name, `${r.project.name}/${r.environment.name}`) : await choose("service", r.services, (s) => s.name);
			saveLink(process.cwd(), linkOf(r.project, r.environment, service));
			print(outOf(cmd), `Linked ${process.cwd()} to ${service.name}`, linkOf(r.project, r.environment, service));
		});
	scopeOptions(svc.command("delete"), false)
		.argument("[service]", "service name or ID")
		.description("Delete a service with its deployments and domains")
		.action(async (name: string | undefined, _o, cmd: Command) => {
			const out = outOf(cmd);
			const r = await resolved(cmd, "none");
			const ref = name ?? scopeOf(cmd, r.config).service;
			if (!ref) throw new OpsError("Name the service to delete");
			const service = findService(r.services, ref, `${r.project.name}/${r.environment.name}`);
			await confirm(out, `Delete ${service.name} (${service.type}) from ${r.project.name}/${r.environment.name}?`);
			await removeService(r.api, service);
			updateConfig((c) => {
				for (const l of Object.values(c.links ?? {})) {
					if (l.serviceId === service.id) {
						delete l.serviceId;
						delete l.serviceName;
					}
				}
			});
			print(out, `Deleted ${service.name}`, { deleted: service.name });
		});

	const env = program.command("environment").alias("env").description("Manage the project's environments");
	scopeOptions(env.command("list", { isDefault: true }), false)
		.description("List environments")
		.action(async (_o, cmd: Command) => {
			const r = await resolved(cmd, "none");
			print(outOf(cmd), () => table(r.project.environments.map((e) => [`${e.id === r.environment.id ? "› " : "  "}${e.name}`, dim(e.id)])), r.project.environments);
		});
	scopeOptions(env.command("new"), false)
		.argument("<name>")
		.option("--copy-from <environment>", "copy the services of this environment")
		.description("Create an environment")
		.action(async (name: string, o: Opts & { copyFrom?: string }, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const created = await createEnvironment(r.api, r.project, name, o.copyFrom ? findEnvironment(r.project, o.copyFrom) : undefined);
			print(outOf(cmd), `Created ${bold(created.name)} in ${r.project.name}`, created);
		});
	scopeOptions(env.command("link"), false)
		.argument("[environment]")
		.description("Link this directory to an environment")
		.action(async (name: string | undefined, _o, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const environment = name ? findEnvironment(r.project, name) : await choose("environment", r.project.environments, (e) => e.name);
			saveLink(process.cwd(), linkOf(r.project, environment));
			print(outOf(cmd), `Linked ${process.cwd()} to ${r.project.name}/${environment.name}`, linkOf(r.project, environment));
		});
	scopeOptions(env.command("delete"), false)
		.argument("<environment>")
		.description("Delete an environment and its services")
		.action(async (name: string, _o, cmd: Command) => {
			const out = outOf(cmd);
			const r = await resolved(cmd, "none");
			const environment = findEnvironment(r.project, name);
			await confirm(out, `Delete ${r.project.name}/${environment.name} and all its services?`);
			await r.api.mutate("environment.remove", { environmentId: environment.id });
			print(out, `Deleted ${environment.name}`, { deleted: environment.name });
		});

	const vol = program.command("volume").description("Manage volumes");
	scopeOptions(vol.command("list", { isDefault: true }))
		.description("List volumes of the service, or of the environment")
		.action(async (_o, cmd: Command) => {
			const r = await resolved(cmd);
			const rows = (r.service ? [r.service] : r.services).flatMap((s) => s.volumes.map((v) => ({ service: s.name, name: v.volumeName, mountPath: v.mountPath, id: v.mountId })));
			print(outOf(cmd), () => (rows.length ? table([[dim("SERVICE"), dim("VOLUME"), dim("MOUNT")], ...rows.map((v) => [v.service, v.name ?? "", v.mountPath])]) : console.log(dim("No volumes"))), rows);
		});
	scopeOptions(vol.command("add"))
		.requiredOption("-m, --mount-path <path>", "where the volume is mounted, like /data")
		.option("--name <name>", "volume name")
		.description("Attach a volume to the service and redeploy it")
		.action(async (o: Opts & { mountPath: string; name?: string }, cmd: Command) => {
			const { api, service } = await withService(cmd);
			const r = await addVolume(api, service, o.mountPath, o.name);
			print(outOf(cmd), `Attached ${r.volumeName} at ${r.mountPath} to ${service.name}; redeploying`, r);
		});
	scopeOptions(vol.command("delete"))
		.argument("<volume>", "volume name or mount path")
		.description("Detach a volume from the service")
		.action(async (ref: string, _o, cmd: Command) => {
			const out = outOf(cmd);
			const { api, service } = await withService(cmd);
			const v = service.volumes.find((x) => x.volumeName === ref || x.mountPath === ref || x.mountId === ref);
			if (!v) throw new OpsError(`${service.name} has no volume ${ref}`);
			await confirm(out, `Remove ${v.volumeName} (${v.mountPath}) from ${service.name}?`);
			await removeVolume(api, v.mountId);
			print(out, `Removed ${v.volumeName}; redeploy ${service.name} to apply`, { removed: v.volumeName });
		});

	const serviceEnv = async (cmd: Command) => {
		const { api, service } = await withService(cmd);
		if (service.type !== "application" && service.type !== "compose") throw new OpsError(`${service.name} is a database; run commands with the variables of the app that uses it`);
		return { service, vars: await api.query<Record<string, string>>("rw.resolvedVariables", { type: service.type, id: service.id }) };
	};

	scopeOptions(program.command("run"))
		.argument("<command...>")
		.passThroughOptions()
		.description("Run a local command with the service's variables")
		.action(async (command: string[], _o, cmd: Command) => {
			const { vars } = await serviceEnv(cmd);
			const child = spawn(command[0]!, command.slice(1), { stdio: "inherit", env: { ...process.env, ...vars } });
			await new Promise<void>((done) => {
				child.on("error", (e) => {
					info(red(`Cannot run ${command[0]}: ${e.message}`));
					process.exitCode = 127;
					done();
				});
				child.on("exit", (code, signal) => {
					process.exitCode = code ?? (signal ? 1 : 0);
					done();
				});
			});
		});

	scopeOptions(program.command("shell"))
		.description("Open a local shell with the service's variables")
		.action(async (_o, cmd: Command) => {
			const { service, vars } = await serviceEnv(cmd);
			info(dim(`Shell with the variables of ${service.name}; exit to leave`));
			const child = spawn(process.env.SHELL || "/bin/sh", [], { stdio: "inherit", env: { ...process.env, ...vars, SKYLINE_SHELL: service.name } });
			await new Promise<void>((done) =>
				child.on("exit", (code) => {
					process.exitCode = code ?? 0;
					done();
				}),
			);
		});

	const tpl = program.command("templates").description("The template catalog");
	tpl
		.command("search", { isDefault: true })
		.argument("[query]")
		.description("Search templates")
		.action(async (query: string | undefined, _o, cmd: Command) => {
			const { api } = session();
			const rows = (await searchTemplates(api, query)).slice(0, 50);
			print(outOf(cmd), () => table(rows.map((t) => [bold(t.id), t.description.slice(0, 80)])), rows);
		});

	scopeOptions(program.command("deploy"), false)
		.requiredOption("-t, --template <id>", "template ID (see `skyline templates search`)")
		.description("Deploy a template into the environment")
		.action(async (o: Opts & { template: string }, cmd: Command) => {
			const r = await resolved(cmd, "none");
			const created = await deployTemplate(r.api, r.environment, o.template);
			print(outOf(cmd), `Deploying ${o.template} in ${r.project.name}/${r.environment.name}`, created);
		});

	const mcp = program
		.command("mcp")
		.description("MCP server for AI agents (stdio, proxied to the panel's /mcp)")
		.action(async () => {
			const config = readConfig();
			const host = hostOf(config);
			const mcpUrl = host ? `${host}/mcp` : "http://127.0.0.1:9/mcp";
			await runMcpProxy(mcpUrl, async () => (host ? accessToken() : undefined), undefined, (stale) => renewedAccessToken(stale));
		});
	mcp
		.command("install")
		.description("Add Skyline to an agent's MCP config")
		.requiredOption("--agent <agent>", "claude-code, cursor or codex")
		.option("--oauth", "connect the agent to /mcp directly with OAuth instead of through `skyline mcp`")
		.action(async (o: { agent: string; oauth?: boolean }, cmd: Command) => {
			if (!["claude-code", "cursor", "codex"].includes(o.agent)) throw new OpsError("--agent must be claude-code, cursor or codex");
			const host = hostOf(readConfig());
			let mcpUrl = host ? `${host}/mcp` : "";
			let clients: Record<string, string> = {};
			if (o.oauth) {
				if (!host) throw new OpsError("Run `skyline login` first so the panel URL is known");
				const d = await discover(host);
				if (!d.auth0) throw new OpsError(`${host} has no OAuth configured; install without --oauth`);
				mcpUrl = d.mcpUrl;
				clients = d.auth0.clients;
			}
			const message = installMcp(o.agent as Agent, { oauth: o.oauth, mcpUrl, clients });
			print(outOf(cmd), message, { agent: o.agent, message });
		});
}
