import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBuild } from "@skyline/server/skyline/deploy-control";
import { execAsync, execAsyncStream } from "@skyline/server/utils/process/execAsync";
import {
	MAX_INLINE_COMMAND_BYTES,
	REMOTE_STDIN_RUNNER,
} from "@skyline/server/utils/process/long-command";
import { describe, expect, it, vi } from "vitest";

vi.mock("@skyline/server/db", () => ({ db: {} }));

// Over Linux's 128 KiB limit for one argv string: passed to `sh -c` as is, this fails with E2BIG.
const payload = "x".repeat(200 * 1024);
const longCommand = `v='${payload}'; printf %s "\${#v}"`;
const expected = String(payload.length);

const commandFiles = async () =>
	(await readdir(tmpdir())).filter((name) => name.startsWith("skyline-cmd-"));

describe("commands longer than one argv string", () => {
	it("are over the inline limit", () => {
		expect(Buffer.byteLength(longCommand)).toBeGreaterThan(
			MAX_INLINE_COMMAND_BYTES,
		);
	});

	it("run through execAsync and leave no temporary file", async () => {
		const before = await commandFiles();
		await expect(execAsync(longCommand)).resolves.toMatchObject({
			stdout: expected,
		});
		expect(await commandFiles()).toEqual(before);
	});

	it("keep their exit code when they fail", async () => {
		await expect(execAsync(`${longCommand}; exit 7`)).rejects.toMatchObject({
			exitCode: 7,
		});
	});

	it("run through execAsyncStream", async () => {
		await expect(execAsyncStream(longCommand)).resolves.toMatchObject({
			stdout: expected,
		});
	});

	it("run as a local deploy step", async () => {
		const dir = await mkdtemp(join(tmpdir(), "long-step-"));
		try {
			const before = await commandFiles();
			await runBuild("long-command-test", `(${longCommand}) > '${join(dir, "out")}'`);
			expect(await readFile(join(dir, "out"), "utf8")).toBe(expected);
			expect(await commandFiles()).toEqual(before);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("run from stdin with the remote runner, as sshd would start it", async () => {
		const output = await new Promise<string>((resolve, reject) => {
			const child = spawn("/bin/sh", ["-c", REMOTE_STDIN_RUNNER]);
			let out = "";
			child.stdout.on("data", (data) => {
				out += data;
			});
			child.on("error", reject);
			child.on("close", (code) =>
				code === 0 ? resolve(out) : reject(new Error(`exit code ${code}`)),
			);
			child.stdin.end(longCommand);
		});
		expect(output).toBe(expected);
	});
});
