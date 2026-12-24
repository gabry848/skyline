import {
	addDomain,
	buildLogs,
	createService,
	describeService,
	OpsError,
	parseBuilder,
	parseEnv,
	resolveScope,
	type Service,
	type SkylineApi,
	setBuilder,
	setVariables,
} from "@skyline/server/skyline/ops";
import { describe, expect, it, vi } from "vitest";

const projects = [
	{ projectId: "p1", name: "shop", environments: [{ environmentId: "e-dev", name: "development" }, { environmentId: "e-prod", name: "production" }] },
	{ projectId: "p2", name: "Blog", environments: [{ environmentId: "e-b", name: "staging" }] },
];
const canvas = (environmentId: string) => ({
	services:
		environmentId === "e-prod"
			? [
					{ type: "application", id: "a1", name: "api", appName: "shop-api-x", status: "done" },
					{ type: "postgres", id: "d1", name: "Postgres", appName: "pg-x", status: "done" },
				]
			: [{ type: "application", id: "b1", name: "web", appName: "web-x", status: "idle" }],
});

const buildSettings = {
	buildType: "railpack",
	dockerfile: "docker/Dockerfile",
	dockerContextPath: "docker",
	dockerBuildStage: "runtime",
	herokuVersion: "24",
	railpackVersion: "0.15.4",
	publishDirectory: null,
	isStaticSpa: null,
};

const fakeApi = (): SkylineApi & { calls: [string, unknown][] } => {
	const calls: [string, unknown][] = [];
	return {
		calls,
		query: async (path, input) => {
			calls.push([path, input]);
			if (path === "project.all") return projects as never;
			if (path === "rw.canvas") return canvas((input as { environmentId: string }).environmentId) as never;
			if (path === "application.one") return { ...buildSettings, applicationId: "a1" } as never;
			throw new Error(`unexpected ${path}`);
		},
		mutate: async (path, input) => {
			calls.push([path, input]);
			if (path === "rw.deferRedeploy") return { deferred: true } as never;
			if (path === "application.create") return { ...buildSettings, dockerfile: null, applicationId: "new1" } as never;
			return {} as never;
		},
	};
};

describe("resolveScope", () => {
	it("defaults to production and matches names case-insensitively", async () => {
		const r = await resolveScope(fakeApi(), { project: "SHOP", service: "postgres" });
		expect(r.environment.id).toBe("e-prod");
		expect(r.service?.id).toBe("d1");
	});

	it("falls back to the first environment and takes the only service", async () => {
		const r = await resolveScope(fakeApi(), { project: "blog" }, { service: "required" });
		expect(r.environment.name).toBe("staging");
		expect(r.service?.name).toBe("web");
	});

	it("asks for a service when there are several, and lists what exists", async () => {
		await expect(resolveScope(fakeApi(), { project: "shop" }, { service: "required" })).rejects.toThrow("api, Postgres");
		await expect(resolveScope(fakeApi(), { project: "nope" })).rejects.toThrow(OpsError);
		await expect(resolveScope(fakeApi(), { project: "shop", environment: "qa" })).rejects.toThrow("Available: development, production");
	});
});

describe("setVariables", () => {
	it("patches each key and redeploys unless told not to", async () => {
		const api = fakeApi();
		await setVariables(api, { type: "application", id: "a1" }, { A: "1", B: "${{Postgres.DATABASE_URL}}" });
		expect(api.calls.map(([p]) => p)).toEqual(["rw.envPatch", "rw.envPatch", "application.redeploy"]);
		const quiet = fakeApi();
		await setVariables(quiet, { type: "postgres", id: "d1" }, { A: "1" }, { skipDeploy: true });
		expect(quiet.calls.map(([p]) => p)).toEqual(["rw.envPatch"]);
	});

	it("does not wake a stopped service: the change waits for its start", async () => {
		const api = fakeApi();
		const r = await setVariables(api, { type: "application", id: "a1", status: "stopped" }, { A: "1" });
		expect(api.calls).toEqual([
			["rw.envPatch", { type: "application", id: "a1", op: { key: "A", value: "1" } }],
			["rw.deferRedeploy", { type: "application", id: "a1" }],
		]);
		expect(r).toEqual({ set: ["A"], deployed: false });
	});

	it("rejects invalid names before changing anything", async () => {
		const api = fakeApi();
		await expect(setVariables(api, { type: "application", id: "a1" }, { "BAD KEY": "1" })).rejects.toThrow("Invalid variable name");
		expect(api.calls).toEqual([]);
	});
});

