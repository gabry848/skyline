import {
	ExecError,
	execAsync,
	execAsyncRemote,
	findMariadbById,
	findMongoById,
	findMountById,
	findMySqlById,
	findPostgresById,
	findRedisById,
	getServiceContainer,
} from "@skyline/server";
import {
	checkServiceAccess,
	checkServicePermissionAndAccess,
} from "@skyline/server/services/permission";
import { TRPCError } from "@trpc/server";
import { quote } from "shell-quote";
import { z } from "zod";
import { protectedProcedure } from "@/server/api/trpc";
import { audit } from "@/server/api/utils/audit";

const DB_TYPES = ["postgres", "mysql", "mariadb", "mongo", "redis"] as const;
type DbType = (typeof DB_TYPES)[number];

type Db = {
	type: DbType;
	appName: string;
	serverId: string | null;
	user: string;
	password: string;
	database: string;
};

export type DbColumn = { name: string; type?: string | null };
export type DbTableItem = {
	schema: string | null;
	name: string;
	type: string;
	rows: number | null;
	bytes: number | null;
	ttl?: number | null;
};
export type DbStatCard = {
	label: string;
	value: string;
	sub?: string;
	good?: boolean;
};
export type DbExtension = {
	name: string;
	version: string | null;
	comment: string | null;
};
export type DbQueryStat = {
	query: string;
	calls: number;
	totalMs: number;
	meanMs: number;
};

const MAX_ROWS = 500;
const MAX_OUTPUT = 16 * 1024 * 1024;

const loadDb = async (
	type: DbType,
	id: string,
	organizationId: string,
): Promise<Db> => {
	const row = (type === "postgres"
		? await findPostgresById(id)
		: type === "mysql"
			? await findMySqlById(id)
			: type === "mariadb"
				? await findMariadbById(id)
				: type === "mongo"
					? await findMongoById(id)
					: await findRedisById(id)) as unknown as Record<string, unknown> & {
		appName: string;
		serverId: string | null;
		databasePassword: string;
		environment: { project: { organizationId: string } };
	};
	if (row.environment.project.organizationId !== organizationId) {
		throw new TRPCError({
			code: "UNAUTHORIZED",
			message: "You are not authorized to access this database",
		});
	}
	return {
		type,
		appName: row.appName,
		serverId: row.serverId ?? null,
		user: String(row.databaseUser ?? (type === "redis" ? "default" : "")),
		password: row.databasePassword,
		database: String(row.databaseName ?? ""),
	};
};

const cleanError = (raw: string) => {
	const lines = raw
		.split("\n")
		.map((l) => l.trim())
		.filter(
			(l) =>
				l &&
				!/^-+$/.test(l) &&
				!/^(mysql|mariadb): \[Warning\]/.test(l) &&
				!/^(LINE \d+:|\^$)/.test(l),
		);
	const errors = lines.filter((l) =>
		/^(ERROR|ERR |WRONGTYPE|NOAUTH|\(error\)|Mongo\w*Error|SyntaxError|TypeError)/.test(
			l,
		),
	);
	return (errors.length ? errors : lines).slice(0, 4).join("\n").slice(0, 600);
};

const run = async (serverId: string | null, command: string) => {
	try {
		const { stdout } = serverId
			? await execAsyncRemote(serverId, command)
			: await execAsync(command, { maxBuffer: MAX_OUTPUT });
		return stdout;
	} catch (e) {
		if (e instanceof ExecError) {
			throw new TRPCError({
				code: "BAD_REQUEST",
				message: cleanError(e.stderr || e.stdout || "") || "Command failed",
				cause: { exitCode: e.exitCode },
			});
		}
		throw e;
	}
};

// Arguments go through docker exec without a shell inside the container. MySQL and Redis read the
// password from env (MYSQL_PWD / REDISCLI_AUTH); mongosh has no such option and takes -p.
const execIn = async (
	db: Db,
	argv: string[],
	env: Record<string, string> = {},
) => {
	const container = await getServiceContainer(db.appName, db.serverId);
	if (!container) {
		throw new TRPCError({
			code: "PRECONDITION_FAILED",
			message: "The database container is not running",
		});
	}
	const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
	return run(
		db.serverId,
		quote(["docker", "exec", ...envArgs, container.Id, ...argv]),
	);
};

/* A single read-only statement: the wrappers below append their own SQL after the user's. */
const singleStatement = (sql: string) => {
	const s = sql.trim().replace(/;+\s*$/, "");
	if (s.includes(";")) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Run one statement at a time (no ';' inside the query)",
		});
	}
	return s;
};

const num = (v: unknown) =>
	v === null || v === undefined || v === "" ? null : Number(v);
const pct = (a: number, b: number) =>
	b > 0 ? `${Math.round((a / b) * 100)}%` : "0%";
