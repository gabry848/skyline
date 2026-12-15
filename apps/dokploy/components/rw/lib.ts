import type { inferRouterOutputs } from "@trpc/server";
import { rwKindOf } from "@/lib/rw-features";
import type { AppRouter } from "@/server/api/root";

export type RouterOutputs = inferRouterOutputs<AppRouter>;

/* Product name shown in the new UI (titles, labels). Set NEXT_PUBLIC_PRODUCT_NAME at build time to rename. */
export const PRODUCT_NAME = process.env.NEXT_PUBLIC_PRODUCT_NAME || "Skyline";
export type CanvasData = RouterOutputs["rw"]["canvas"];
export type CanvasService = CanvasData["services"][number];
export type ServiceType = CanvasService["type"];

export const DB_TYPES: ServiceType[] = [
	"postgres",
	"mysql",
	"mariadb",
	"mongo",
	"redis",
	"libsql",
];
export const isDatabase = (t: ServiceType) => DB_TYPES.includes(t);

/* Spring presets for panes, tabs and the rail indicator, tuned by frame sampling. */
export const SPRING = {
	pane: { type: "spring", bounce: 0, visualDuration: 0.3 } as const,
	stack: { type: "spring", bounce: 0, visualDuration: 0.26 } as const,
	tab: { type: "spring", bounce: 0.22, visualDuration: 0.2 } as const,
	rail: { type: "spring", bounce: 0.12, visualDuration: 0.28 } as const,
	canvas: { type: "spring", bounce: 0, visualDuration: 0.4 } as const,
};
export const EASE = {
	std: [0.4, 0, 0.2, 1] as [number, number, number, number],
	out: [0.16, 1, 0.3, 1] as [number, number, number, number],
	in: [0.4, 0, 1, 1] as [number, number, number, number],
};

export function ago(iso?: string | Date | null) {
	if (!iso) return "";
	const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
	if (s < 60) return s === 1 ? "1 second ago" : `${s} seconds ago`;
	const m = Math.round(s / 60);
	if (m < 60) return m === 1 ? "1 minute ago" : `${m} minutes ago`;
	const h = Math.round(m / 60);
	if (h < 24) return h === 1 ? "1 hour ago" : `${h} hours ago`;
	const d = Math.round(h / 24);
	return d === 1 ? "1 day ago" : `${d} days ago`;
}

