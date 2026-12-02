import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	backups: vi.fn(),
	volumeBackups: vi.fn(),
	storage: null as null | { destinationId: string; bucket: string },
	destination: { destinationId: "skyline-dest", organizationId: "org-1", bucket: "skyline-backups" } as Record<string, unknown>,
	execAsync: vi.fn(),
	createBackup: vi.fn(),
	findBackupById: vi.fn(),
	scheduleBackup: vi.fn(),
}));

vi.mock("@skyline/server/skyline/db", () => ({
	ensureSkylineSchema: vi.fn(),
	skylineSettings: { __table: "settings", key: "key" },
}));
vi.mock("@skyline/server/db", () => ({
	db: {
		query: {
			backups: { findMany: mocks.backups },
			volumeBackups: { findMany: mocks.volumeBackups },
		},
		select: () => ({
			from: (table: { __table?: string }) => ({
				where: async () =>
					table?.__table === "settings" ? (mocks.storage ? [{ value: mocks.storage }] : []) : [mocks.destination],
			}),
		}),
	},
}));
vi.mock("@skyline/server/services/backup", () => ({
	createBackup: mocks.createBackup,
	findBackupById: mocks.findBackupById,
}));
vi.mock("@skyline/server/utils/backups/utils", () => ({
	getS3Credentials: () => [],
	scheduleBackup: mocks.scheduleBackup,
}));
vi.mock("@skyline/server/utils/process/execAsync", () => ({ execAsync: mocks.execAsync }));

const { backupOverview, panelBackup, setupPanelBackup } = await import("@skyline/server/skyline/backup-storage");

const panelRow = (destinationId: string, organizationId = "org-1") => ({
	backupId: `panel-${destinationId}`,
	databaseType: "web-server",
	appName: "backup-panel1",
	prefix: "skyline-panel",
	schedule: "0 3 * * *",
	enabled: true,
	database: "skyline",
	destinationId,
	keepLatestCount: 14,
	serviceName: null,
	metadata: null,
	includeEncryptionKey: true,
	destination: { organizationId, name: destinationId },
	deployments: [{ deploymentId: "d1", status: "done", createdAt: "2026-11-22T03:00:00.000Z", errorMessage: null }],
});

beforeEach(() => {
	vi.clearAllMocks();
	mocks.storage = { destinationId: "skyline-dest", bucket: "skyline-backups" };
	mocks.volumeBackups.mockResolvedValue([]);
});

describe("backupOverview", () => {
	it("names the panel backup instead of an unknown service", async () => {
		mocks.backups.mockResolvedValue([panelRow("skyline-dest")]);
		mocks.execAsync.mockResolvedValue({
			stdout: JSON.stringify([{ Path: "backup-panel1/skyline-panel/webserver-backup-1.zip", Name: "webserver-backup-1.zip", Size: 8_300_000, ModTime: "2026-11-22T03:00:10Z" }]),
		});
		const r = await backupOverview("org-1");
		expect(r.runs).toEqual([expect.objectContaining({ service: "Skyline panel", kind: "panel" })]);
		expect(r.storage?.folders).toEqual([{ name: "Skyline panel", bytes: 8_300_000, files: 1 }]);
	});
});

describe("panelBackup", () => {
	it("prefers the backup on the Skyline storage and ignores other workspaces", async () => {
		mocks.backups.mockResolvedValue([panelRow("other-org-dest", "org-2"), panelRow("s3-offsite"), panelRow("skyline-dest")]);
		const r = await panelBackup("org-1");
		expect(r.storageConfigured).toBe(true);
		expect(r.backup?.destinationId).toBe("skyline-dest");
		expect(r.backup?.runs).toHaveLength(1);
	});

	it("is empty when the workspace has no panel backup", async () => {
		mocks.backups.mockResolvedValue([panelRow("other-org-dest", "org-2")]);
		expect((await panelBackup("org-1")).backup).toBeNull();
	});
});

describe("setupPanelBackup", () => {
	it("needs the Skyline storage", async () => {
		mocks.storage = null;
		await expect(setupPanelBackup("org-1", "user-1")).rejects.toThrow("Set up the Skyline storage first");
	});

	it("refuses a second panel backup", async () => {
		mocks.backups.mockResolvedValue([panelRow("skyline-dest")]);
		await expect(setupPanelBackup("org-1", "user-1")).rejects.toThrow("already set up");
		expect(mocks.createBackup).not.toHaveBeenCalled();
	});

	it("creates and schedules the daily backup with the production defaults", async () => {
		mocks.backups.mockResolvedValue([]);
		mocks.createBackup.mockResolvedValue({ backupId: "new-panel" });
		mocks.findBackupById.mockResolvedValue({ backupId: "new-panel" });
		await setupPanelBackup("org-1", "user-1");
		expect(mocks.createBackup).toHaveBeenCalledWith({
			schedule: "0 3 * * *",
			prefix: "skyline-panel",
			database: "skyline",
			keepLatestCount: 14,
			enabled: true,
			destinationId: "skyline-dest",
			databaseType: "web-server",
			backupType: "database",
			userId: "user-1",
			includeEncryptionKey: true,
		});
		expect(mocks.scheduleBackup).toHaveBeenCalledWith({ backupId: "new-panel" });
	});
});
