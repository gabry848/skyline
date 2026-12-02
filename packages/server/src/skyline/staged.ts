import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db";
import { ensureSkylineSchema, stagedChanges } from "./db";

export interface StagedOp {
	/** tRPC procedure path, e.g. "domain.create". */
	path: string;
	input: unknown;
}

export interface StagedOps {
	apply: StagedOp[];
	redeploy: StagedOp[];
	/** Run when the change is discarded, e.g. delete a service that was created undeployed. */
	undo?: StagedOp[];
}

export type StagedChange = typeof stagedChanges.$inferSelect;

export const listStagedChanges = async (projectId: string, environmentId?: string | null) => {
	await ensureSkylineSchema();
	return db
		.select()
		.from(stagedChanges)
		.where(
			and(
				eq(stagedChanges.projectId, projectId),
				environmentId
					? or(eq(stagedChanges.environmentId, environmentId), isNull(stagedChanges.environmentId))
					: undefined,
			),
		)
		.orderBy(asc(stagedChanges.createdAt));
};

export const saveStagedChange = async (c: {
	id: string;
	organizationId: string;
	userId: string;
	projectId: string;
	environmentId?: string | null;
	serviceKey?: string | null;
	label: string;
	detail?: unknown;
	op: StagedOps;
}) => {
	await ensureSkylineSchema();
	const values = { ...c, environmentId: c.environmentId ?? null, serviceKey: c.serviceKey ?? null, detail: c.detail ?? null };
	const [row] = await db
		.insert(stagedChanges)
		.values(values)
		.onConflictDoUpdate({ target: stagedChanges.id, set: { ...values, createdAt: sql`now()` } })
		.returning();
	return row!;
};

export const removeStagedChanges = async (projectId: string, ids: string[]) => {
	if (!ids.length) return;
	await db
		.delete(stagedChanges)
		.where(and(eq(stagedChanges.projectId, projectId), inArray(stagedChanges.id, ids)));
};
