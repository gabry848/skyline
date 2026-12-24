import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../db";
import { ensureSkylineSchema, entitySettings } from "./db";

export type EntityType = "server" | "project" | "service" | "environment" | "mount" | "host";

export const getEntitySettings = async <T = unknown>(
	entityType: EntityType,
	entityIds: string[],
	key: string,
): Promise<Record<string, T>> => {
	await ensureSkylineSchema();
	if (!entityIds.length) return {};
	const rows = await db
		.select()
		.from(entitySettings)
		.where(
			and(
				eq(entitySettings.entityType, entityType),
				inArray(entitySettings.entityId, entityIds),
				eq(entitySettings.key, key),
			),
		);
	return Object.fromEntries(rows.map((r) => [r.entityId, r.value as T]));
};

export const listEntitySettings = async <T = unknown>(entityType: EntityType, key: string): Promise<T[]> => {
	await ensureSkylineSchema();
	const rows = await db
		.select()
		.from(entitySettings)
		.where(and(eq(entitySettings.entityType, entityType), eq(entitySettings.key, key)));
	return rows.map((r) => r.value as T);
};

export const setEntitySetting = async (
	entityType: EntityType,
	entityId: string,
	key: string,
	value: unknown,
) => {
	await ensureSkylineSchema();
	if (value === null || value === undefined) {
		await db
			.delete(entitySettings)
			.where(
				and(
					eq(entitySettings.entityType, entityType),
					eq(entitySettings.entityId, entityId),
					eq(entitySettings.key, key),
				),
			);
		return;
	}
	await db
		.insert(entitySettings)
		.values({ entityType, entityId, key, value })
		.onConflictDoUpdate({
			target: [entitySettings.entityType, entitySettings.entityId, entitySettings.key],
			set: { value, updatedAt: sql`now()` },
		});
};
