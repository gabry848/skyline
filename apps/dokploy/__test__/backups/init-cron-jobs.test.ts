import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	const chain: Record<string, unknown> = {};
	Object.assign(chain, {
		from: () => chain,
		where: async () => [],
		values: () => chain,
		onConflictDoUpdate: async () => undefined,
	});
	return {
		chain,
		findOwner: vi.fn(),
		scheduleJob: vi.fn((_name: string, _rule: unknown, _job: () => void) => ({
			nextInvocation: () => null,
		})),
		startLogCleanup: vi.fn(),
		cleanupSelected: vi.fn(async () => [] as string[]),
		sendDockerCleanupNotifications: vi.fn(),
	};
});

vi.mock("node-schedule", () => ({ scheduleJob: mocks.scheduleJob, scheduledJobs: {} }));

vi.mock("@skyline/server/db", () => ({
	db: {
		query: {
			member: { findFirst: mocks.findOwner },
			backups: { findMany: vi.fn(async () => []) },
		},
		select: () => mocks.chain,
		insert: () => mocks.chain,
	},
}));

vi.mock("@skyline/server/skyline/db", async (importOriginal) => ({
	...(await importOriginal<typeof import("@skyline/server/skyline/db")>()),
	ensureSkylineSchema: async () => undefined,
}));

vi.mock("@skyline/server/services/web-server-settings", () => ({
	getWebServerSettings: vi.fn(async () => ({
		enableDockerCleanup: true,
		logCleanupCron: "0 0 * * *",
	})),
	updateWebServerSettings: vi.fn(),
}));

vi.mock("@skyline/server/services/server", () => ({
	getAllServers: vi.fn(async () => []),
}));

vi.mock("@skyline/server/utils/access-log/handler", () => ({
	startLogCleanup: mocks.startLogCleanup,
}));

vi.mock("@skyline/server/utils/docker/utils", () => ({
	cleanupAll: vi.fn(),
	cleanupSelected: mocks.cleanupSelected,
}));

vi.mock("@skyline/server/utils/notifications/docker-cleanup", () => ({
	sendDockerCleanupNotifications: mocks.sendDockerCleanupNotifications,
}));

import { initCronJobs } from "@skyline/server/utils/backups";

describe("initCronJobs (#5403)", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("registers docker and log cleanup before the owner exists", async () => {
		mocks.findOwner.mockResolvedValue(undefined);

		await initCronJobs();

		expect(mocks.scheduleJob).toHaveBeenCalledWith(
			"docker-cleanup",
			{ rule: "50 23 * * *", tz: "Etc/UTC" },
			expect.any(Function),
		);
		expect(mocks.startLogCleanup).toHaveBeenCalledWith("0 0 * * *");
	});

	it("notifies the owner's organization when the cleanup runs", async () => {
		mocks.findOwner.mockResolvedValue(undefined);
		await initCronJobs();
		const job = mocks.scheduleJob.mock.calls[0]?.[2];

		mocks.findOwner.mockResolvedValue({ organizationId: "org-1" });
		job?.();

		await vi.waitFor(() => expect(mocks.sendDockerCleanupNotifications).toHaveBeenCalledWith("org-1"));
		expect(mocks.cleanupSelected).toHaveBeenCalledWith(expect.objectContaining({ volumes: false, olderThanHours: 72 }));
	});
});
