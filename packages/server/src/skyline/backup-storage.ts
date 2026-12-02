import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { docker as localDocker } from "../constants";
import { db } from "../db";
import { backups, destinations } from "../db/schema";
import { createBackup, findBackupById } from "../services/backup";
import { getS3Credentials, scheduleBackup } from "../utils/backups/utils";
import { execAsync } from "../utils/process/execAsync";
import { getRemoteDocker } from "../utils/servers/remote-docker";
import { writeConfig, writeConfigRemote } from "../utils/traefik/application";
import { ensureSkylineSchema, skylineSettings } from "./db";
import { LOCAL_SERVER } from "./metrics/collector";

/* Skyline's own S3 storage for backups: a MinIO Swarm service outside every project, on one machine
   of the user's choice. Backups of every server can go to it. Services on the same machine reach it
   on the internal network; other machines need a public HTTPS host routed by that machine's Traefik. */

export const BACKUP_SERVICE = "skyline-backups";
export const BACKUP_VOLUME = "skyline-backups-data";
const BACKUP_IMAGE = "pgsty/minio:RELEASE.2026-08-04T00-00-00Z";
const BUCKET = "skyline-backups";
const KEY = "backupStorage";
const INTERNAL_ENDPOINT = `http://${BACKUP_SERVICE}:9000`;

export interface BackupStorage {
	serverId: string;
	destinationId: string;
	endpoint: string;
	publicHost: string | null;
	bucket: string;
	createdAt: string;
}

const read = async () => {
	await ensureSkylineSchema();
	const [row] = await db.select().from(skylineSettings).where(eq(skylineSettings.key, KEY));
	return (row?.value as BackupStorage | undefined) ?? null;
};

const write = async (v: BackupStorage) => {
	await db
		.insert(skylineSettings)
		.values({ key: KEY, value: v })
		.onConflictDoUpdate({ target: skylineSettings.key, set: { value: v, updatedAt: sql`now()` } });
};

const dockerFor = (serverId: string) => (serverId === LOCAL_SERVER ? Promise.resolve(localDocker) : getRemoteDocker(serverId));

const traefikRoute = (host: string) => `http:
  routers:
    ${BACKUP_SERVICE}-router:
      rule: Host(\`${host}\`)
      service: ${BACKUP_SERVICE}-service
      entryPoints: [websecure]
      tls:
        certResolver: letsencrypt
  services:
    ${BACKUP_SERVICE}-service:
      loadBalancer:
        servers:
          - url: ${INTERNAL_ENDPOINT}
        passHostHeader: true
`;

const waitHealthy = async (endpoint: string) => {
	const until = Date.now() + 180_000;
	let last = "";
	while (Date.now() < until) {
		try {
			const r = await fetch(`${endpoint}/minio/health/live`, { signal: AbortSignal.timeout(5000) });
			if (r.ok) return;
			last = `HTTP ${r.status}`;
		} catch (e) {
			last = e instanceof Error ? e.message : String(e);
		}
		await new Promise((res) => setTimeout(res, 3000));
	}
	throw new Error(`Backup storage did not answer at ${endpoint} (${last})`);
};

export const getBackupStorage = read;

export const setupBackupStorage = async (input: {
	organizationId: string;
	serverId: string;
	/** Required when the storage is on another machine or other machines must reach it. */
	publicHost?: string | null;
}) => {
	if (await read()) throw new Error("Skyline backup storage is already set up");
	const local = input.serverId === LOCAL_SERVER;
	const publicHost = input.publicHost?.trim() || null;
	if (!local && !publicHost) throw new Error("Storage on another machine needs a public host that points to it");

	const accessKey = `skyline${randomBytes(6).toString("hex")}`;
	const secretKey = randomBytes(24).toString("base64url");
	const d = await dockerFor(input.serverId);
	await d.createService({
		Name: BACKUP_SERVICE,
		Labels: { "skyline.internal": "backup-storage" },
		TaskTemplate: {
			ContainerSpec: {
				Image: BACKUP_IMAGE,
				Args: ["server", "/data"],
				Env: [`MINIO_ROOT_USER=${accessKey}`, `MINIO_ROOT_PASSWORD=${secretKey}`],
				Mounts: [{ Type: "volume", Source: BACKUP_VOLUME, Target: "/data" }],
			},
			Networks: [{ Target: "dokploy-network" }],
			RestartPolicy: { Condition: "any" },
			Placement: { Constraints: ["node.role==manager"] },
		},
		Mode: { Replicated: { Replicas: 1 } },
	});

	try {
		return await finishSetup({ ...input, local, publicHost, accessKey, secretKey });
	} catch (error) {
		await d.getService(BACKUP_SERVICE).remove().catch(() => {});
		throw error;
	}
};

