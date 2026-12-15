import {
	ArrowDown,
	ArrowLeft,
	ArrowUp,
	ChevronLeft,
	ChevronRight,
	CircleCheckBig,
	CircleX,
	Copy,
	Eye,
	EyeOff,
	Globe,
	KeyRound,
	Plug,
	Plus,
	Puzzle,
	RefreshCw,
	Search,
	Table2,
	Tag,
	Trash2,
	Unplug,
	X,
} from "lucide-react";
import { useRouter } from "next/router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/utils/api";
import {
	type CanvasService,
	cx,
	type RouterOutputs,
	type ServiceType,
} from "../../lib";
import { Dialog, Tabs, useCopy } from "../../ui";
import { useProject } from "../context";
import { useServiceDetail } from "../service-data";
import { useStaged } from "../staged";
import type { TabProps } from ".";
import { fmtBytes } from "./backups";

type DbType = "postgres" | "mysql" | "mariadb" | "mongo" | "redis";
type Detail = Record<string, any> | undefined;
type DbOut = RouterOutputs["rw"]["dbQuery"];
type RowsOut = Extract<DbOut, { kind: "rows" }>;
type TablesOut = Extract<DbOut, { kind: "tables" }>;
type TableItem = TablesOut["items"][number];
type Sort = { column: string; dir: "asc" | "desc" };

const QUERYABLE: ServiceType[] = [
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
];
const NAMES: Partial<Record<ServiceType, string>> = {
	postgres: "Postgres",
	mysql: "MySQL",
	mariadb: "MariaDB",
	mongo: "MongoDB",
	redis: "Redis",
	libsql: "libSQL",
};
const PORTS: Partial<Record<ServiceType, number>> = {
	postgres: 5432,
	mysql: 3306,
	mariadb: 3306,
	mongo: 27017,
	redis: 6379,
	libsql: 8080,
};
const MASK = "*******";
const PAGE = 50;

export function dbUrl(
	type: ServiceType,
	d: Detail,
	host: string,
	port: number | string,
	reveal: boolean,
) {
	if (!d) return "";
	const pw = reveal
		? encodeURIComponent(String(d.databasePassword ?? ""))
		: MASK;
	const user = encodeURIComponent(String(d.databaseUser ?? ""));
	switch (type) {
		case "postgres":
			return `postgresql://${user}:${pw}@${host}:${port}/${d.databaseName}`;
		case "mysql":
			return `mysql://${user}:${pw}@${host}:${port}/${d.databaseName}`;
		case "mariadb":
			return `mariadb://${user}:${pw}@${host}:${port}/${d.databaseName}`;
		case "mongo":
			return `mongodb://${user}:${pw}@${host}:${port}/?authSource=admin${d.replicaSets ? "" : "&directConnection=true"}`;
		case "redis":
			return `redis://default:${pw}@${host}:${port}`;
		default:
			return `http://${user}:${pw}@${host}:${port}`;
	}
}

const sqlLike = (t: ServiceType) =>
	t === "postgres" || t === "mysql" || t === "mariadb";
const nounOf = (t: ServiceType) =>
	sqlLike(t) ? "tables" : t === "redis" ? "keys" : "collections";
const placeholderOf = (t: ServiceType) =>
	sqlLike(t)
		? "SELECT * FROM table_name"
		: t === "redis"
			? "GET key"
			: "db.collection.find({})";

export function DatabaseTab({ service: s }: TabProps) {
	const router = useRouter();
	const { go } = useProject();
	const detail = useServiceDetail(s.type, s.id);
	const raw =
		typeof router.query.view === "string" ? router.query.view : "data";
	const view = raw === "stats" || raw === "config" ? raw : "data";
	const [connect, setConnect] = useState(false);
	const setView = (v: string) =>
		go(`/service/${s.type}/${s.id}/database`, v === "data" ? {} : { view: v });

	return (
		<>
			<div className="rwdb-subnav">
				<nav>
					{[
						["data", "Data"],
						["stats", "Stats"],
						["config", "Config"],
					].map(([k, l]) => (
						<button
							key={k}
							type="button"
							className={cx(k === view && "active")}
							onClick={() => setView(k!)}
						>
							{l}
						</button>
					))}
				</nav>
				<button
					type="button"
					className="rwdb-connect"
					onClick={() => setConnect(true)}
				>
					<Plug className="lucide" />
					Connect
				</button>
			</div>
			{view === "stats" ? (
				<StatsView s={s} />
			) : view === "config" ? (
				<ConfigView s={s} d={detail.data} />
			) : (
				<DataBrowser s={s} d={detail.data} />
			)}
			<ConnectDialog
				s={s}
				d={detail.data}
				open={connect}
				onClose={() => setConnect(false)}
			/>
		</>
	);
}