const human = (bytes: number | null) => {
	if (bytes === null || Number.isNaN(bytes)) return "—";
	const u = ["B", "KB", "MB", "GB", "TB"];
	let i = 0;
	let v = bytes;
	while (v >= 1024 && i < u.length - 1) {
		v /= 1024;
		i++;
	}
	return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
};
const uptime = (s: number) => {
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
};

const pgIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;
const pgLit = (s: string) => `'${s.replace(/'/g, "''")}'`;

const pg = async (db: Db, sql: string) => {
	const out = await execIn(
		db,
		[
			"psql",
			"-X",
			"-q",
			"-A",
			"-t",
			"-v",
			"ON_ERROR_STOP=1",
			"-U",
			db.user,
			"-d",
			db.database,
			"-c",
			sql,
		],
		{
			PGOPTIONS:
				"-c default_transaction_read_only=on -c statement_timeout=15000",
		},
	);
	return JSON.parse(out.trim() || "null");
};

const pgTables = async (db: Db): Promise<DbTableItem[]> =>
	(await pg(
		db,
		`SELECT coalesce(json_agg(t ORDER BY t.schema, t.name), '[]') FROM (
			SELECT n.nspname AS schema, c.relname AS name,
				CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' WHEN 'p' THEN 'partitioned table' ELSE 'table' END AS type,
				CASE WHEN c.relkind = 'v' THEN NULL
					WHEN c.reltuples < 100000 THEN (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::bigint
					ELSE c.reltuples::bigint END AS rows,
				pg_total_relation_size(c.oid) AS bytes
			FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			WHERE c.relkind IN ('r','p','v','m') AND NOT c.relispartition
				AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
		) t`,
	)) as DbTableItem[];

const pgRows = async (
	db: Db,
	schema: string,
	table: string,
	page: number,
	size: number,
	sort?: { column: string; dir: "asc" | "desc" },
) => {
	const ident = `${pgIdent(schema)}.${pgIdent(table)}`;
	const lit = pgLit(ident);
	const order = sort
		? ` ORDER BY ${pgIdent(sort.column)} ${sort.dir === "desc" ? "DESC" : "ASC"} NULLS LAST`
		: "";
	const res = (await pg(
		db,
		`SELECT json_build_object(
			'columns', (SELECT coalesce(json_agg(json_build_object('name', a.attname, 'type', format_type(a.atttypid, a.atttypmod)) ORDER BY a.attnum), '[]')
				FROM pg_attribute a WHERE a.attrelid = ${lit}::regclass AND a.attnum > 0 AND NOT a.attisdropped),
			'rows', (SELECT coalesce(json_agg(r), '[]') FROM (SELECT * FROM ${ident}${order} LIMIT ${size} OFFSET ${page * size}) r),
			'total', coalesce((SELECT CASE WHEN reltuples > 500000 THEN reltuples::bigint END FROM pg_class WHERE oid = ${lit}::regclass), (SELECT count(*) FROM ${ident}))
		)`,
	)) as { columns: DbColumn[]; rows: Record<string, unknown>[]; total: number };
	return {
		columns: res.columns,
		rows: res.rows.map((r) => res.columns.map((c) => r[c.name] ?? null)),
		total: num(res.total),
	};
};

const objectsToRows = (objs: Record<string, unknown>[]) => {
	const names: string[] = [];
	for (const o of objs)
		for (const k of Object.keys(o)) if (!names.includes(k)) names.push(k);
	return {
		columns: names.map((name) => ({ name })),
		rows: objs.map((o) => names.map((n) => o[n] ?? null)),
	};
};

const pgSql = async (db: Db, sql: string) => {
	const s = singleStatement(sql);
	if (!/^\s*(select|with|values|table)\b/i.test(s)) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Only read queries (SELECT, WITH, VALUES, TABLE) run here. Use the Console for anything else.",
		});
	}
	const objs = (await pg(
		db,
		`SELECT coalesce(json_agg(r), '[]') FROM (SELECT * FROM (\n${s}\n) q LIMIT ${MAX_ROWS + 1}) r`,
	)) as Record<string, unknown>[];
	return {
		...objectsToRows(objs.slice(0, MAX_ROWS)),
		total: objs.length,
		truncated: objs.length > MAX_ROWS,
	};
};