const finishSetup = async (input: {
	organizationId: string;
	serverId: string;
	local: boolean;
	publicHost: string | null;
	accessKey: string;
	secretKey: string;
}) => {
	const { local, publicHost, accessKey, secretKey } = input;
	if (publicHost) {
		if (local) writeConfig(BACKUP_SERVICE, traefikRoute(publicHost));
		else await writeConfigRemote(input.serverId, BACKUP_SERVICE, traefikRoute(publicHost));
	}
	// Overridable for local development, where the dashboard is not on the Docker network.
	const endpoint = process.env.SKYLINE_BACKUP_ENDPOINT || (local ? INTERNAL_ENDPOINT : `https://${publicHost}`);
	await waitHealthy(endpoint);

	const [dest] = await db
		.insert(destinations)
		.values({
			name: "Skyline backup storage",
			provider: "Minio",
			accessKey,
			secretAccessKey: secretKey,
			bucket: BUCKET,
			region: "us-east-1",
			endpoint,
			additionalFlags: [],
			organizationId: input.organizationId,
		})
		.returning();
	const flags = getS3Credentials(dest!).filter((f) => f !== "--s3-no-check-bucket").join(" ");
	await execAsync(`rclone mkdir ${flags} :s3:${BUCKET}`);

	const stored: BackupStorage = {
		serverId: input.serverId,
		destinationId: dest!.destinationId,
		endpoint,
		publicHost,
		bucket: BUCKET,
		createdAt: new Date().toISOString(),
	};
	await write(stored);
	return stored;
};

export const backupStorageStatus = async () => {
	const s = await read();
	if (!s) return { configured: false as const };
	try {
		const d = await dockerFor(s.serverId);
		const tasks = await d.listTasks({ filters: JSON.stringify({ service: [BACKUP_SERVICE], "desired-state": ["running"] }) });
		const running = tasks.some((t) => t.Status?.State === "running");
		return { configured: true as const, ...s, running, state: tasks[0]?.Status?.State ?? "missing" };
	} catch (e) {
		return { configured: true as const, ...s, running: false, state: e instanceof Error ? e.message : String(e) };
	}
};

/** Bytes stored in the bucket, read with rclone through the same credentials the backups use. */
export const backupStorageUsage = async () => {
	const s = await read();
	if (!s) return null;
	const [dest] = await db.select().from(destinations).where(eq(destinations.destinationId, s.destinationId));
	if (!dest) return null;
	const flags = getS3Credentials(dest).join(" ");
	const { stdout } = await execAsync(`rclone size --json ${flags} :s3:${s.bucket}`);
	const r = JSON.parse(stdout) as { count: number; bytes: number };
	return { objects: r.count, bytes: r.bytes };
};

const PANEL_LABEL = "Skyline panel";

type Owner = { name: string; appName: string } | null | undefined;
const ownerOf = (b: Record<string, unknown>) =>
	(["postgres", "mysql", "mariadb", "mongo", "libsql", "redis", "application", "compose"] as const)
		.map((k) => b[k] as Owner)
		.find(Boolean);