function Checks({
	s,
	d,
	state,
	error,
	onRetry,
}: {
	s: CanvasService;
	d: Detail;
	state: "loading" | "error" | "unsupported";
	error?: string;
	onRetry?: () => void;
}) {
	const online = s.status === "done";
	const vars =
		!!d &&
		(s.type === "redis"
			? !!d.databasePassword
			: !!d.databaseUser && !!d.databasePassword);
	const item = (ok: boolean | "spin", t: string, desc: ReactNode) => (
		<li>
			<span className={cx("ic", ok === false && "bad")}>
				{ok === "spin" ? (
					<span className="rwdb-spin" />
				) : ok ? (
					<CircleCheckBig className="lucide" />
				) : (
					<CircleX className="lucide" />
				)}
			</span>
			<div>
				<div className="t">{t}</div>
				<div className="d">{desc}</div>
			</div>
		</li>
	);
	return (
		<div className="rwdb-checks">
			<h2>
				{NAMES[s.type] ?? "Database"} DB
			</h2>
			<p className="sub">A custom interface into your database</p>
			<ul>
				{item(
					online,
					"Deployment Online",
					online
						? "This service has an active deployment."
						: s.status === "stopped"
							? "This service is stopped. Start it to use the database."
							: "This service does not have an active deployment.",
				)}
				{item(
					vars,
					"Required Variables",
					vars
						? "This service has all the necessary credentials that this UI uses to connect to the database."
						: "This service is missing the credentials that this UI uses to connect to the database.",
				)}
				{state === "loading" &&
					item(
						"spin",
						"Database Connection",
						"Attempting to connect to the database...",
					)}
				{state === "error" &&
					item(
						false,
						"Database Connection",
						<>
							<span className="rwdb-err">{error}</span>
							{onRetry && (
								<button
									type="button"
									className="btn sm"
									style={{ marginTop: 12 }}
									onClick={onRetry}
								>
									<RefreshCw className="lucide" />
									Retry
								</button>
							)}
						</>,
					)}
				{state === "unsupported" &&
					item(
						false,
						"Database Connection",
						`Browsing ${NAMES[s.type] ?? "this database"} data is not available yet. Use the Console tab.`,
					)}
			</ul>
		</div>
	);
}