const pgStats = async (db: Db) => {
	const s = (await pg(
		db,
		`SELECT json_build_object(
			'max', current_setting('max_connections')::int,
			'total', count(*), 'active', count(*) FILTER (WHERE state = 'active'),
			'idle', count(*) FILTER (WHERE state = 'idle'),
			'idleInTxn', count(*) FILTER (WHERE state LIKE 'idle in transaction%'),
			'cacheHit', (SELECT round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) FROM pg_stat_database),
			'size', pg_database_size(current_database()),
			'pgss', EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements')
		) FROM pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()`,
	)) as {
		max: number;
		total: number;
		active: number;
		idle: number;
		idleInTxn: number;
		cacheHit: number | null;
		size: number;
		pgss: boolean;
	};
	let queries: DbQueryStat[] | null = null;
	if (s.pgss) {
		queries = await pg(
			db,
			`SELECT coalesce(json_agg(q), '[]') FROM (SELECT query, calls, round(total_exec_time::numeric, 2) AS "totalMs", round(mean_exec_time::numeric, 2) AS "meanMs" FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 10) q`,
		).catch(() => null);
	}
	const cards: DbStatCard[] = [
		{
			label: "Connections",
			value: pct(s.total, s.max),
			sub: `${s.total} / ${s.max}`,
			good: true,
		},
		{ label: "Active", value: String(s.active), good: true },
		{ label: "Idle", value: String(s.idle) },
		{ label: "Idle in Txn", value: String(s.idleInTxn) },
		{
			label: "Cache Hit",
			value: s.cacheHit === null ? "—" : `${s.cacheHit}%`,
			sub: `DB size ${human(s.size)}`,
			good: true,
		},
	];
	return { cards, pgss: s.pgss, queries };
};

const pgConfig = async (db: Db) => {
	const r = (await pg(
		db,
		`SELECT json_build_object(
			'version', current_setting('server_version'),
			'installed', (SELECT coalesce(json_agg(json_build_object('name', e.extname, 'version', e.extversion, 'comment', a.comment) ORDER BY e.extname), '[]')
				FROM pg_extension e LEFT JOIN pg_available_extensions a ON a.name = e.extname),
			'available', (SELECT coalesce(json_agg(json_build_object('name', name, 'version', default_version, 'comment', comment) ORDER BY name), '[]')
				FROM pg_available_extensions WHERE installed_version IS NULL)
		)`,
	)) as { version: string; installed: DbExtension[]; available: DbExtension[] };
	return {
		version: r.version,
		extensions: { installed: r.installed, available: r.available },
	};
};

