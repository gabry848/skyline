import { sql } from "drizzle-orm";
import {
	bigint,
	index,
	integer,
	jsonb,
	pgSchema,
	primaryKey,
	real,
	text,
	timestamp,
} from "drizzle-orm/pg-core";
import { db } from "../db";

// Skyline keeps its own tables in a separate Postgres schema, outside Dokploy's drizzle
// migrations: the engine's migrator must never see them, and upstream merges stay clean.
export const skyline = pgSchema("skyline");

export const skylineSettings = skyline.table("settings", {
	key: text("key").primaryKey(),
	value: jsonb("value").notNull(),
	updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

const metricColumns = {
	serverId: text("server_id").notNull(),
	scope: text("scope").notNull(),
	ts: timestamp("ts", { withTimezone: true }).notNull(),
	cpu: real("cpu"),
	cpuMax: real("cpu_max"),
	/** vCPUs available to the scope (host only). */
	cores: real("cores"),
	iowait: real("iowait"),
	mem: bigint("mem", { mode: "number" }),
	memMax: bigint("mem_max", { mode: "number" }),
	memLimit: bigint("mem_limit", { mode: "number" }),
	netRx: real("net_rx"),
	netTx: real("net_tx"),
	diskRead: real("disk_read"),
	diskWrite: real("disk_write"),
	diskUsed: bigint("disk_used", { mode: "number" }),
	diskTotal: bigint("disk_total", { mode: "number" }),
	containers: integer("containers"),
};

/** One row per sample (every 15–30 s), kept for 24 hours. */
export const metricRaw = skyline.table("metric_raw", metricColumns, (t) => ({
	pk: primaryKey({ columns: [t.serverId, t.scope, t.ts] }),
	tsIdx: index("metric_raw_ts_idx").on(t.ts),
}));

/** 5-minute averages (and maxima for CPU and memory), kept for the metrics retention. */
export const metric5m = skyline.table("metric_5m", metricColumns, (t) => ({
	pk: primaryKey({ columns: [t.serverId, t.scope, t.ts] }),
	tsIdx: index("metric_5m_ts_idx").on(t.ts),
}));

export type MetricRow = typeof metricRaw.$inferInsert;

/** Outgoing TCP connections seen between services (or to outside addresses), sampled every minute. */
export const netFlows = skyline.table(
	"net_flows",
	{
		serverId: text("server_id").notNull(),
		ts: timestamp("ts", { withTimezone: true }).notNull(),
		src: text("src").notNull(),
		dst: text("dst"),
		dstAddr: text("dst_addr").notNull(),
		dstPort: integer("dst_port").notNull(),
		connections: integer("connections").notNull(),
	},
	(t) => ({
		srcIdx: index("net_flows_src_idx").on(t.src, t.ts),
		dstIdx: index("net_flows_dst_idx").on(t.dst, t.ts),
	}),
);

/** Small per-entity settings Skyline adds on top of Dokploy (region of a server, PR environments, layouts). */
export const entitySettings = skyline.table(
	"entity_settings",
	{
		entityType: text("entity_type").notNull(),
		entityId: text("entity_id").notNull(),
		key: text("key").notNull(),
		value: jsonb("value").notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(t) => ({ pk: primaryKey({ columns: [t.entityType, t.entityId, t.key] }) }),
);

/** Changes staged in a project and not applied yet; `op` is a serialisable API call. */
export const stagedChanges = skyline.table(
	"staged_changes",
	{
		id: text("id").primaryKey(),
		organizationId: text("organization_id").notNull(),
		userId: text("user_id").notNull(),
		projectId: text("project_id").notNull(),
		environmentId: text("environment_id"),
		serviceKey: text("service_key"),
		label: text("label").notNull(),
		detail: jsonb("detail"),
		op: jsonb("op").notNull(),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(t) => ({ projectIdx: index("staged_changes_project_idx").on(t.projectId, t.environmentId) }),
);

/** Database dumps taken by PR Environments, restored into the development environment's databases. */
export const dbSnapshots = skyline.table(
	"db_snapshots",
	{
		id: text("id").primaryKey(),
		projectId: text("project_id").notNull(),
		environmentId: text("environment_id").notNull(),
		label: text("label"),
		status: text("status").notNull(),
		error: text("error"),
		items: jsonb("items").notNull(),
		createdBy: text("created_by"),
		createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(t) => ({ projectIdx: index("db_snapshots_project_idx").on(t.projectId) }),
);

const metricDdl = (name: string) => `
CREATE TABLE IF NOT EXISTS skyline.${name} (
	server_id text NOT NULL,
	scope text NOT NULL,
	ts timestamptz NOT NULL,
	cpu real, cpu_max real, cores real, iowait real,
	mem bigint, mem_max bigint, mem_limit bigint,
	net_rx real, net_tx real, disk_read real, disk_write real,
	disk_used bigint, disk_total bigint, containers integer,
	PRIMARY KEY (server_id, scope, ts)
);
CREATE INDEX IF NOT EXISTS ${name}_ts_idx ON skyline.${name} (ts);`;

const MIGRATIONS: { id: number; sql: string }[] = [
	{
		id: 1,
		sql: `
CREATE TABLE IF NOT EXISTS skyline.settings (
	key text PRIMARY KEY,
	value jsonb NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now()
);
${metricDdl("metric_raw")}
${metricDdl("metric_5m")}`,
	},
	{
		id: 2,
		sql: `
CREATE TABLE IF NOT EXISTS skyline.entity_settings (
	entity_type text NOT NULL,
	entity_id text NOT NULL,
	key text NOT NULL,
	value jsonb NOT NULL,
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (entity_type, entity_id, key)
);
CREATE TABLE IF NOT EXISTS skyline.staged_changes (
	id text PRIMARY KEY,
	organization_id text NOT NULL,
	user_id text NOT NULL,
	project_id text NOT NULL,
	environment_id text,
	service_key text,
	label text NOT NULL,
	detail jsonb,
	op jsonb NOT NULL,
	created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staged_changes_project_idx ON skyline.staged_changes (project_id, environment_id);`,
	},
	{
		id: 3,
		sql: `
CREATE TABLE IF NOT EXISTS skyline.net_flows (
	server_id text NOT NULL,
	ts timestamptz NOT NULL,
	src text NOT NULL,
	dst text,
	dst_addr text NOT NULL,
	dst_port integer NOT NULL,
	connections integer NOT NULL
);
CREATE INDEX IF NOT EXISTS net_flows_src_idx ON skyline.net_flows (src, ts);
CREATE INDEX IF NOT EXISTS net_flows_dst_idx ON skyline.net_flows (dst, ts);
CREATE INDEX IF NOT EXISTS net_flows_ts_idx ON skyline.net_flows (ts);`,
	},
	{
		id: 4,
		sql: `
CREATE TABLE IF NOT EXISTS skyline.db_snapshots (
	id text PRIMARY KEY,
	project_id text NOT NULL,
	environment_id text NOT NULL,
	label text,
	status text NOT NULL,
	error text,
	items jsonb NOT NULL,
	created_by text,
	created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS db_snapshots_project_idx ON skyline.db_snapshots (project_id);`,
	},
];

let ensured: Promise<void> | undefined;

/** Creates or upgrades the skyline schema. Safe to call many times and from many processes. */
export const ensureSkylineSchema = () => {
	ensured ??= (async () => {
		const [found] = await db.execute(
			sql`SELECT to_regclass('skyline.schema_migrations') IS NOT NULL AS ok`,
		);
		if (!found?.ok) {
			await db.execute(sql.raw("CREATE SCHEMA IF NOT EXISTS skyline"));
			await db.execute(
				sql.raw(
					"CREATE TABLE IF NOT EXISTS skyline.schema_migrations (id integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
				),
			);
		}
		for (const m of MIGRATIONS) {
			await db.transaction(async (tx) => {
				// Serialises concurrent boots; the lock is released at commit.
				await tx.execute(sql`SELECT pg_advisory_xact_lock(7469101)`);
				const done = await tx.execute(
					sql`SELECT 1 FROM skyline.schema_migrations WHERE id = ${m.id}`,
				);
				if (done.length) return;
				await tx.execute(sql.raw(m.sql));
				await tx.execute(
					sql`INSERT INTO skyline.schema_migrations (id) VALUES (${m.id})`,
				);
			});
		}
	})().catch((error) => {
		ensured = undefined;
		throw error;
	});
	return ensured;
};