function DataBrowser({ s, d }: { s: CanvasService; d: Detail }) {
	const queryable = QUERYABLE.includes(s.type);
	const type = s.type as DbType;
	const [cursor, setCursor] = useState<string | undefined>(undefined);
	const [extraKeys, setExtraKeys] = useState<TableItem[]>([]);
	const [open, setOpen] = useState<TableItem | null>(null);
	const [creating, setCreating] = useState(false);
	const [text, setText] = useState("");
	const [submitted, setSubmitted] = useState<string | null>(null);
	const [write, setWrite] = useState(false);
	const [execOut, setExecOut] = useState<{ statement: string; output?: string; error?: string } | null>(null);
	const exec = api.rw.dbExec.useMutation();
	const sqlRef = useRef<HTMLInputElement>(null);
	const tables = api.rw.dbQuery.useQuery(
		{ type, id: s.id, action: "tables" },
		{
			enabled: queryable,
			retry: false,
			refetchOnWindowFocus: false,
			staleTime: 10_000,
		},
	);
	const more = api.rw.dbQuery.useQuery(
		{ type, id: s.id, action: "tables", cursor },
		{
			enabled: queryable && !!cursor,
			retry: false,
			refetchOnWindowFocus: false,
		},
	);
	const firstSchema =
		(tables.data as TablesOut | undefined)?.items[0]?.schema ?? undefined;
	const sqlQ = api.rw.dbQuery.useQuery(
		{
			type,
			id: s.id,
			action: "sql",
			sql: submitted ?? "",
			schema: open?.schema ?? firstSchema,
		},
		{
			enabled: queryable && !!submitted,
			retry: false,
			refetchOnWindowFocus: false,
		},
	);

	useEffect(() => {
		// without a cursor this query shares the cache entry of the first page
		const m = more.data as TablesOut | undefined;
		const base = (tables.data as TablesOut | undefined)?.items ?? [];
		if (cursor && m)
			setExtraKeys((prev) => [
				...prev,
				...m.items.filter(
					(i) =>
						!prev.some((p) => p.name === i.name) &&
						!base.some((p) => p.name === i.name),
				),
			]);
	}, [more.data, cursor, tables.data]);
	useEffect(() => {
		if (tables.data && !document.querySelector(".overlay.open"))
			sqlRef.current?.focus();
	}, [tables.data]);

	if (!queryable) return <Checks s={s} d={d} state="unsupported" />;
	if (tables.isLoading) return <Checks s={s} d={d} state="loading" />;
	if (tables.isError)
		return (
			<Checks
				s={s}
				d={d}
				state="error"
				error={tables.error.message}
				onRetry={() => void tables.refetch()}
			/>
		);
	if (creating)
		return (
			<CreateTable
				s={s}
				onBack={() => setCreating(false)}
				onCreated={() => {
					setCreating(false);
					void tables.refetch();
				}}
			/>
		);

	const data = tables.data as TablesOut;
	const items = [...data.items, ...extraKeys];
	const nextCursor = cursor
		? (more.data as TablesOut | undefined)?.cursor
		: data.cursor;
	const noun = nounOf(s.type);

	return (
		<>
			<form
				className="rwdb-query"
				onSubmit={(e) => {
					e.preventDefault();
					const v = text.trim();
					if (write) {
						if (!v || exec.isPending) return;
						setSubmitted(null);
						exec
							.mutateAsync({ type, id: s.id, statement: v })
							.then((r) => setExecOut({ statement: v, output: r.output }))
							.catch((err: unknown) => setExecOut({ statement: v, error: err instanceof Error ? err.message : String(err) }))
							.finally(() => void tables.refetch());
						return;
					}
					setExecOut(null);
					if (!v) return setSubmitted(null);
					if (v === submitted) void sqlQ.refetch();
					else setSubmitted(v);
				}}
			>
				<input
					ref={sqlRef}
					className="rwdb-sql"
					placeholder={write ? "Run any statement as the database owner (Enter to run)" : placeholderOf(s.type)}
					spellCheck={false}
					autoComplete="off"
					value={text}
					onChange={(e) => setText(e.target.value)}
					aria-label="Query"
				/>
				<button
					type="button"
					className={cx("rwdb-mode", write && "on")}
					aria-pressed={write}
					title={write ? "Statements can change data. Click to go back to read-only." : "Read-only queries. Click to run statements that change data."}
					onClick={() => setWrite((w) => !w)}
				>
					{write ? "Write" : "Read-only"}
				</button>
			</form>

			{execOut || exec.isPending ? (
				<div className="rwdb-result">
					<div className="rwdb-bar">
						<span className="rwdb-crumb">Statement output</span>
						<span className="grow" />
						<span className="rwdb-ro write">write</span>
						<button type="button" className="icon-btn" aria-label="Clear output" onClick={() => setExecOut(null)}>
							<X className="lucide" />
						</button>
					</div>
					{exec.isPending ? (
						<div className="skeleton" style={{ height: 120 }} />
					) : execOut?.error ? (
						<div className="rwdb-error">{execOut.error}</div>
					) : (
						<pre className="rwdb-out mono">{execOut?.output?.trim() || "Done (no output)"}</pre>
					)}
				</div>
			) : submitted ? (
				<div className="rwdb-result">
					<div className="rwdb-bar">
						<span className="rwdb-crumb">Query results</span>
						{sqlQ.data && (
							<span className="muted">{resultCount(sqlQ.data as RowsOut)}</span>
						)}
						<span className="grow" />
						<span className="rwdb-ro">read-only</span>
						<button
							type="button"
							className="icon-btn"
							aria-label="Clear results"
							onClick={() => setSubmitted(null)}
						>
							<X className="lucide" />
						</button>
					</div>
					{sqlQ.isLoading ? (
						<div className="skeleton" style={{ height: 160 }} />
					) : sqlQ.isError ? (
						<div className="rwdb-error">{sqlQ.error.message}</div>
					) : (
						<Grid out={sqlQ.data as RowsOut} />
					)}
				</div>
			) : open ? (
				<TableView s={s} item={open} onBack={() => setOpen(null)} />
			) : items.length === 0 ? (
				<div className="rwdb-empty">
					<b>You have no {noun}</b>
					<button
						type="button"
						className="btn primary"
						onClick={() => setCreating(true)}
					>
						Create{" "}
						{noun === "tables"
							? "table"
							: noun === "keys"
								? "key"
								: "collection"}
					</button>
				</div>
			) : (
				<div className="rwdb-tables">
					<div className="rwdb-bar">
						<span className="rwdb-crumb">
							{noun[0]!.toUpperCase() + noun.slice(1)}
						</span>
						<span className="muted">
							{items.length}
							{nextCursor ? "+" : ""}
						</span>
						<span className="grow" />
						{sqlLike(s.type) && (
							<button
								type="button"
								className="btn sm"
								onClick={() => setCreating(true)}
							>
								<Plus className="lucide" />
								Create table
							</button>
						)}
						<button
							type="button"
							className="icon-btn"
							aria-label="Refresh"
							onClick={() => {
								setCursor(undefined);
								setExtraKeys([]);
								void tables.refetch();
							}}
						>
							<RefreshCw
								className={cx("lucide", tables.isFetching && "rwdb-spinning")}
							/>
						</button>
					</div>
					<div className="rwdb-tlist">
						{items.map((t) => (
							<button
								key={`${t.schema}.${t.name}`}
								type="button"
								className="rwdb-trow"
								onClick={() => setOpen(t)}
							>
								<Table2 className="lucide" />
								<span className="n">
									{t.schema && t.schema !== "public" && sqlLike(s.type) ? (
										<i>{t.schema}.</i>
									) : t.schema && s.type === "mongo" ? (
										<i>{t.schema}.</i>
									) : null}
									{t.name}
								</span>
								{t.type !== "table" && t.type !== "collection" && (
									<span className="rwdb-kind">{t.type}</span>
								)}
								{t.ttl != null && (
									<span className="rwdb-kind">TTL {t.ttl}s</span>
								)}
								<span className="grow" />
								<span className="c">
									{t.rows === null
										? "—"
										: `${t.rows.toLocaleString("en-US")} ${s.type === "redis" ? (t.rows === 1 ? "item" : "items") : t.rows === 1 ? "row" : "rows"}`}
								</span>
								<span className="c sz">
									{t.bytes === null ? "" : fmtBytes(t.bytes)}
								</span>
								<ChevronRight className="lucide chev" />
							</button>
						))}
					</div>
					{nextCursor && (
						<button
							type="button"
							className="btn sm ghost rwdb-more"
							disabled={more.isFetching}
							onClick={() => setCursor(nextCursor)}
						>
							{more.isFetching ? "Loading…" : "Load more keys"}
						</button>
					)}
				</div>
			)}
		</>
	);
}

const resultCount = (r: RowsOut) =>
	`${r.truncated ? `first ${r.rows.length} of ` : ""}${(r.total ?? r.rows.length).toLocaleString("en-US")} row${(r.total ?? r.rows.length) === 1 ? "" : "s"}`;