const myIdent = (s: string) => `\`${s.replace(/`/g, "``")}\``;
const myLit = (s: string) =>
	`'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
const unescapeTsv = (v: string) =>
	v === "NULL"
		? null
		: v.replace(/\\(.)/g, (_, c: string) =>
				c === "n" ? "\n" : c === "t" ? "\t" : c === "0" ? "\0" : c,
			);

/* mysql -B prints each result set as a header line plus rows; an empty set prints nothing. */
const my = async (db: Db, sql: string) => {
	const guard =
		db.type === "mariadb"
			? "SET SESSION TRANSACTION READ ONLY; SET SESSION max_statement_time=15;"
			: "SET SESSION TRANSACTION READ ONLY; SET SESSION max_execution_time=15000;";
	const out = await execIn(
		db,
		[
			db.type === "mariadb" ? "mariadb" : "mysql",
			"-u",
			db.user,
			"-D",
			db.database,
			"-B",
			"-e",
			`${guard} ${sql}`,
		],
		{
			MYSQL_PWD: db.password,
		},
	);
	return out
		.split("\n")
		.filter((l, i, a) => !(l === "" && i === a.length - 1))
		.map((l) => l.split("\t").map(unescapeTsv));
};

const myTables = async (db: Db): Promise<DbTableItem[]> => {
	const lines = await my(
		db,
		"SELECT table_schema, table_name, table_type, table_rows, data_length + index_length FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name",
	);
	const items: DbTableItem[] = lines.slice(1).map((l) => ({
		schema: l[0] ?? null,
		name: l[1] ?? "",
		type: l[2] === "VIEW" ? "view" : "table",
		rows: num(l[3]),
		bytes: num(l[4]),
	}));
	// information_schema.table_rows is an InnoDB estimate; small tables get an exact count
	const small = items
		.filter((t) => t.type === "table" && (t.rows ?? 0) < 100000)
		.slice(0, 200);
	if (small.length) {
		const counts = await my(
			db,
			small
				.map(
					(t) =>
						`SELECT ${myLit(t.name)} AS n, COUNT(*) AS c FROM ${myIdent(t.name)}`,
				)
				.join(" UNION ALL "),
		);
		for (const [n, c] of counts.slice(1)) {
			const t = items.find((x) => x.name === n);
			if (t) t.rows = num(c);
		}
	}
	return items;
};

const myRows = async (
	db: Db,
	table: string,
	page: number,
	size: number,
	sort?: { column: string; dir: "asc" | "desc" },
) => {
	const order = sort
		? ` ORDER BY ${myIdent(sort.column)} ${sort.dir === "desc" ? "DESC" : "ASC"}`
		: "";
	const lines = await my(
		db,
		`SELECT COUNT(*) AS __total FROM ${myIdent(table)}; SELECT * FROM ${myIdent(table)}${order} LIMIT ${size} OFFSET ${page * size}`,
	);
	const total = num(lines[1]?.[0]);
	const typeLines = await my(
		db,
		`SELECT column_name, column_type FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ${myLit(table)} ORDER BY ordinal_position`,
	);
	const columns = typeLines
		.slice(1)
		.map((l) => ({ name: l[0] ?? "", type: l[1] ?? null }));
	return { columns, rows: lines.slice(3), total };
};

const mySql = async (db: Db, sql: string) => {
	const s = singleStatement(sql);
	if (!/^\s*(select|with|show|describe|desc|explain|values|table)\b/i.test(s)) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Only read statements (SELECT, SHOW, DESCRIBE, EXPLAIN) run here. Use the Console for anything else.",
		});
	}
	const lines = await my(db, s);
	const header = lines[0] ?? [];
	const rows = lines.slice(1);
	return {
		columns: header.map((name) => ({ name: name ?? "" })),
		rows: rows.slice(0, MAX_ROWS),
		total: rows.length,
		truncated: rows.length > MAX_ROWS,
	};
};

const myStats = async (db: Db) => {
	const lines = await my(
		db,
		`SELECT @@max_connections AS max, VERSION() AS v; SHOW GLOBAL STATUS WHERE Variable_name IN ('Threads_connected','Threads_running','Uptime','Questions','Slow_queries','Innodb_buffer_pool_read_requests','Innodb_buffer_pool_reads')`,
	);
	const max = Number(lines[1]?.[0] ?? 0);
	const st = Object.fromEntries(
		lines.slice(3).map((l) => [l[0], Number(l[1])]),
	) as Record<string, number>;
	const connected = Math.max(0, (st.Threads_connected ?? 1) - 1);
	const running = Math.max(0, (st.Threads_running ?? 1) - 1);
	const reqs = st.Innodb_buffer_pool_read_requests ?? 0;
	const hit =
		reqs > 0
			? (100 * (reqs - (st.Innodb_buffer_pool_reads ?? 0))) / reqs
			: null;
	const cards: DbStatCard[] = [
		{
			label: "Connections",
			value: pct(connected, max),
			sub: `${connected} / ${max}`,
			good: true,
		},
		{ label: "Running", value: String(running), good: true },
		{ label: "Idle", value: String(Math.max(0, connected - running)) },
		{
			label: "Slow Queries",
			value: String(st.Slow_queries ?? 0),
			sub: `Uptime ${uptime(st.Uptime ?? 0)}`,
		},
		{
			label: "Buffer Pool Hit",
			value: hit === null ? "—" : `${hit.toFixed(2)}%`,
			good: true,
		},
	];
	return { cards, pgss: null, queries: null, version: lines[1]?.[1] ?? null };
};

const MARK = "__RW__";
const mongo = async (db: Db, script: string) => {
	const out = await execIn(db, [
		"mongosh",
		"--quiet",
		"--norc",
		"-u",
		db.user,
		"-p",
		db.password,
		"--authenticationDatabase",
		"admin",
		"--eval",
		`print(${JSON.stringify(MARK)} + EJSON.stringify((() => { ${script} })(), { relaxed: true }))`,
	]);
	const line = out.split("\n").find((l) => l.startsWith(MARK));
	if (!line)
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: cleanError(out) || "Unexpected mongosh output",
		});
	return JSON.parse(line.slice(MARK.length));
};

const mongoTables = async (db: Db): Promise<DbTableItem[]> =>
	mongo(
		db,
		`const out = [];
		for (const d of db.adminCommand({ listDatabases: 1, nameOnly: true }).databases) {
			if (['admin', 'config', 'local'].includes(d.name)) continue;
			const s = db.getSiblingDB(d.name);
			for (const c of s.getCollectionInfos({}, { nameOnly: true })) {
				if (c.name.startsWith('system.')) continue;
				let n = null; let b = null;
				try { n = s.getCollection(c.name).estimatedDocumentCount(); } catch (e) {}
				try { b = s.runCommand({ collStats: c.name }).totalSize ?? null; } catch (e) {}
				out.push({ schema: d.name, name: c.name, type: c.type === 'view' ? 'view' : 'collection', rows: n, bytes: b });
			}
		}
		return out;`,
	);

const mongoFind = async (
	db: Db,
	database: string,
	collection: string,
	filter: string,
	page: number,
	size: number,
	sort?: { column: string; dir: "asc" | "desc" },
) => {
	const res = (await mongo(
		db,
		`const c = db.getSiblingDB(${JSON.stringify(database)}).getCollection(${JSON.stringify(collection)});
		const f = EJSON.parse(${JSON.stringify(filter)});
		const s = ${JSON.stringify(sort ? { [sort.column]: sort.dir === "desc" ? -1 : 1 } : {})};
		return { docs: c.find(f).sort(s).skip(${page * size}).limit(${size}).maxTimeMS(15000).toArray(), total: c.countDocuments(f, { maxTimeMS: 15000 }) };`,
	)) as { docs: Record<string, unknown>[]; total: number };
	return { ...objectsToRows(res.docs), total: res.total };
};

const mongoSql = async (db: Db, query: string, fallbackDb: string) => {
	const m = query
		.trim()
		.replace(/;+\s*$/, "")
		.match(
			/^db\.(?:getCollection\(\s*["']([^"']+)["']\s*\)|([A-Za-z0-9_$-][A-Za-z0-9_.$-]*?))\.(find|findOne|countDocuments)\(([\s\S]*)\)$/,
		);
	if (!m) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message:
				"Supported: db.<collection>.find({...}), findOne({...}) or countDocuments({...}) with a JSON filter",
		});
	}
	const collection = (m[1] ?? m[2]) as string;
	const filter = (m[4] ?? "").trim() || "{}";
	if (m[3] === "countDocuments") {
		const n = (await mongo(
			db,
			`return db.getSiblingDB(${JSON.stringify(fallbackDb)}).getCollection(${JSON.stringify(collection)}).countDocuments(EJSON.parse(${JSON.stringify(filter)}), { maxTimeMS: 15000 });`,
		)) as number;
		return {
			columns: [{ name: "count" }],
			rows: [[n]],
			total: 1,
			truncated: false,
		};
	}
	const r = await mongoFind(
		db,
		fallbackDb,
		collection,
		filter,
		0,
		m[3] === "findOne" ? 1 : MAX_ROWS,
	);
	return { ...r, truncated: (r.total ?? 0) > MAX_ROWS };
};

const mongoStats = async (db: Db) => {
	const s = (await mongo(
		db,
		"const s = db.serverStatus(); return { cur: s.connections.current, avail: s.connections.available, active: s.connections.active ?? null, uptime: s.uptime, mem: s.mem && s.mem.resident, ops: s.opcounters, version: s.version };",
	)) as {
		cur: number;
		avail: number;
		active: number | null;
		uptime: number;
		mem: number | null;
		ops: Record<string, number>;
		version: string;
	};
	const ops = Object.values(s.ops ?? {}).reduce(
		(a, b) => a + Number(b || 0),
		0,
	);
	const cards: DbStatCard[] = [
		{
			label: "Connections",
			value: pct(s.cur, s.cur + s.avail),
			sub: `${s.cur} / ${s.cur + s.avail}`,
			good: true,
		},
		{
			label: "Active",
			value: s.active === null ? "—" : String(s.active),
			good: true,
		},
		{
			label: "Operations",
			value: ops.toLocaleString("en-US"),
			sub: "since start",
		},
		{ label: "Memory", value: s.mem ? `${s.mem} MB` : "—", sub: "resident" },
		{ label: "Uptime", value: uptime(s.uptime ?? 0), good: true },
	];
	return { cards, pgss: null, queries: null, version: s.version };
};

const redisCli = (db: Db, args: string[]) =>
	execIn(db, ["redis-cli", "--no-auth-warning", "--raw", ...args], {
		REDISCLI_AUTH: db.password,
	});

const REDIS_SCAN = `local r = redis.call('SCAN', ARGV[1], 'MATCH', ARGV[2], 'COUNT', ARGV[3])
local items = {}
for i, k in ipairs(r[2]) do
	local t = redis.call('TYPE', k)['ok']
	local n = 1
	if t == 'hash' then n = redis.call('HLEN', k) elseif t == 'list' then n = redis.call('LLEN', k)
	elseif t == 'set' then n = redis.call('SCARD', k) elseif t == 'zset' then n = redis.call('ZCARD', k)
	elseif t == 'stream' then n = redis.call('XLEN', k) end
	items[i] = { k, t, redis.call('TTL', k), n }