export function fmtDate(iso?: string | Date | null) {
	if (!iso) return "";
	const d = new Date(iso);
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export type RwStatus = "online" | "deploying" | "crashed" | "stopped" | "offline";
export function statusOf(s: string | null | undefined): RwStatus {
	if (s === "done") return "online";
	if (s === "running") return "deploying";
	if (s === "error") return "crashed";
	if (s === "stopped") return "stopped";
	return "offline";
}
export const STATUS_LABEL: Record<RwStatus, string> = {
	online: "Online",
	deploying: "Deploying",
	crashed: "Crashed",
	stopped: "Stopped",
	offline: "Offline",
};

type PowerState = Pick<CanvasService, "status"> & { lastDeployment: { status: string | null } | null };
const isDeploying = (s: PowerState) => s.status === "running" || s.lastDeployment?.status === "running";
export const canStop = (s: PowerState) => !isDeploying(s) && (s.status === "done" || s.status === "error");
/** Also a service that is offline after having been deployed, e.g. when Skyline restarted during its deploy. */
export const canStart = (s: PowerState) => !isDeploying(s) && (s.status === "stopped" || (s.status === "idle" && !!s.lastDeployment));

const DB_ICON: Partial<Record<ServiceType, string>> = {
	postgres: "postgresql",
	mysql: "mysql",
	mariadb: "mariadb",
	mongo: "mongodb",
	redis: "redis",
	libsql: "sqlite",
};
/* Databases deployed as a plain image (e.g. timescale/timescaledb) get a database icon instead of Docker's,
   matched on the image's last path segment. */
const IMAGE_ICON: [RegExp, string][] = [
	[/^(postgres(ql)?|postgis|timescaledb(-ha)?|pgvector|citus|paradedb)$/, "postgresql"],
	[/^(mysql(-server)?|percona(-server)?)$/, "mysql"],
	[/^mariadb$/, "mariadb"],
	[/^(mongo(db)?|mongodb-community-server|percona-server-mongodb)$/, "mongodb"],
	[/^redis(-stack(-server)?)?$/, "redis"],
	[/^(sqld|libsql-server|sqlite)$/, "sqlite"],
];
const GENERIC_DB_IMAGE =
	/^(valkey|keydb|dragonfly|ferretdb|clickhouse(-server)?|influxdb|questdb|victoria-metrics|greptimedb|tdengine|cassandra|scylla|cockroach|yugabyte|tidb|crate(db)?|risingwave|couchdb|couchbase|rethinkdb|arangodb|surrealdb|neo4j|memgraph|dgraph|typedb|qdrant|weaviate|milvus|chroma|elasticsearch|opensearch|immudb|firebird|oracle-(free|xe)|gel|edgedb)$/;

export function databaseOfImage(image?: string | null): string | null {
	if (!image) return null;
	const path = image.toLowerCase().split("@")[0]!.replace(/:[^/]*$/, "");
	if (/(^|\/)mssql\//.test(path)) return "database";
	const name = path.slice(path.lastIndexOf("/") + 1);
	for (const [re, icon] of IMAGE_ICON) if (re.test(name)) return icon;
	return GENERIC_DB_IMAGE.test(name) ? "database" : null;
}

export type IconSource = Pick<CanvasService, "type" | "source"> & { description?: string | null; icon?: string | null };

export function iconFor(s: IconSource) {
	if (s.icon) return { kind: "img" as const, src: s.icon };
	const rw = rwKindOf(s);
	if (rw) return { kind: "img" as const, src: `/rw/icons/${rw}.svg` };
	if (DB_ICON[s.type]) return { kind: "img" as const, src: `/rw/icons/${DB_ICON[s.type]}.svg` };
	const src = s.source as { kind?: string; image?: string | null };
	const k = src.kind;
	if (k === "github" || k === "gitlab" || k === "bitbucket" || k === "gitea" || k === "git")
		return { kind: "git" as const, provider: k };
	const db = k === "docker" ? databaseOfImage(src.image) : null;
	if (db === "database") return { kind: "database" as const };
	if (db) return { kind: "img" as const, src: `/rw/icons/${db}.svg` };
	return { kind: "img" as const, src: "/rw/icons/docker.svg" };
}

const GIT_PROVIDER: Record<string, string> = {
	github: "GitHub",
	gitlab: "GitLab",
	gitea: "Gitea",
	bitbucket: "Bitbucket",
	git: "Git",
};
export const gitProviderLabel = (kind?: string | null) => (kind ? GIT_PROVIDER[kind] : undefined);

export function sourceLabel(s: CanvasService) {
	const src = s.source as Record<string, string | null | undefined>;
	if (src.kind === "docker") return src.image ?? "Docker image";
	if (src.repository && src.owner) return `${src.owner}/${src.repository}`;
	if (src.gitUrl) return src.gitUrl;
	if (s.type === "compose") return "docker-compose.yml";
	return s.type;
}

export const serviceHref = (
	projectId: string,
	s: { type: string; id: string },
	tab?: string,
	extra?: Record<string, string | undefined>,
) => {
	const q = new URLSearchParams();
	for (const [k, v] of Object.entries(extra ?? {})) if (v) q.set(k, v);
	const qs = q.toString();
	return `/project/${projectId}/service/${s.type}/${s.id}${tab ? `/${tab}` : ""}${qs ? `?${qs}` : ""}`;
};

export const cx = (...c: (string | false | null | undefined)[]) =>
	c.filter(Boolean).join(" ");