describe("builders", () => {
	const app = (lastDeployment: Service["lastDeployment"]) => ({ type: "application", id: "a1", name: "api", lastDeployment }) as Service;

	it("changes the builder, keeps the other build settings and rebuilds a deployed app", async () => {
		const api = fakeApi();
		const r = await setBuilder(api, app({ deploymentId: "d", title: "", status: "done", createdAt: "" }), "dockerfile");
		expect(r).toEqual({ builder: "dockerfile", deployed: true });
		expect(api.calls.find(([p]) => p === "application.saveBuildType")?.[1]).toEqual({
			applicationId: "a1",
			buildType: "dockerfile",
			dockerfile: "docker/Dockerfile",
			dockerContextPath: "docker",
			dockerBuildStage: "runtime",
			herokuVersion: "24",
			railpackVersion: "0.15.4",
			publishDirectory: null,
			isStaticSpa: undefined,
		});
		expect(api.calls.at(-1)?.[0]).toBe("application.redeploy");
	});

	it("does not deploy an app that never deployed, nor when told not to", async () => {
		const never = fakeApi();
		expect(await setBuilder(never, app(null), "heroku")).toEqual({ builder: "heroku", deployed: false });
		expect(never.calls.map(([p]) => p)).toEqual(["application.one", "application.saveBuildType"]);
		const skipped = fakeApi();
		await setBuilder(skipped, app({ deploymentId: "d", title: "", status: "done", createdAt: "" }), "nixpacks", { skipDeploy: true });
		expect(skipped.calls.map(([p]) => p)).not.toContain("application.redeploy");
	});

	it("saves the builder of a new repository service before its first deploy", async () => {
		const api = fakeApi();
		await createService(api, { id: "e-prod", name: "production", projectId: "p1" }, { repo: "acme/shop", builder: "dockerfile" });
		expect(api.calls.map(([p]) => p)).toEqual(["application.create", "application.saveBuildType", "application.saveGitProvider", "application.deploy"]);
		expect(api.calls[1]?.[1]).toMatchObject({ applicationId: "new1", buildType: "dockerfile", dockerfile: "Dockerfile" });
	});

	it("refuses unknown builders and a builder for images", async () => {
		expect(() => parseBuilder("constructor")).toThrow("Unknown builder constructor; use railpack, dockerfile, nixpacks, static, heroku, paketo");
		expect(parseBuilder("paketo")).toBe("paketo");
		const api = fakeApi();
		await expect(createService(api, { id: "e-prod", name: "production", projectId: "p1" }, { image: "nginx", builder: "dockerfile" })).rejects.toThrow("takes no builder");
		expect(api.calls).toEqual([]);
		await expect(setBuilder(api, { type: "postgres", id: "d1", name: "Postgres" } as Service, "dockerfile")).rejects.toThrow("only apps have a builder");
	});
});

describe("certificates", () => {
	const domain = { domainId: "dom1", host: "api.example.com", https: true, port: 3000, path: "/", serviceName: null };
	const service = { type: "application", id: "a1", name: "api", appName: "shop-api-x", domains: [domain], volumes: [] } as unknown as Service;
	const failed = { host: "api.example.com", status: "failed", reason: "Let's Encrypt: Certificate not found" };
	const panel = (certificates: unknown) => {
		const query = vi.fn(async (path: string) => {
			if (path === "rw.domainCertificates" && certificates) return certificates as never;
			throw new Error(`No procedure found on path "${path}"`);
		});
		return { query, mutate: vi.fn(async (path: string) => (path === "domain.generateDomain" ? "api-x.up.example.com" : {}) as never) } satisfies SkylineApi;
	};

	it("come with the domains of a service", async () => {
		const api = panel([{ domainId: "dom1", ...failed }]);
		expect(await describeService(api, service)).toMatchObject({ domains: ["https://api.example.com"], certificates: [failed] });
		expect(api.query.mock.calls).toEqual([["rw.domainCertificates", { type: "application", id: "a1" }]]);
	});

	it("are not asked for without HTTPS, and left out by panels that do not know them", async () => {
		const api = panel(null);
		expect((await describeService(api, { ...service, domains: [{ ...domain, https: false }] })).certificates).toBeUndefined();
		expect(api.query).not.toHaveBeenCalled();
		expect(await describeService(api, service)).toMatchObject({ domains: ["https://api.example.com"], certificates: undefined });
	});

	it("tell that a domain just added is not ready yet", async () => {
		const pending = { host: "api-x.up.example.com", status: "pending", reason: "Waiting for Let's Encrypt", nextAttemptAt: "2026-12-24T16:01:00.000Z" };
		const api = panel([{ domainId: "dom1", ...failed }, { domainId: "dom2", ...pending }]);
		expect(await addDomain(api, service)).toEqual({ url: "https://api-x.up.example.com", certificate: pending });
		expect(await addDomain(panel(null), service, { host: "api.localhost" })).toEqual({ url: "http://api.localhost" });
	});
});