end
return cjson.encode({ r[1], items })`;

const REDIS_VALUE = `local k = ARGV[1]
local t = redis.call('TYPE', k)['ok']
local v = {}
if t == 'string' then v = { redis.call('GET', k) }
elseif t == 'hash' then v = redis.call('HGETALL', k)
elseif t == 'list' then v = redis.call('LRANGE', k, ARGV[2], ARGV[3])
elseif t == 'set' then v = redis.call('SMEMBERS', k)
elseif t == 'zset' then v = redis.call('ZRANGE', k, ARGV[2], ARGV[3], 'WITHSCORES')
elseif t == 'stream' then v = redis.call('XRANGE', k, '-', '+', 'COUNT', ARGV[3] + 1) end
local n = 1
if t == 'hash' then n = redis.call('HLEN', k) elseif t == 'list' then n = redis.call('LLEN', k)
elseif t == 'set' then n = redis.call('SCARD', k) elseif t == 'zset' then n = redis.call('ZCARD', k)
elseif t == 'stream' then n = redis.call('XLEN', k) end
return cjson.encode({ t, v, n })`;

// cjson encodes an empty Lua table as {} instead of []
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

const redisTables = async (db: Db, cursor: string, match: string) => {
	const out = await redisCli(db, [
		"EVAL",
		REDIS_SCAN,
		"0",
		cursor,
		match || "*",
		"200",
	]);
	const [next, items] = JSON.parse(out.trim()) as [string, unknown];
	return {
		cursor: next === "0" ? null : next,
		items: arr<[string, string, number, number]>(items).map(
			([name, type, ttl, n]) => ({
				schema: null,
				name,
				type,
				rows: n,
				bytes: null,
				ttl: ttl >= 0 ? ttl : null,
			}),
		),
	};
};

const redisRows = async (db: Db, key: string, page: number, size: number) => {
	const out = await redisCli(db, [
		"EVAL",
		REDIS_VALUE,
		"0",
		key,
		String(page * size),
		String(page * size + size - 1),
	]);
	const [type, raw, total] = JSON.parse(out.trim()) as [
		string,
		unknown,
		number,
	];
	const v = arr<unknown>(raw);
	const pairs = (cols: [string, string]) => ({
		columns: cols.map((name) => ({ name })),
		rows: Array.from({ length: Math.floor(v.length / 2) }, (_, i) => [
			v[2 * i],
			v[2 * i + 1],
		]),
	});
	const res =
		type === "string"
			? { columns: [{ name: "value" }], rows: [[v[0] ?? null]] }
			: type === "hash"
				? pairs(["field", "value"])
				: type === "zset"
					? pairs(["member", "score"])
					: type === "list"
						? {
								columns: [{ name: "index" }, { name: "value" }],
								rows: v.map((x, i) => [page * size + i, x]),
							}
						: type === "stream"
							? {
									columns: [{ name: "id" }, { name: "fields" }],
									rows: v.slice(0, size).map((e) => arr<unknown>(e)),
								}
							: { columns: [{ name: "member" }], rows: v.map((x) => [x]) };
	return { ...res, total };
};

const REDIS_READ = new Set(
	"GET MGET STRLEN GETRANGE EXISTS TYPE TTL PTTL KEYS SCAN DBSIZE INFO HGET HMGET HGETALL HKEYS HVALS HLEN HEXISTS HSCAN LRANGE LLEN LINDEX SMEMBERS SCARD SISMEMBER SRANDMEMBER SSCAN ZRANGE ZRANGEBYSCORE ZREVRANGE ZCARD ZSCORE ZRANK ZSCAN XRANGE XREVRANGE XLEN XINFO PING TIME MEMORY OBJECT".split(
		" ",
	),
);

const tokenize = (s: string) => {
	const out: string[] = [];
	for (const m of s.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g))
		out.push(
			m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3] ?? ""),
		);
	return out;
};

const redisSql = async (db: Db, command: string) => {
	const args = tokenize(command.trim());
	const cmd = (args[0] ?? "").toUpperCase();
	if (
		!REDIS_READ.has(cmd) ||
		(cmd === "MEMORY" && (args[1] ?? "").toUpperCase() !== "USAGE") ||
		(cmd === "OBJECT" &&
			!/^(ENCODING|FREQ|IDLETIME|REFCOUNT)$/i.test(args[1] ?? ""))
	) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: `Only read commands run here (${cmd || "empty"} is not allowed). Use the Console for anything else.`,
		});
	}
	const out = await redisCli(db, [cmd, ...args.slice(1)]);
	const lines = out.replace(/\n$/, "").split("\n");
	return {
		columns: [{ name: "result" }],
		rows: lines.slice(0, MAX_ROWS).map((l) => [l]),
		total: lines.length,
		truncated: lines.length > MAX_ROWS,
	};
};

const redisStats = async (db: Db) => {
	const info = Object.fromEntries(
		(await redisCli(db, ["INFO"]))
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l.includes(":") && !l.startsWith("#"))
			.map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)]),
	) as Record<string, string>;
	const clients = Math.max(0, Number(info.connected_clients ?? 1) - 1);
	const maxc = Number(info.maxclients ?? 10000);
	const hits = Number(info.keyspace_hits ?? 0);
	const misses = Number(info.keyspace_misses ?? 0);
	const keys = Object.entries(info)
		.filter(([k]) => /^db\d+$/.test(k))
		.reduce((a, [, v]) => a + Number(/keys=(\d+)/.exec(v)?.[1] ?? 0), 0);
	const cards: DbStatCard[] = [
		{
			label: "Clients",
			value: pct(clients, maxc),
			sub: `${clients} / ${maxc}`,
			good: true,
		},
		{ label: "Keys", value: keys.toLocaleString("en-US"), good: true },
		{
			label: "Memory",
			value: info.used_memory_human ?? "—",
			sub:
				info.maxmemory_human && info.maxmemory_human !== "0B"
					? `max ${info.maxmemory_human}`
					: "no limit",
		},
		{
			label: "Ops/sec",
			value: info.instantaneous_ops_per_sec ?? "0",
			sub: `Uptime ${uptime(Number(info.uptime_in_seconds ?? 0))}`,
		},
		{
			label: "Hit Rate",
			value:
				hits + misses ? `${((100 * hits) / (hits + misses)).toFixed(2)}%` : "—",
			good: true,
		},
	];
	return {
		cards,
		pgss: null,
		queries: null,
		version: info.redis_version ?? null,
	};
};

const NOUN: Record<DbType, "tables" | "collections" | "keys"> = {
	postgres: "tables",
	mysql: "tables",
	mariadb: "tables",
	mongo: "collections",
	redis: "keys",
};

const sortSchema = z
	.object({ column: z.string().min(1).max(256), dir: z.enum(["asc", "desc"]) })
	.optional();

/* Read-only data browser for the service "Database" tab. Same access rule as <db>.one, which already
   returns the credentials to the caller: reading through them is no wider than that. */
/* Write access, used by the query editor in write mode and by Create table: the statement runs as the
   database owner with a 30 s timeout, outside the read-only session the browser uses. */
export const execWrite = async (db: Db, statement: string): Promise<string> => {
	if (db.type === "postgres") {
		return execIn(
			db,
			["psql", "-X", "-P", "pager=off", "-v", "ON_ERROR_STOP=1", "-U", db.user, "-d", db.database, "-c", statement],
			{ PGOPTIONS: "-c statement_timeout=30000" },
		);
	}
	if (db.type === "mysql" || db.type === "mariadb") {
		const guard = db.type === "mariadb" ? "SET SESSION max_statement_time=30;" : "SET SESSION max_execution_time=30000;";
		return execIn(
			db,
			[db.type === "mariadb" ? "mariadb" : "mysql", "-u", db.user, "-D", db.database, "-t", "-e", `${guard} ${statement}`],
			{ MYSQL_PWD: db.password },
		);
	}
	if (db.type === "mongo") {
		const result = await mongo(
			db,
			`const target = db.getSiblingDB(${JSON.stringify(db.database || "test")}); return (function (db) { return ${statement.trim().replace(/;+\s*$/, "")}; })(target);`,
		);
		return JSON.stringify(result ?? null, null, 2);
	}
	return redisCli(db, tokenize(statement.trim()));
};

export const rwDataProcedures = {
	dbExec: protectedProcedure
		.input(z.object({ type: z.enum(DB_TYPES), id: z.string().min(1), statement: z.string().min(1).max(100_000) }))
		.mutation(async ({ input, ctx }) => {
			await checkServicePermissionAndAccess(ctx, input.id, { service: ["create"] });
			const db = await loadDb(input.type, input.id, ctx.session.activeOrganizationId);
			const output = await execWrite(db, input.statement);
			await audit(ctx, {
				action: "run",
				resourceType: "service",
				resourceId: input.id,
				resourceName: `${input.type} statement`,
				metadata: { statement: input.statement.slice(0, 2000) },
			});
			return { output: output.length > 200_000 ? `${output.slice(0, 200_000)}\n…` : output };
		}),

	dbQuery: protectedProcedure
		.input(
			z.object({
				type: z.enum(DB_TYPES),
				id: z.string().min(1),
				action: z.enum(["tables", "rows", "sql", "stats", "config"]),
				schema: z.string().max(256).nullish(),
				table: z.string().max(1024).optional(),
				page: z.number().int().min(0).max(1_000_000).default(0),
				pageSize: z.number().int().min(1).max(200).default(50),
				sort: sortSchema,
				sql: z.string().max(20_000).optional(),
				cursor: z.string().regex(/^\d+$/).max(40).optional(),
				match: z.string().max(256).optional(),
			}),
		)
		.query(async ({ input, ctx }) => {
			await checkServiceAccess(ctx, input.id, "read");
			const db = await loadDb(
				input.type,
				input.id,
				ctx.session.activeOrganizationId,
			);
			const t = input.type;
			const sql = t === "postgres" || t === "mysql" || t === "mariadb";

			if (input.action === "tables") {
				if (t === "redis") {
					const r = await redisTables(
						db,
						input.cursor ?? "0",
						input.match ?? "*",
					);
					return {
						kind: "tables" as const,
						noun: NOUN[t],
						items: r.items,
						cursor: r.cursor,
					};
				}
				const items =
					t === "postgres"
						? await pgTables(db)
						: t === "mongo"
							? await mongoTables(db)
							: await myTables(db);
				return { kind: "tables" as const, noun: NOUN[t], items, cursor: null };
			}

			if (input.action === "rows") {
				if (!input.table)
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "table is required",
					});
				const r =
					t === "postgres"
						? await pgRows(
								db,
								input.schema || "public",
								input.table,
								input.page,
								input.pageSize,
								input.sort,
							)
						: t === "mongo"
							? await mongoFind(
									db,
									input.schema || "test",
									input.table,
									"{}",
									input.page,
									input.pageSize,
									input.sort,
								)
							: t === "redis"
								? await redisRows(db, input.table, input.page, input.pageSize)
								: await myRows(
										db,
										input.table,
										input.page,
										input.pageSize,
										input.sort,
									);
				return { kind: "rows" as const, ...r, truncated: false };
			}

			if (input.action === "sql") {
				if (!input.sql?.trim())
					throw new TRPCError({ code: "BAD_REQUEST", message: "Empty query" });
				const r =
					t === "postgres"
						? await pgSql(db, input.sql)
						: t === "mongo"
							? await mongoSql(db, input.sql, input.schema || "test")
							: t === "redis"
								? await redisSql(db, input.sql)
								: await mySql(db, input.sql);
				return { kind: "rows" as const, ...r };
			}

			if (input.action === "stats") {
				const r =
					t === "postgres"
						? { ...(await pgStats(db)), version: null }
						: t === "mongo"
							? await mongoStats(db)
							: t === "redis"
								? await redisStats(db)
								: await myStats(db);
				return { kind: "stats" as const, ...r };
			}

			if (t === "postgres")
				return { kind: "config" as const, ...(await pgConfig(db)) };
			const version = sql
				? ((await my(db, "SELECT VERSION()"))[1]?.[0] ?? null)
				: t === "mongo"
					? ((await mongo(db, "return db.version();")) as string)
					: ((await redisStats(db)).version as string | null);
			return {
				kind: "config" as const,
				version: version ?? "",
				extensions: null,
			};
		}),

	volumeUsage: protectedProcedure
		.input(z.object({ mountId: z.string().min(1) }))
		.query(async ({ input, ctx }) => {
			const { mount, serverId } = await loadMount(input.mountId);
			await checkServicePermissionAndAccess(ctx, mount.serviceId, {
				volume: ["read"],
			});
			const name = mount.volumeName;
			// `docker run -v` would silently create a missing volume, so check it exists first
			const command = `docker volume inspect ${quote([name])} >/dev/null 2>&1 || exit 3; docker run --rm ${quote(["-v", `${name}:/rwvol:ro`, "busybox", "sh", "-c", "du -sk /rwvol | cut -f1; df -kP /rwvol | tail -n 1"])}`;
			try {
				const out = (await run(serverId, command)).trim().split("\n");
				const used = Number(out[0]) * 1024;
				const df = (out[1] ?? "").trim().split(/\s+/);
				return {
					exists: true,
					volumeName: name,
					usedBytes: Number.isFinite(used) ? used : null,
					diskTotalBytes: df[1] ? Number(df[1]) * 1024 : null,
					diskFreeBytes: df[3] ? Number(df[3]) * 1024 : null,
					sampledAt: Date.now(),
				};
			} catch (e) {
				if (
					e instanceof TRPCError &&
					(e.cause as { exitCode?: number } | undefined)?.exitCode === 3
				) {
					return {
						exists: false,
						volumeName: name,
						usedBytes: null,
						diskTotalBytes: null,
						diskFreeBytes: null,
						sampledAt: Date.now(),
					};
				}
				throw e;
			}
		}),

	volumeWipe: protectedProcedure
		.input(z.object({ mountId: z.string().min(1), confirm: z.string().min(1) }))
		.mutation(async ({ input, ctx }) => {
			const { mount, serverId } = await loadMount(input.mountId);
			await checkServicePermissionAndAccess(ctx, mount.serviceId, {
				volume: ["delete"],
			});
			if (input.confirm !== mount.volumeName) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "Type the volume name to confirm",
				});
			}
			const name = mount.volumeName;
			await run(
				serverId,
				`docker volume inspect ${quote([name])} >/dev/null 2>&1 || exit 3; docker run --rm ${quote(["-v", `${name}:/rwvol`, "busybox", "find", "/rwvol", "-mindepth", "1", "-delete"])}`,
			);
			await audit(ctx, {
				action: "delete",
				resourceType: "mount",
				resourceId: input.mountId,
				resourceName: name,
				metadata: { wipe: true },
			});
			return true;
		}),
};

export const loadMount = async (mountId: string) => {
	const m = await findMountById(mountId);
	const services = [
		m.application,
		m.compose,
		m.libsql,
		m.mariadb,
		m.mongo,
		m.mysql,
		m.postgres,
		m.redis,
	] as ({ serverId: string | null } | null)[];
	const serviceId =
		m.applicationId ||
		m.postgresId ||
		m.mariadbId ||
		m.mongoId ||
		m.mysqlId ||
		m.redisId ||
		m.libsqlId ||
		m.composeId;
	if (!serviceId)
		throw new TRPCError({ code: "NOT_FOUND", message: "Mount has no service" });
	if (m.type !== "volume" || !m.volumeName) {
		throw new TRPCError({
			code: "BAD_REQUEST",
			message: "Only named volumes are supported",
		});
	}
	return {
		mount: { serviceId, volumeName: m.volumeName },
		serverId: services.find(Boolean)?.serverId ?? null,
	};
};
