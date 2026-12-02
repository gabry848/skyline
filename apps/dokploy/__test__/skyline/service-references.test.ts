import { describe, expect, it, vi } from "vitest";

vi.mock("@skyline/server/db", () => ({ db: { query: {} } }));

import { prepareEnvironmentVariables } from "@skyline/server/utils/docker/utils";
import {
	listReferenceableVariables,
	type ReferenceService,
	withResolvedServiceRefs,
} from "@skyline/server/skyline/service-references";

const environment = {
	environmentId: "env-1",
	name: "production",
	env: "REGION=eu",
	project: { projectId: "proj-1", name: "shop", env: "STRIPE=sk_test", organizationId: "org-1" },
};

const services: ReferenceService[] = [
	{ type: "application", id: "api", name: "api", appName: "shop-api-ab12cd", env: "PORT=8080\nURL=http://${{SKYLINE_PRIVATE_DOMAIN}}:${{PORT}}", row: { domains: [{ host: "api.example.com" }], mounts: [] } },
	{
		type: "postgres",
		id: "pg",
		name: "Postgres",
		appName: "shop-postgres-zz99yy",
		env: null,
		row: { appName: "shop-postgres-zz99yy", databaseName: "shop", databaseUser: "app", databasePassword: "p@ss#1" },
	},
	{ type: "application", id: "loop-a", name: "loop-a", appName: "loop-a", env: "X=${{loop-b.Y}}", row: {} },
	{ type: "application", id: "loop-b", name: "loop-b", appName: "loop-b", env: "Y=${{loop-a.X}}", row: {} },
];
const load = async () => services;

const web = (env: string) => ({
	applicationId: "web",
	name: "web",
	appName: "shop-web-qq11rr",
	env,
	domains: [{ host: "shop.example.com" }],
	mounts: [],
	environment,
});

const resolve = async (env: string) => {
	const e = await withResolvedServiceRefs(web(env), load);
	return Object.fromEntries(prepareEnvironmentVariables(e.env, environment.project.env, environment.env).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
};

describe("withResolvedServiceRefs", () => {
	it("leaves an env without references untouched", async () => {
		const loader = vi.fn(load);
		const entity = web("A=1\nB=${{project.STRIPE}}\nC=${{A}}");
		expect(await withResolvedServiceRefs(entity, loader)).toBe(entity);
		expect(loader).not.toHaveBeenCalled();
	});

	it("resolves a database connection URL and keeps passwords exact", async () => {
		const vars = await resolve("DATABASE_URL=${{Postgres.DATABASE_URL}}\nPGPASSWORD=${{Postgres.PGPASSWORD}}");
		expect(vars.DATABASE_URL).toBe("postgresql://app:p%40ss%231@shop-postgres-zz99yy:5432/shop");
		expect(vars.PGPASSWORD).toBe("p@ss#1");
	});

	it("resolves another service's variables, including its own references", async () => {
		const vars = await resolve("API=${{api.URL}}/v1\nAPI_HOST=${{api.SKYLINE_PUBLIC_DOMAIN}}");
		expect(vars.API).toBe("http://shop-api-ab12cd:8080/v1");
		expect(vars.API_HOST).toBe("api.example.com");
	});

	it("matches service names case-insensitively and mixes with shared references", async () => {
		const vars = await resolve("URL=${{postgres.PGHOST}}-${{project.STRIPE}}-${{environment.REGION}}");
		expect(vars.URL).toBe("shop-postgres-zz99yy-sk_test-eu");
	});

	it("resolves the service's own Skyline variables unless the user defines them", async () => {
		expect((await resolve("SELF=${{SKYLINE_PUBLIC_DOMAIN}}")).SELF).toBe("shop.example.com");
		expect((await resolve("SKYLINE_PUBLIC_DOMAIN=mine\nSELF=${{SKYLINE_PUBLIC_DOMAIN}}")).SELF).toBe("mine");
	});

	it("reports unknown services, unknown variables and cycles", async () => {
		await expect(resolve("A=${{nope.X}}")).rejects.toThrow('no service named "nope"');
		await expect(resolve("A=${{api.MISSING}}")).rejects.toThrow("api has no variable MISSING");
		await expect(resolve("A=${{loop-a.X}}")).rejects.toThrow("Circular variable reference");
	});

	it("keeps dotted keys of the service itself as self references", async () => {
		expect((await resolve("my.key=1\nB=${{my.key}}")).B).toBe("1");
	});
});

describe("listReferenceableVariables", () => {
	it("lists the variables each service offers", async () => {
		const list = await listReferenceableVariables(environment, load);
		const pg = list.find((s) => s.name === "Postgres");
		expect(pg?.keys).toContain("DATABASE_URL");
		expect(list.find((s) => s.name === "api")?.keys).toEqual(expect.arrayContaining(["PORT", "URL", "SKYLINE_PRIVATE_DOMAIN", "SKYLINE_PUBLIC_DOMAIN"]));
	});
});
