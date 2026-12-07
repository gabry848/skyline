import { beforeEach, describe, expect, it, vi } from "vitest";

const { clients, FakeClient } = await vi.hoisted(async () => {
	const { EventEmitter } = await import("node:events");
	const clients: unknown[] = [];
	class FakeClient extends EventEmitter {
		command: string | undefined;
		stdin: string | undefined;
		stream = Object.assign(new EventEmitter(), {
			stderr: new EventEmitter(),
			end: (data?: string) => {
				this.stdin = data;
			},
		});

		constructor() {
			super();
			clients.push(this);
		}

		connect() {
			setImmediate(() => this.emit("ready"));
			return this;
		}

		exec(
			command: string,
			cb: (err: Error | undefined, stream: unknown) => void,
		) {
			this.command = command;
			cb(undefined, this.stream);
		}

		end() {}
	}
	return { clients: clients as FakeClient[], FakeClient };
});

vi.mock("ssh2", () => ({ Client: FakeClient }));

vi.mock("@skyline/server/services/server", () => ({
	findServerById: vi.fn(async (serverId: string) => ({
		serverId,
		ipAddress: "10.0.0.1",
		port: 22,
		username: "root",
		sshKeyId: "key",
		sshKey: { privateKey: "private" },
	})),
}));

import { execAsyncRemote } from "@skyline/server/utils/process/execAsync";
import { REMOTE_STDIN_RUNNER } from "@skyline/server/utils/process/long-command";

const longCommand = `echo ${"x".repeat(200 * 1024)}`;

const started = async () => {
	await vi.waitFor(() => expect(clients[0]?.command).toBeDefined());
	return clients[0]!;
};

describe("remote commands longer than one argv string", () => {
	beforeEach(() => {
		clients.length = 0;
	});

	it("go on stdin, with a short runner in the exec request", async () => {
		const pending = execAsyncRemote("server-1", longCommand);
		const client = await started();

		expect(client.command).toBe(REMOTE_STDIN_RUNNER);
		expect(client.stdin).toBe(longCommand);

		client.stream.emit("close", 0);
		await expect(pending).resolves.toEqual({ stdout: "", stderr: "" });
	});

	it("leave short commands in the exec request", async () => {
		const pending = execAsyncRemote("server-1", "docker ps");
		const client = await started();

		expect(client.command).toBe("docker ps");
		expect(client.stdin).toBeUndefined();

		client.stream.emit("close", 0);
		await pending;
	});

	it("leave stdin to callers that pass input", async () => {
		const pending = execAsyncRemote("server-1", longCommand, undefined, "secret");
		const client = await started();

		expect(client.command).toBe(longCommand);
		expect(client.stdin).toBe("secret");

		client.stream.emit("close", 0);
		await pending;
	});
});
