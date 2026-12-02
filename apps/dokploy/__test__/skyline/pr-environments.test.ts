import {
	deploysPullRequest,
	developmentVolumeName,
	isGeneratedHost,
	rewriteReferences,
} from "@skyline/server/skyline/pr-environments";
import { PR_DEFAULTS, previewEnvLines } from "@skyline/server/skyline/pr-settings";
import { describe, expect, it } from "vitest";

describe("rewriteReferences", () => {
	const map = new Map([
		["shop-postgres-ab12cd", "shop-postgres-zz99yy"],
		["web-xy34ef.up.example.com", "web-qq11rr.up.example.com"],
		["web-xy34ef", "web-qq11rr"],
	]);

	it("points connection strings at the development copy", () => {
		const env = "DATABASE_URL=postgres://u:p@shop-postgres-ab12cd:5432/shop\nOTHER=1";
		expect(rewriteReferences(env, map)).toBe("DATABASE_URL=postgres://u:p@shop-postgres-zz99yy:5432/shop\nOTHER=1");
	});

	it("replaces a whole generated domain before the app name inside it", () => {
		expect(rewriteReferences("PUBLIC_URL=https://web-xy34ef.up.example.com/api", map)).toBe(
			"PUBLIC_URL=https://web-qq11rr.up.example.com/api",
		);
	});

	it("leaves longer names that only start with an app name alone", () => {
		const env = "A=shop-postgres-ab12cd-replica\nB=xshop-postgres-ab12cd";
		expect(rewriteReferences(env, map)).toBe(env);
	});

	it("never chains replacements", () => {
		const chain = new Map([
			["a-1", "b-2"],
			["b-2", "c-3"],
		]);
		expect(rewriteReferences("X=a-1 Y=b-2", chain)).toBe("X=b-2 Y=c-3");
	});

	it("keeps empty values", () => {
		expect(rewriteReferences(null, map)).toBeNull();
		expect(rewriteReferences("", map)).toBe("");
	});
});

describe("developmentVolumeName", () => {
	it("renames volumes derived from the app name", () => {
		expect(developmentVolumeName("shop-postgres-ab12cd-data", "shop-postgres-ab12cd", "shop-postgres-zz99yy", "dev1a2b3c")).toBe(
			"shop-postgres-zz99yy-data",
		);
	});

	it("suffixes any other volume so it never matches production", () => {
		expect(developmentVolumeName("uploads", "web-xy34ef", "web-qq11rr", "dev1a2b3c")).toBe("uploads-dev1a2b3c");
	});
});

describe("isGeneratedHost", () => {
	it("recognises the wildcard and the public fallbacks", () => {
		expect(isGeneratedHost("web-1.up.example.com", "up.example.com")).toBe(true);
		expect(isGeneratedHost("web-1-1-2-3-4.traefik.me", undefined)).toBe(true);
		expect(isGeneratedHost("shop.example.com", "up.example.com")).toBe(false);
	});
});

describe("deploysPullRequest", () => {
	const on = { ...PR_DEFAULTS, enabled: true, environmentId: "dev" };
	const prod = { enabled: true, branch: "main" };

	it("keeps Dokploy's behaviour in projects without PR Environments", () => {
		expect(deploysPullRequest({ environmentId: "prod", branch: "main" }, "main", PR_DEFAULTS, prod)).toBe(true);
		expect(deploysPullRequest({ environmentId: "prod", branch: "main" }, "dev", PR_DEFAULTS, prod)).toBe(false);
	});

	it("never deploys a pull request into production when PR Environments are on", () => {
		expect(deploysPullRequest({ environmentId: "prod", branch: "main" }, "main", on, prod)).toBe(false);
	});

	it("deploys PRs that target the development branch or the production branch", () => {
		const app = { environmentId: "dev", branch: "dev" };
		expect(deploysPullRequest(app, "dev", on, prod)).toBe(true);
		expect(deploysPullRequest(app, "main", on, prod)).toBe(true);
		expect(deploysPullRequest(app, "feature-x", on, prod)).toBe(false);
	});

	it("respects the per-service switch", () => {
		expect(deploysPullRequest({ environmentId: "dev", branch: "main" }, "main", on, { enabled: false, branch: "main" })).toBe(false);
	});
});

describe("previewEnvLines", () => {
	it("puts preview overrides and the preview URL after the service variables", () => {
		expect(previewEnvLines("A=1\nB=2", "B=3", "pr.example.com")).toBe(
			"A=1\nB=2\nB=3\nDOKPLOY_DEPLOY_URL=pr.example.com\nSKYLINE_PUBLIC_DOMAIN=pr.example.com",
		);
	});

	it("matches Dokploy's preview variables when there is no base", () => {
		expect(previewEnvLines(null, "B=3", "pr.example.com").split("\n").slice(0, 2)).toEqual(["B=3", "DOKPLOY_DEPLOY_URL=pr.example.com"]);
	});
});
