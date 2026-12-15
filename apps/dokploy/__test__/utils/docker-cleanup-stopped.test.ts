import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execAsync } = vi.hoisted(() => ({ execAsync: vi.fn() }));

vi.mock("@skyline/server/utils/process/execAsync", () => ({
	execAsync,
	execAsyncRemote: vi.fn(),
}));

import { cleanupImages, cleanupVolumes } from "@skyline/server/utils/docker/utils";

let dir: string;

/** `answers` maps the start of a docker command to its output; every call is logged. */
const run = async (fn: () => Promise<unknown>, answers: Record<string, string>, failing: string[] = []) => {
	execAsync.mockClear();
	await fn();
	const script = execAsync.mock.calls[0]![0] as string;
	const log = path.join(dir, "calls.log");
	writeFileSync(log, "");
	const cases = [
		...failing.map((prefix) => `"${prefix}"*) exit 1 ;;`),
		...Object.entries(answers).map(([prefix, out]) => `"${prefix}"*) printf '%s\\n' '${out}' ;;`),
	];
	writeFileSync(path.join(dir, "docker"), `#!/bin/sh\n[ "$1" = node ] || echo "$*" >> "${log}"\ncase "$*" in\n${cases.join("\n")}\nesac\n`);
	writeFileSync(path.join(dir, "ps"), "#!/bin/sh\n");
	for (const f of ["docker", "ps"]) chmodSync(path.join(dir, f), 0o755);
	let code = 0;
	try {
		execFileSync("sh", ["-c", script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } });
	} catch (error) {
		code = (error as { status: number }).status;
	}
	return { code, calls: readFileSync(log, "utf8").trim().split("\n") };
};

describe("docker cleanup keeps what a stopped service needs to start again", () => {
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "fake-docker-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("holds the images of stopped Swarm services during the prune, and only those", async () => {
		const { calls } = await run(cleanupImages, {
			"service ls": "1/1 web:latest\n0/0 api:latest",
			"container create": "held-1",
		});
		expect(calls.slice(1)).toEqual([
			"container create --pull never api:latest true",
			"image prune --all --force --filter until=72h",
			"container rm held-1",
		]);
	});

	it("deletes unused volumes but not those of a stopped service", async () => {
		const { calls } = await run(cleanupVolumes, {
			"service ls": "svc1",
			"service inspect": "pg-data\n",
			"volume ls": "pg-data\npg-data-old",
		});
		expect(calls.filter((c) => c.startsWith("volume rm"))).toEqual(["volume rm pg-data-old"]);
	});

	it("deletes no volume when the services cannot be listed", async () => {
		const { code, calls } = await run(cleanupVolumes, { info: "true", "volume ls": "pg-data" }, ["service ls"]);
		expect(code).not.toBe(0);
		expect(calls.filter((c) => c.startsWith("volume rm"))).toEqual([]);
	});
});