describe("buildLogs", () => {
	type Queue = { running: boolean; waiting: { ahead: number }[] } | Error;
	const logsApi = (deployments: { deploymentId: string; status: string; createdAt: string }[], queue: Queue): SkylineApi => ({
		query: async (path) => {
			if (path === "deployment.allByType") return deployments as never;
			if (path === "rw.deployQueue") {
				if (queue instanceof Error) throw queue;
				return queue as never;
			}
			if (path === "deployment.readLogs") return "##skyline-step build\nStep 1\n" as never;
			throw new Error(`unexpected ${path}`);
		},
		mutate: async () => ({}) as never,
	});
	const web = { type: "application" as const, id: "a1", name: "web" };
	const idle = { running: false, waiting: [] };

	it("says why a new service has no build log yet", async () => {
		await expect(buildLogs(logsApi([], idle), web)).rejects.toThrow("web has no deployments yet. A deploy that was just started, like `skyline up` while it uploads, shows up once its build begins");
		await expect(buildLogs(logsApi([], { running: false, waiting: [{ ahead: 2 }] }), web)).rejects.toThrow("web has no build log yet: its first deploy is waiting in the queue behind 2 other builds");
		await expect(buildLogs(logsApi([], { running: false, waiting: [{ ahead: 0 }] }), web)).rejects.toThrow(/waiting in the queue$/);
		await expect(buildLogs(logsApi([], { running: true, waiting: [] }), web)).rejects.toThrow("web has no build log yet: its first deploy is starting");
		await expect(buildLogs(logsApi([], new Error("No procedure")), web)).rejects.toThrow("web has no deployments yet");
		await expect(buildLogs(logsApi([], idle), { type: "postgres", id: "d1", name: "Postgres" })).rejects.toThrow("Postgres is a database: it has a runtime log but no build log");
	});

	it("tells when a newer deploy is queued behind the latest one", async () => {
		const done = [{ deploymentId: "old", status: "done", createdAt: "2026-11-23T09:00:00.000Z" }];
		const r = await buildLogs(logsApi(done, { running: false, waiting: [{ ahead: 0 }] }), web);
		expect(r).toMatchObject({ deploymentId: "old", deployment: { id: "old", status: "done" }, newerQueued: true, text: "Step 1\n" });
		expect((await buildLogs(logsApi(done, idle), web)).newerQueued).toBe(false);
		// The job of a finished deployment is still active for a moment.
		expect((await buildLogs(logsApi(done, { running: true, waiting: [] }), web)).newerQueued).toBe(false);
	});
});

describe("parseEnv", () => {
	it("reads quotes, multi-line values and comments like the panel", () => {
		expect(parseEnv('A=1\n# c\nB="two\nlines"\nC=\'x # y\'\nD=plain # note\nexport E=e')).toEqual({ A: "1", B: "two\nlines", C: "x # y", D: "plain", E: "e" });
	});
});

describe("excludeIncompatibleOpenApiProcedures", () => {
	it("keeps the REST API buildable", async () => {
		vi.resetModules();
		const { generateOpenApiDocument } = await import("@dokploy/trpc-openapi");
		const { z } = await import("zod");
		const { initTRPC } = await import("@trpc/server");
		const { excludeIncompatibleOpenApiProcedures } = await import("@/server/api/openapi-guard");
		const t = initTRPC.meta<Record<string, unknown>>().create();
		const router = t.router({
			ok: t.procedure.input(z.object({ id: z.string() })).query(() => 1),
			nested: t.procedure.input(z.object({ sort: z.object({ by: z.string() }) })).query(() => 2),
		});
		expect(excludeIncompatibleOpenApiProcedures(router)).toEqual(["nested"]);
		const doc = generateOpenApiDocument(router as never, { title: "t", version: "0", baseUrl: "http://x/api" });
		expect(Object.keys(doc.paths ?? {})).toEqual(["/ok"]);
	});
});
