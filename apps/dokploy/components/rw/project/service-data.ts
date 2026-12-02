import { api } from "@/utils/api";
import type { ServiceType } from "../lib";

/* One hook per service type would force callers to branch; this calls every "one" query and enables
   only the matching one, so tab components can read `useServiceDetail(type, id).data` uniformly. */
export function useServiceDetail(type: ServiceType, id: string) {
	const on = (t: ServiceType) => ({ enabled: type === t && !!id, refetchInterval: 5000 });
	const application = api.application.one.useQuery({ applicationId: id }, on("application"));
	const compose = api.compose.one.useQuery({ composeId: id }, on("compose"));
	const postgres = api.postgres.one.useQuery({ postgresId: id }, on("postgres"));
	const mysql = api.mysql.one.useQuery({ mysqlId: id }, on("mysql"));
	const mariadb = api.mariadb.one.useQuery({ mariadbId: id }, on("mariadb"));
	const mongo = api.mongo.one.useQuery({ mongoId: id }, on("mongo"));
	const redis = api.redis.one.useQuery({ redisId: id }, on("redis"));
	const libsql = api.libsql.one.useQuery({ libsqlId: id }, on("libsql"));
	const q = { application, compose, postgres, mysql, mariadb, mongo, redis, libsql }[type];
	return q as unknown as { data: Record<string, any> | undefined; isLoading: boolean; refetch: () => Promise<unknown> };
}

/* The per-type mutations, exposed as one action each. */
export function useServiceActions(type: ServiceType) {
	const app = {
		deploy: api.application.deploy.useMutation(),
		redeploy: api.application.redeploy.useMutation(),
		reload: api.application.reload.useMutation(),
		start: api.application.start.useMutation(),
		stop: api.application.stop.useMutation(),
		remove: api.application.delete.useMutation(),
	};
	const comp = {
		deploy: api.compose.deploy.useMutation(),
		redeploy: api.compose.redeploy.useMutation(),
		start: api.compose.start.useMutation(),
		stop: api.compose.stop.useMutation(),
		remove: api.compose.delete.useMutation(),
	};
	const pg = { deploy: api.postgres.deploy.useMutation(), reload: api.postgres.reload.useMutation(), start: api.postgres.start.useMutation(), stop: api.postgres.stop.useMutation(), remove: api.postgres.remove.useMutation() };
	const my = { deploy: api.mysql.deploy.useMutation(), reload: api.mysql.reload.useMutation(), start: api.mysql.start.useMutation(), stop: api.mysql.stop.useMutation(), remove: api.mysql.remove.useMutation() };
	const ma = { deploy: api.mariadb.deploy.useMutation(), reload: api.mariadb.reload.useMutation(), start: api.mariadb.start.useMutation(), stop: api.mariadb.stop.useMutation(), remove: api.mariadb.remove.useMutation() };
	const mo = { deploy: api.mongo.deploy.useMutation(), reload: api.mongo.reload.useMutation(), start: api.mongo.start.useMutation(), stop: api.mongo.stop.useMutation(), remove: api.mongo.remove.useMutation() };
	const re = { deploy: api.redis.deploy.useMutation(), reload: api.redis.reload.useMutation(), start: api.redis.start.useMutation(), stop: api.redis.stop.useMutation(), remove: api.redis.remove.useMutation() };
	const li = { deploy: api.libsql.deploy.useMutation(), reload: api.libsql.reload.useMutation(), start: api.libsql.start.useMutation(), stop: api.libsql.stop.useMutation(), remove: api.libsql.remove.useMutation() };
	const m = { application: app, compose: comp, postgres: pg, mysql: my, mariadb: ma, mongo: mo, redis: re, libsql: li }[type] as Record<string, { mutateAsync: (i: any) => Promise<unknown>; isPending: boolean }>;
	const idKey = type === "application" ? "applicationId" : `${type}Id`;
	const call = (action: "deploy" | "redeploy" | "reload" | "start" | "stop" | "remove", id: string, extra: Record<string, unknown> = {}) => {
		const mut = m[action] ?? (action === "redeploy" ? m.deploy : action === "reload" ? m.redeploy ?? m.deploy : undefined);
		if (!mut) throw new Error(`${action} is not available for ${type}`);
		const input: Record<string, unknown> = { [idKey]: id, ...extra };
		if (type === "application" && action === "reload") input.appName = extra.appName;
		return mut.mutateAsync(input);
	};
	return { call, idKey };
}