function TableView({
	s,
	item,
	onBack,
}: {
	s: CanvasService;
	item: TableItem;
	onBack: () => void;
}) {
	const [page, setPage] = useState(0);
	const [sort, setSort] = useState<Sort | undefined>(undefined);
	const q = api.rw.dbQuery.useQuery(
		{
			type: s.type as DbType,
			id: s.id,
			action: "rows",
			schema: item.schema,
			table: item.name,
			page,
			pageSize: PAGE,
			sort,
		},
		{
			retry: false,
			refetchOnWindowFocus: false,
			placeholderData: (prev) => prev,
		},
	);
	const out = q.data as RowsOut | undefined;
	const total = out?.total ?? null;
	const from = page * PAGE + 1;
	const to = page * PAGE + (out?.rows.length ?? 0);
	const canSort = s.type !== "redis";
	return (
		<div className="rwdb-result">
			<div className="rwdb-bar">
				<button type="button" className="rwdb-back" onClick={onBack}>
					<ArrowLeft className="lucide" />
					{nounOf(s.type)[0]!.toUpperCase() + nounOf(s.type).slice(1)}
				</button>
				<span className="rwdb-sep">/</span>
				<span className="rwdb-crumb mono">
					{item.schema && item.schema !== "public" ? `${item.schema}.` : ""}
					{item.name}
				</span>
				<span className="grow" />
				<span className="rwdb-ro">read-only</span>
				{out && (
					<span className="muted rwdb-range">
						{out.rows.length ? `${from}–${to}` : "0"}
						{total !== null ? ` of ${total.toLocaleString("en-US")}` : ""}
					</span>
				)}
				<button
					type="button"
					className="icon-btn"
					aria-label="Previous page"
					disabled={page === 0}
					onClick={() => setPage((p) => Math.max(0, p - 1))}
				>
					<ChevronLeft className="lucide" />
				</button>
				<button
					type="button"
					className="icon-btn"
					aria-label="Next page"
					disabled={
						!out || (total !== null ? to >= total : out.rows.length < PAGE)
					}
					onClick={() => setPage((p) => p + 1)}
				>
					<ChevronRight className="lucide" />
				</button>
			</div>
			{q.isLoading ? (
				<div className="skeleton" style={{ height: 240 }} />
			) : q.isError ? (
				<div className="rwdb-error">{q.error.message}</div>
			) : out ? (
				<Grid
					out={out}
					sort={canSort ? sort : undefined}
					onSort={
						canSort
							? (c) => {
									setPage(0);
									setSort((cur) =>
										cur?.column !== c
											? { column: c, dir: "asc" }
											: cur.dir === "asc"
												? { column: c, dir: "desc" }
												: undefined,
									);
								}
							: undefined
					}
				/>
			) : null}
		</div>
	);
}

function cell(v: unknown): { text: string; cls?: string } {
	if (v === null || v === undefined) return { text: "NULL", cls: "null" };
	if (typeof v === "object") {
		const o = v as Record<string, unknown>;
		if (typeof o.$oid === "string")
			return { text: `ObjectId("${o.$oid}")`, cls: "obj" };
		if (o.$date !== undefined)
			return {
				text: typeof o.$date === "string" ? o.$date : JSON.stringify(o.$date),
				cls: "obj",
			};
		return { text: JSON.stringify(v), cls: "obj" };
	}
	if (typeof v === "boolean") return { text: String(v), cls: "bool" };
	if (typeof v === "number") return { text: String(v), cls: "num" };
	return { text: String(v) };
}

