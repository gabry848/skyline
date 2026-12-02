import { beforeEach, describe, expect, it, vi } from "vitest";

const mockExecAsync = vi.hoisted(() => vi.fn());

vi.mock("@skyline/server/utils/process/execAsync", () => ({
	execAsync: mockExecAsync,
	execAsyncRemote: vi.fn(),
}));

vi.mock("@skyline/server/db", () => ({ db: {} }));

vi.stubEnv("SKYLINE_SERVICE_NAME", "skyline");

const { getUpdateData, reloadDockerResource } = await import(
	"@skyline/server/services/settings"
);

const commands = () => mockExecAsync.mock.calls.map(([command]) => command);

describe("panel reload", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockExecAsync.mockImplementation(async (command: string) => ({
			stdout: command.includes("RESOURCE_NAME=") ? "service\n" : "",
			stderr: "",
		}));
	});

	it("restarts the panel on its current image when SKYLINE_FORK_IMAGE is unset", async () => {
		vi.stubEnv("SKYLINE_FORK_IMAGE", "");
		vi.stubEnv("DOKPLOY_FORK_IMAGE", "");

		await reloadDockerResource("skyline");

		expect(commands()).toContain("docker service update --force skyline");
		expect(commands().join("\n")).not.toContain("--image");
	});

	it("restarts the panel on the image it was built as", async () => {
		vi.stubEnv("SKYLINE_FORK_IMAGE", "skyline:abc123");

		await reloadDockerResource("skyline");

		expect(commands()).toContain(
			"docker service update --force --image skyline:abc123 skyline",
		);
	});

	it("never reports an update, so no foreign image is offered", async () => {
		await expect(getUpdateData("v0.31.4")).resolves.toEqual({
			latestVersion: null,
			updateAvailable: false,
		});
		expect(mockExecAsync).not.toHaveBeenCalled();
	});
});