/** Recent backup runs of the organization and, when the Skyline storage is set up, what it holds per service. */
export const backupOverview = async (organizationId: string) => {
	const own = { columns: { name: true, appName: true } } as const;
	const [dbBackups, volBackups] = await Promise.all([
		db.query.backups.findMany({
			with: {
				destination: { columns: { organizationId: true, name: true } },
				postgres: own,
				mysql: own,
				mariadb: own,
				mongo: own,
				libsql: own,
				compose: own,
				deployments: { columns: { deploymentId: true, status: true, createdAt: true, errorMessage: true }, orderBy: (d, { desc }) => desc(d.createdAt), limit: 20 },
			},
		}),
		db.query.volumeBackups.findMany({
			with: {
				destination: { columns: { organizationId: true, name: true } },
				application: own,
				postgres: own,
				mysql: own,
				mariadb: own,
				mongo: own,
				redis: own,
				libsql: own,
				compose: own,
				deployments: { columns: { deploymentId: true, status: true, createdAt: true, errorMessage: true }, orderBy: (d, { desc }) => desc(d.createdAt), limit: 20 },
			},
		}),
	]);
	const names = new Map<string, string>();
	const runs: { id: string; status: string | null; createdAt: string; error: string | null; service: string; kind: "database" | "volume" | "panel"; prefix: string; destination: string }[] = [];
	for (const [kind, list] of [["database", dbBackups], ["volume", volBackups]] as const) {
		for (const b of list) {
			if (b.destination?.organizationId !== organizationId) continue;
			const o = ownerOf(b as unknown as Record<string, unknown>);
			const panel = "databaseType" in b && b.databaseType === "web-server";
			if (o) names.set(o.appName, o.name);
			else if (panel && b.appName) names.set(b.appName, PANEL_LABEL);
			for (const d of b.deployments) {
				runs.push({ id: d.deploymentId, status: d.status, createdAt: d.createdAt, error: d.errorMessage, service: o?.name ?? (panel ? PANEL_LABEL : "Unknown service"), kind: panel ? "panel" : kind, prefix: b.prefix, destination: b.destination.name });
			}
		}
	}
	runs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

	let storage: { folders: { name: string; bytes: number; files: number }[]; latest: { name: string; service: string; bytes: number; modTime: string }[] } | null = null;
	const s = await read();
	const [dest] = s ? await db.select().from(destinations).where(eq(destinations.destinationId, s.destinationId)) : [];
	if (s && dest?.organizationId === organizationId) {
		try {
			const { stdout } = await execAsync(`rclone lsjson -R --files-only --no-mimetype ${getS3Credentials(dest).join(" ")} :s3:${s.bucket}`, { maxBuffer: 64 * 1024 * 1024 });
			const files = JSON.parse(stdout) as { Path: string; Name: string; Size: number; ModTime: string }[];
			const byFolder = new Map<string, { bytes: number; files: number }>();
			const label = (path: string) => {
				const top = path.split("/")[0] ?? path;
				return names.get(top) ?? names.get(top.split("_")[0] ?? top) ?? top;
			};
			for (const f of files) {
				const k = label(f.Path);
				const cur = byFolder.get(k) ?? { bytes: 0, files: 0 };
				cur.bytes += f.Size;
				cur.files += 1;
				byFolder.set(k, cur);
			}
			storage = {
				folders: [...byFolder].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.bytes - a.bytes),
				latest: [...files]
					.sort((a, b) => Date.parse(b.ModTime) - Date.parse(a.ModTime))
					.slice(0, 8)
					.map((f) => ({ name: f.Name, service: label(f.Path), bytes: f.Size, modTime: f.ModTime })),
			};
		} catch {
			storage = null;
		}
	}
	return { runs: runs.slice(0, 12), storage, storageConfigured: !!s };
};

// The values the production panel backup was created with: daily at 03:00 UTC, the last 14 kept.
const PANEL_DEFAULTS = { schedule: "0 3 * * *", prefix: "skyline-panel", database: "skyline", keepLatestCount: 14 };

/** The backup of Skyline itself (its database and /etc/dokploy), preferring the one on the Skyline storage. */
export const panelBackup = async (organizationId: string) => {
	const s = await read();
	const rows = await db.query.backups.findMany({
		where: eq(backups.databaseType, "web-server"),
		with: {
			destination: { columns: { organizationId: true, name: true } },
			deployments: {
				columns: { deploymentId: true, status: true, createdAt: true, startedAt: true, finishedAt: true, errorMessage: true },
				orderBy: (d, { desc }) => desc(d.createdAt),
				limit: 5,
			},
		},
	});
	const own = rows.filter((b) => b.destination?.organizationId === organizationId);
	const b = own.find((x) => x.destinationId === s?.destinationId) ?? own[0];
	return {
		storageConfigured: !!s,
		backup: b
			? {
					backupId: b.backupId,
					schedule: b.schedule,
					enabled: b.enabled ?? false,
					prefix: b.prefix,
					database: b.database,
					databaseType: b.databaseType,
					destinationId: b.destinationId,
					destination: b.destination.name,
					keepLatestCount: b.keepLatestCount,
					serviceName: b.serviceName,
					metadata: b.metadata,
					includeEncryptionKey: b.includeEncryptionKey,
					runs: b.deployments,
				}
			: null,
	};
};

export const setupPanelBackup = async (organizationId: string, userId: string) => {
	const s = await read();
	if (!s) throw new Error("Set up the Skyline storage first");
	const [dest] = await db.select().from(destinations).where(eq(destinations.destinationId, s.destinationId));
	if (dest?.organizationId !== organizationId) throw new Error("The Skyline storage belongs to another workspace");
	if ((await panelBackup(organizationId)).backup) throw new Error("The panel backup is already set up");
	const created = await createBackup({
		...PANEL_DEFAULTS,
		enabled: true,
		destinationId: s.destinationId,
		databaseType: "web-server",
		backupType: "database",
		userId,
		includeEncryptionKey: true,
	});
	scheduleBackup(await findBackupById(created.backupId));
	return { backupId: created.backupId };
};