function Grid({
	out,
	sort,
	onSort,
}: {
	out: RowsOut;
	sort?: Sort;
	onSort?: (column: string) => void;
}) {
	if (!out.columns.length) return <div className="rwdb-none">No rows</div>;
	return (
		<div className="rwdb-grid-wrap">
			<table className="rwdb-grid">
				<thead>
					<tr>
						{out.columns.map((c) => (
							<th key={c.name}>
								<button
									type="button"
									disabled={!onSort}
									onClick={() => onSort?.(c.name)}
								>
									<span className="cn">{c.name}</span>
									{"type" in c && c.type && (
										<span className="ct">{c.type}</span>
									)}
									{sort?.column === c.name &&
										(sort.dir === "asc" ? (
											<ArrowUp className="lucide" />
										) : (
											<ArrowDown className="lucide" />
										))}
								</button>
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{out.rows.length === 0 ? (
						<tr>
							<td colSpan={out.columns.length} className="rwdb-none">
								No rows
							</td>
						</tr>
					) : (
						out.rows.map((r, i) => (
							<tr key={i}>
								{out.columns.map((c, j) => {
									const v = cell((r as unknown[])[j]);
									return (
										<td
											key={c.name}
											className={v.cls}
											title={
												v.text.length > 40 ? v.text.slice(0, 2000) : undefined
											}
										>
											{v.text.length > 300
												? `${v.text.slice(0, 300)}…`
												: v.text}
										</td>
									);
								})}
							</tr>
						))
					)}
				</tbody>
			</table>
		</div>
	);
}

const PG_TYPES = [
	"serial",
	"integer",
	"bigint",
	"text",
	"varchar",
	"boolean",
	"timestamp",
	"timestamptz",
	"date",
	"uuid",
	"jsonb",
	"numeric",
];
const qi = (t: ServiceType, n: string) => (t === "postgres" ? `"${n.replace(/"/g, '""')}"` : `\`${n.replace(/`/g, "``")}\``);

function createTableSql(t: ServiceType, table: string, cols: { name: string; type: string; def: string; cons: string[] }[]) {
	const pk = cols.filter((c) => c.cons.includes("Primary Key")).map((c) => qi(t, c.name));
	const defs = cols.map((c) => {
		const parts = [qi(t, c.name), c.type];
		if (t !== "postgres" && pk.length === 1 && c.cons.includes("Primary Key") && /^(int|bigint)$/i.test(c.type)) parts.push("AUTO_INCREMENT");
		if (c.def.trim()) parts.push(`DEFAULT ${c.def.trim()}`);
		if (!c.cons.includes("Nullable") && !c.cons.includes("Primary Key")) parts.push("NOT NULL");
		if (c.cons.includes("Unique")) parts.push("UNIQUE");
		return parts.join(" ");
	});
	if (pk.length) defs.push(`PRIMARY KEY (${pk.join(", ")})`);
	return `CREATE TABLE ${qi(t, table)} (\n  ${defs.join(",\n  ")}\n)`;
}

function CreateTable({ s, onBack, onCreated }: { s: CanvasService; onBack: () => void; onCreated: () => void }) {
	const sql = sqlLike(s.type);
	const [tname, setTname] = useState("");
	const [value, setValue] = useState("");
	const exec = api.rw.dbExec.useMutation();
	const [cols, setCols] = useState([
		{ name: "id", type: "serial", def: "", cons: ["Primary Key"] },
		{
			name: "created_at",
			type: "timestamptz",
			def: "now()",
			cons: [] as string[],
		},
	]);
	const set = (i: number, patch: Partial<(typeof cols)[number]>) =>
		setCols((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));
	return (
		<div className="rwdb-create">
			<button type="button" className="back" onClick={onBack}>
				<ArrowLeft className="lucide" />
				Back
			</button>
			<h2>Create {sql ? "table" : s.type === "redis" ? "key" : "collection"}</h2>
			<label className="lbl" htmlFor="rwdb-tname">
				{sql ? "Table Name" : s.type === "redis" ? "Key" : "Collection Name"}
			</label>
			<input
				className="input sm mono"
				id="rwdb-tname"
				placeholder={sql ? "table_name" : s.type === "redis" ? "key" : "collection"}
				style={{ maxWidth: 420 }}
				value={tname}
				onChange={(e) => setTname(e.target.value)}
			/>
			{s.type === "redis" && (
				<>
					<label className="lbl" htmlFor="rwdb-kval">Value</label>
					<input className="input sm mono" id="rwdb-kval" style={{ maxWidth: 420 }} value={value} onChange={(e) => setValue(e.target.value)} />
				</>
			)}
			{sql && (
			<div className="rwdb-cols">
				<span className="lbl">Columns</span>
				<div className="rwdb-col head">
					<span>Name</span>
					<span>Type</span>
					<span>Default Value</span>
					<span>Constraints</span>
					<span />
				</div>
				{cols.map((c, i) => (
					<div className="rwdb-col" key={i}>
						<input
							className="input"
							value={c.name}
							placeholder="column_name"
							onChange={(e) => set(i, { name: e.target.value })}
						/>
						<select
							className="input"
							value={c.type}
							onChange={(e) => set(i, { type: e.target.value })}
						>
							{(s.type === "postgres"
								? PG_TYPES
								: [
										"int",
										"bigint",
										"varchar(255)",
										"text",
										"boolean",
										"datetime",
										"json",
										"decimal(10,2)",
									]
							).map((t) => (
								<option key={t}>{t}</option>
							))}
						</select>
						<input
							className="input"
							value={c.def}
							placeholder="NULL"
							onChange={(e) => set(i, { def: e.target.value })}
						/>
						<div className="rwdb-cons">
							{["Primary Key", "Nullable", "Unique"].map((k) => (
								<button
									key={k}
									type="button"
									className={cx(c.cons.includes(k) && "on")}
									onClick={() =>
										set(i, {
											cons: c.cons.includes(k)
												? c.cons.filter((x) => x !== k)
												: [...c.cons, k],
										})
									}
								>
									{k}
								</button>
							))}
						</div>
						<button
							type="button"
							className="icon-btn sm"
							aria-label="Remove column"
							onClick={() => setCols((x) => x.filter((_, j) => j !== i))}
						>
							<Trash2 className="lucide" />
						</button>
					</div>
				))}
				<button
					type="button"
					className="btn sm ghost"
					style={{ paddingLeft: 0 }}
					onClick={() =>
						setCols((x) => [
							...x,
							{ name: "", type: "text", def: "", cons: ["Nullable"] },
						])
					}
				>
					<Plus className="lucide" />
					Add Column
				</button>
			</div>
			)}
			{sql && tname.trim() && cols.length > 0 && (
				<pre className="rwdb-out mono" style={{ marginTop: 16 }}>{createTableSql(s.type, tname.trim(), cols)}</pre>
			)}
			<div className="rwdb-create-foot">
				<button type="button" className="btn" onClick={onBack}>
					Cancel
				</button>
				<button
					type="button"
					className="btn primary"
					disabled={!tname.trim() || (sql && (!cols.length || cols.some((c) => !c.name.trim()))) || exec.isPending}
					onClick={async () => {
						const name = tname.trim();
						const statement = sql
							? createTableSql(s.type, name, cols)
							: s.type === "redis"
								? `SET ${JSON.stringify(name)} ${JSON.stringify(value)}`
								: `db.createCollection(${JSON.stringify(name)})`;
						try {
							await exec.mutateAsync({ type: s.type as DbType, id: s.id, statement });
							toast.success(`${name} created`);
							onCreated();
						} catch (e) {
							toast.error(e instanceof Error ? e.message : String(e));
						}
					}}
				>
					{exec.isPending ? "Creating…" : sql ? "Create Table" : "Create"}
				</button>
			</div>
		</div>
	);
}

function StatsView({ s }: { s: CanvasService }) {
	const queryable = QUERYABLE.includes(s.type);
	const q = api.rw.dbQuery.useQuery(
		{ type: s.type as DbType, id: s.id, action: "stats" },
		{ enabled: queryable, retry: false, refetchInterval: 5000 },
	);
	const out = q.data as Extract<DbOut, { kind: "stats" }> | undefined;
	if (!queryable)
		return (
			<div className="rwdb-stats">
				<div className="rwdb-none">
					Stats for {NAMES[s.type] ?? "this database"} are not available yet.
				</div>
			</div>
		);
	return (
		<div className="rwdb-stats">
			{q.isError && <div className="rwdb-error">{q.error.message}</div>}
			<div className="rwdb-cards">
				{(out?.cards ?? Array.from({ length: 5 }, () => null)).map((c, i) =>
					c ? (
						<div key={c.label} className="rwdb-card">
							<div className="l">{c.label}</div>
							<div className={cx("v", c.good && "g")}>{c.value}</div>
							{c.sub && <div className="s">{c.sub}</div>}
						</div>
					) : (
						<div key={i} className="rwdb-card skeleton" />
					),
				)}
			</div>
			{s.type === "postgres" && out && (
				<>
					<div className="rwdb-qs">
						<div className="grow">
							<h3>Query Statistics</h3>
							<p>
								{out.pgss
									? "Slowest statements by total execution time (pg_stat_statements)"
									: "Enable pg_stat_statements to track query performance"}
							</p>
						</div>
					</div>
					{out.pgss && out.queries && (
						<div className="rwdb-grid-wrap" style={{ marginTop: 16 }}>
							<table className="rwdb-grid">
								<thead>
									<tr>
										<th>
											<button type="button" disabled>
												<span className="cn">query</span>
											</button>
										</th>
										<th>
											<button type="button" disabled>
												<span className="cn">calls</span>
											</button>
										</th>
										<th>
											<button type="button" disabled>
												<span className="cn">total ms</span>
											</button>
										</th>
										<th>
											<button type="button" disabled>
												<span className="cn">mean ms</span>
											</button>
										</th>
									</tr>
								</thead>
								<tbody>
									{out.queries.map((x) => (
										<tr key={x.query}>
											<td title={x.query}>
												{x.query.length > 160
													? `${x.query.slice(0, 160)}…`
													: x.query}
											</td>
											<td className="num">{x.calls}</td>
											<td className="num">{x.totalMs}</td>
											<td className="num">{x.meanMs}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</>
			)}
		</div>
	);
}

function Field({
	value,
	secret,
	label,
	mono = true,
}: {
	value: string;
	secret?: boolean;
	label: string;
	mono?: boolean;
}) {
	const [show, setShow] = useState(false);
	const copy = useCopy();
	return (
		<div className="rwdb-field">
			<span className={cx(secret && !show ? "pw" : mono && "mono")}>
				{secret && !show ? "••••••••••••" : value || "—"}
			</span>
			{secret && (
				<button
					type="button"
					className="icon-btn"
					aria-label={show ? `Hide ${label}` : `Show ${label}`}
					onClick={() => setShow((v) => !v)}
				>
					{show ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
				</button>
			)}
			<button
				type="button"
				className="icon-btn"
				aria-label={`Copy ${label}`}
				onClick={() => {
					void copy(value);
					toast.success(`Copied ${label}`);
				}}
			>
				<Copy className="lucide" />
			</button>
		</div>
	);
}

const randomPassword = () => {
	const abc = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
	const a = new Uint32Array(32);
	crypto.getRandomValues(a);
	return Array.from(a, (n) => abc[n % abc.length]).join("");
};

function ConfigView({ s, d }: { s: CanvasService; d: Detail }) {
	const queryable = QUERYABLE.includes(s.type);
	const cfg = api.rw.dbQuery.useQuery(
		{ type: s.type as DbType, id: s.id, action: "config" },
		{ enabled: queryable, retry: false, refetchOnWindowFocus: false },
	);
	const out = cfg.data as Extract<DbOut, { kind: "config" }> | undefined;
	const extExec = api.rw.dbExec.useMutation();
	const toggleExt = async (name: string, install: boolean) => {
		const ident = `"${name.replace(/"/g, '""')}"`;
		try {
			await extExec.mutateAsync({ type: "postgres", id: s.id, statement: install ? `CREATE EXTENSION IF NOT EXISTS ${ident}` : `DROP EXTENSION IF EXISTS ${ident}` });
			toast.success(`${name} ${install ? "installed" : "uninstalled"}`);
			void cfg.refetch();
		} catch (e) {
			toast.error(e instanceof Error ? e.message : String(e));
		}
	};
	const { stage, pendingFor } = useStaged();
	const { go } = useProject();
	const ip = api.settings.getIp.useQuery(undefined, { staleTime: 60_000 });
	const pw = {
		postgres: api.postgres.changePassword.useMutation(),
		mysql: api.mysql.changePassword.useMutation(),
		mariadb: api.mariadb.changePassword.useMutation(),
		mongo: api.mongo.changePassword.useMutation(),
		redis: api.redis.changePassword.useMutation(),
	};
	const [filter, setFilter] = useState("");
	const [extQ, setExtQ] = useState("");
	const filterRef = useRef<HTMLInputElement>(null);
	const serviceKey = `${s.type}:${s.id}`;
	const regenStaged = pendingFor(serviceKey).some(
		(c) => c.id === `dbpw:${s.id}`,
	);

	useEffect(() => {
		const k = (e: KeyboardEvent) => {
			if (
				e.key === "/" &&
				!/INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName)
			) {
				e.preventDefault();
				filterRef.current?.focus();
			}
		};
		window.addEventListener("keydown", k);
		return () => window.removeEventListener("keydown", k);
	}, []);

	const regenerate = () => {
		const mut = pw[s.type as DbType];
		if (!mut)
			return toast("Password regeneration is not available for this database");
		const password = randomPassword();
		stage({
			id: `dbpw:${s.id}`,
			serviceKey,
			serviceName: s.name,
			label: "Database password",
			from: MASK,
			to: "regenerated",
			apply: () =>
				mut.mutateAsync({ [`${s.type}Id`]: s.id, password } as never),
		});
		toast("Password regeneration staged");
	};

	const image = String(d?.dockerImage ?? "");
	const host = d?.server?.ipAddress || ip.data || "";
	const sections: {
		id: string;
		title: string;
		icon: ReactNode;
		keys: string;
		body: ReactNode;
	}[] = [
		{
			id: "connection",
			title: "Connection",
			icon: <Unplug className="lucide" />,
			keys: "connection username password host port database regenerate public external",
			body: (
				<>
					<div className="rwdb-cred">
						{s.type !== "redis" && (
							<div>
								<span className="lbl">Username</span>
								<Field value={String(d?.databaseUser ?? "")} label="username" />
							</div>
						)}
						<div>
							<span className="lbl">Password</span>
							<Field
								value={String(d?.databasePassword ?? "")}
								secret
								label="password"
							/>
						</div>
						<div>
							<span className="lbl">Host</span>
							<Field value={String(d?.appName ?? "")} label="host" />
						</div>
						<div>
							<span className="lbl">Port</span>
							<Field value={String(PORTS[s.type] ?? "")} label="port" />
						</div>
						{d?.databaseName && (
							<div>
								<span className="lbl">Database</span>
								<Field value={String(d.databaseName)} label="database" />
							</div>
						)}
						{(s.type === "mysql" || s.type === "mariadb") &&
							d?.databaseRootPassword && (
								<div>
									<span className="lbl">Root Password</span>
									<Field
										value={String(d.databaseRootPassword)}
										secret
										label="root password"
									/>
								</div>
							)}
					</div>
					<div className="rwdb-hr" />
					<div className="rwdb-row">
						<div className="grow">
							<h4>Public Network</h4>
							<p>
								{d?.externalPort
									? `Exposed on ${host || "the server IP"}:${d.externalPort}`
									: "Not exposed: only services in this project can connect."}
							</p>
						</div>
						{d?.externalPort ? (
							<Field
								value={dbUrl(s.type, d, host, d.externalPort, true)}
								secret
								label="public URL"
							/>
						) : (
							<button
								type="button"
								className="btn"
								onClick={() => go(`/service/${s.type}/${s.id}/settings`)}
							>
								<Globe className="lucide" />
								Enable
							</button>
						)}
					</div>
					<div className="rwdb-hr" />
					<div className="rwdb-row">
						<div className="grow">
							<h4>Regenerate Password</h4>
							<p>
								Breaks existing connections until they use the new password.
							</p>
						</div>
						<button
							type="button"
							className="btn"
							disabled={regenStaged || s.type === "libsql"}
							onClick={regenerate}
						>
							<RefreshCw className="lucide" />
							{regenStaged ? "Staged" : "Regenerate"}
						</button>
					</div>
				</>
			),
		},
		{
			id: "version",
			title: "Version",
			icon: <Tag className="lucide" />,
			keys: "version image upgrade",
			body: (
				<>
					<p className="rwdb-ver">
						Running{" "}
						<b>
							{NAMES[s.type]}{" "}
							{out?.version
								? out.version.split(" ")[0]
								: (image.split(":")[1] ?? "")}
						</b>{" "}
						from image <code className="mono">{image || "—"}</code>.
					</p>
					<p className="rwdb-ver" style={{ marginTop: 4 }}>
						Change the image tag in{" "}
						<button
							type="button"
							className="link"
							onClick={() => go(`/service/${s.type}/${s.id}/settings`)}
						>
							Settings
						</button>{" "}
						to upgrade.
					</p>
				</>
			),
		},
	];
	if (s.type === "postgres") {
		const ext = out?.extensions;
		const eq = extQ.trim().toLowerCase();
		const extRows = (
			rows: { name: string; version: string | null; comment: string | null }[],
			btn: string,
		) =>
			rows.map((x) => (
				<div key={x.name} className="rwdb-ext-row">
					<div className="grow">
						<div className="n">
							{x.name}
							<i>v {x.version ?? "?"}</i>
						</div>
						<div className="d">{x.comment}</div>
					</div>
					<button
						type="button"
						className="btn sm"
						disabled={extExec.isPending}
						onClick={() => void toggleExt(x.name, btn === "Install")}
					>
						{btn}
					</button>
				</div>
			));
		sections.push({
			id: "extensions",
			title: "Extensions",
			icon: <Puzzle className="lucide" />,
			keys: `extensions ${ext?.installed.map((x) => x.name).join(" ") ?? ""}`,
			body: !ext ? (
				<div className="skeleton" style={{ height: 120, marginTop: 16 }} />
			) : (
				<>
					<div className="rwdb-ext-h">
						<b>{ext.installed.length}</b> Extension
						{ext.installed.length === 1 ? "" : "s"} installed
					</div>
					<div className="rwdb-ext">{extRows(ext.installed, "Uninstall")}</div>
					<div className="rwdb-ext-h" style={{ marginTop: 24 }}>
						<b>{ext.available.length}</b> Extensions available
					</div>
					<label className="search rwdb-ext-search">
						<Search className="lucide" />
						<input
							placeholder="Search extensions..."
							aria-label="Search Extensions"
							value={extQ}
							onChange={(e) => setExtQ(e.target.value)}
						/>
					</label>
					<div className="rwdb-ext scroll">
						{extRows(
							ext.available.filter(
								(x) =>
									!eq || `${x.name} ${x.comment}`.toLowerCase().includes(eq),
							),
							"Install",
						)}
					</div>
				</>
			),
		});
	}
	const f = filter.trim().toLowerCase();
	const shown = sections.filter(
		(x) => !f || `${x.title} ${x.keys}`.toLowerCase().includes(f),
	);
	return (
		<>
			<div className="rwdb-filter">
				<label className="search">
					<input
						ref={filterRef}
						placeholder="Filter Settings..."
						aria-label="Filter settings"
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
					/>
					<span className="slash">/</span>
				</label>
			</div>
			<div className="rwdb-cfg">
				<div className="rwdb-tl">
					{shown.map((x) => (
						<section key={x.id} className="rwdb-sec" id={`rwdb-${x.id}`}>
							<span className="ico">{x.icon}</span>
							<h1>{x.title}</h1>
							{x.body}
						</section>
					))}
					{!shown.length && (
						<div className="rwdb-none">No settings match “{filter}”</div>
					)}
				</div>
				<aside className="rwdb-aside">
					{sections.map((x) => (
						<a
							key={x.id}
							href={`#rwdb-${x.id}`}
							onClick={(e) => {
								e.preventDefault();
								document
									.getElementById(`rwdb-${x.id}`)
									?.scrollIntoView({ behavior: "smooth", block: "start" });
							}}
						>
							{x.title}
						</a>
					))}
				</aside>
			</div>
		</>
	);
}

function ConnectDialog({
	s,
	d,
	open,
	onClose,
}: {
	s: CanvasService;
	d: Detail;
	open: boolean;
	onClose: () => void;
}) {
	const [tab, setTab] = useState<"private" | "public">("private");
	const [reveal, setReveal] = useState(false);
	const copy = useCopy();
	const { go } = useProject();
	const ip = api.settings.getIp.useQuery(undefined, {
		enabled: open,
		staleTime: 60_000,
	});
	const host = d?.server?.ipAddress || ip.data || "";
	const port = PORTS[s.type] ?? 0;
	const privateUrl = useMemo(
		() => dbUrl(s.type, d, String(d?.appName ?? s.appName ?? ""), port, reveal),
		[s, d, port, reveal],
	);
	const publicUrl = d?.externalPort
		? dbUrl(s.type, d, host || "<server-ip>", d.externalPort, reveal)
		: "";
	const code = (value: string, full: () => string) => (
		<div className="rwdb-code">
			<code className="mono">{value}</code>
			<button
				type="button"
				className="icon-btn"
				aria-label={reveal ? "Hide value" : "Show value"}
				onClick={() => setReveal((v) => !v)}
			>
				{reveal ? <EyeOff className="lucide" /> : <Eye className="lucide" />}
			</button>
			<button
				type="button"
				className="icon-btn"
				aria-label="Copy Code"
				onClick={() => {
					void copy(full());
					toast.success("Copied to clipboard");
				}}
			>
				<Copy className="lucide" />
			</button>
		</div>
	);
	return (
		<Dialog open={open} onClose={onClose} label={`Connect to ${s.name}`}>
			<div className="rwdb-cdlg">
				<div className="head">
					<h2>Connect to {s.name}</h2>
					<button
						type="button"
						className="icon-btn"
						aria-label="Close"
						onClick={onClose}
					>
						<X className="lucide" />
					</button>
				</div>
				<Tabs
					className="rwdb-ctabs"
					items={[
						{ key: "private" as const, label: "Private Network" },
						{ key: "public" as const, label: "Public Network" },
					]}
					value={tab}
					onChange={setTab}
					layoutId="rwdb-ctab"
				/>
				{tab === "private" ? (
					<ol className="rwdb-steps">
						<li>
							<span className="n">1</span>
							<div className="tx">
								Create a new variable in the service you want to connect to this
								database.
							</div>
						</li>
						<li className="has-code">
							<span className="n">2</span>
							<div>
								<div className="tx">Assign it the following value:</div>
								{code(privateUrl, () =>
									dbUrl(s.type, d, String(d?.appName ?? ""), port, true),
								)}
							</div>
						</li>
						<li>
							<span className="n">3</span>
							<div className="tx">
								Use the variable in your application code.
							</div>
						</li>
					</ol>
				) : d?.externalPort ? (
					<div className="rwdb-pub">
						<p>Connect from outside the private network with this URL:</p>
						{code(publicUrl, () =>
							dbUrl(s.type, d, host || "<server-ip>", d.externalPort, true),
						)}
						<p className="muted" style={{ marginTop: 12 }}>
							<KeyRound
								className="lucide"
								style={{ width: 14, height: 14, verticalAlign: -2 }}
							/>{" "}
							Exposed on port <span className="mono">{d.externalPort}</span>
							{host ? (
								<>
									{" "}
									of <span className="mono">{host}</span>
								</>
							) : (
								" (set the server IP in Skyline settings)"
							)}
							. Anyone with the connection string can connect.
						</p>
					</div>
				) : (
					<div className="rwdb-pub">
						<p>Public networking is not enabled for this database.</p>
						<p className="muted">
							Expose it on an external port to connect from outside the private
							network. Anyone with the connection string can connect.
						</p>
						<button
							type="button"
							className="btn"
							style={{ marginTop: 16 }}
							onClick={() => {
								onClose();
								go(`/service/${s.type}/${s.id}/settings`);
							}}
						>
							<Globe className="lucide" />
							Enable Public Networking
						</button>
					</div>
				)}
			</div>
		</Dialog>
	);
}
