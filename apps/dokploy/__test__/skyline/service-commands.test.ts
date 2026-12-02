import { parse } from "shell-quote";
import { describe, expect, it, vi } from "vitest";

vi.mock("@skyline/server/db", () => ({ db: { query: {} } }));
vi.mock("@skyline/server/services/network", () => ({
	resolveServiceNetworks: async () => [{ Target: "dokploy-network" }, { Target: "extra" }],
}));
vi.mock("@skyline/server/utils/vault", () => ({
	withResolvedVaultRefs: async <T>(e: T) => e,
	resolveVaultReferences: async (v: string | null) => v,
}));

import { getPreDeployCommand } from "@skyline/server/skyline/pre-deploy";
import { evaluateVolumeAlert } from "@skyline/server/skyline/volume-alerts";
import type { ApplicationNested } from "@skyline/server/utils/builders";
import { getNixpacksCommand } from "@skyline/server/utils/builders/nixpacks";
import { getRailpackCommand } from "@skyline/server/utils/builders/railpack";

const app = (overrides: Record<string, unknown> = {}) =>
	({
		applicationId: "app-1",
		appName: "shop-web-ab12cd",
		name: "web",
		buildType: "railpack",
		sourceType: "github",
		buildPath: "/",
		railpackVersion: "0.15.4",
		env: "DATABASE_URL=postgres://u:p@db:5432/x\nNOTE=it's here",
		cleanCache: false,
		domains: [],
		mounts: [],
		environment: { environmentId: "env-1", name: "production", env: "", project: { projectId: "p-1", name: "shop", env: "", organizationId: "o-1" } },
		...overrides,
	}) as unknown as ApplicationNested;

describe("build command", () => {
	it("sets RAILPACK_BUILD_CMD for Railpack, quoted", () => {
		const cmd = getRailpackCommand(app(), "pnpm run build && echo 'done'");
		expect(cmd).toContain(`--env "RAILPACK_BUILD_CMD=pnpm run build && echo 'done'"`);
	});

	it("passes --build-cmd to Nixpacks", () => {
		expect(getNixpacksCommand(app({ buildType: "nixpacks" }), "make build")).toContain("--build-cmd 'make build'");
	});

	it("leaves the builders unchanged without a command", () => {
		expect(getRailpackCommand(app())).not.toContain("RAILPACK_BUILD_CMD");
		expect(getNixpacksCommand(app({ buildType: "nixpacks" }), "  ")).not.toContain("--build-cmd");
	});
});

const dockerArgs = (script: string) => {
	const line = script.split("\n").find((l) => l.startsWith("docker run"))!;
	return parse(line.replace(/ \|\| \{$/, "")) as string[];
};

describe("getPreDeployCommand", () => {
	it("runs the command in the built image with the service variables and first network", async () => {
		const script = await getPreDeployCommand(app(), "npm run migrate && echo ok", "shop-web-ab12cd-predeploy-x");
		const args = dockerArgs(script);
		expect(args.slice(0, 7)).toEqual(["docker", "run", "--rm", "--name", "shop-web-ab12cd-predeploy-x", "--network", "dokploy-network"]);
		expect(args).toContain("DATABASE_URL=postgres://u:p@db:5432/x");
		expect(args).toContain("NOTE=it's here");
		expect(args).toContain("SKYLINE_PRIVATE_DOMAIN=shop-web-ab12cd");
		expect(args.slice(-5)).toEqual(["--entrypoint", "/bin/sh", "shop-web-ab12cd:latest", "-c", "npm run migrate && echo ok"]);
		expect(args).not.toContain("extra");
		expect(script).toContain("exit 1");
	});

	it("uses the image of image-based services", async () => {
		const script = await getPreDeployCommand(app({ sourceType: "docker", dockerImage: "ghcr.io/acme/api:1.2" }), "./migrate", "n");
		expect(dockerArgs(script).slice(-3)).toEqual(["ghcr.io/acme/api:1.2", "-c", "./migrate"]);
	});
});

describe("evaluateVolumeAlert", () => {
	const GB = 1024 ** 3;
	const disk = { used: 45, total: 50 };

	it("fires once when a threshold is crossed", () => {
		const first = evaluateVolumeAlert({ enabled: true, maxGb: 10 }, {}, 11 * GB, undefined);
		expect(first.fire).toEqual(["volume"]);
		const again = evaluateVolumeAlert({ enabled: true, maxGb: 10 }, first.next, 12 * GB, undefined);
		expect(again.fire).toEqual([]);
		expect(again.changed).toBe(false);
	});

	it("re-arms after usage goes back under the threshold", () => {
		const below = evaluateVolumeAlert({ enabled: true, maxGb: 10 }, { volume: true }, 9 * GB, undefined);
		expect(below.fire).toEqual([]);
		expect(below.next).toEqual({});
		expect(below.changed).toBe(true);
		expect(evaluateVolumeAlert({ enabled: true, maxGb: 10 }, below.next, 11 * GB, undefined).fire).toEqual(["volume"]);
	});

	it("checks the disk percentage independently", () => {
		expect(evaluateVolumeAlert({ enabled: true, diskPercent: 85 }, {}, undefined, disk).fire).toEqual(["disk"]);
		expect(evaluateVolumeAlert({ enabled: true, diskPercent: 95 }, {}, undefined, disk).fire).toEqual([]);
		expect(evaluateVolumeAlert({ enabled: true, maxGb: 1, diskPercent: 85 }, { disk: true }, 2 * GB, disk).fire).toEqual(["volume"]);
	});
});
