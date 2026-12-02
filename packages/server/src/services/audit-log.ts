import { db } from "@skyline/server/db";
import {
	type AuditAction,
	type AuditResourceType,
	auditLog,
} from "@skyline/server/db/schema";
import { and, count, desc, eq, gte, lte, type SQL } from "drizzle-orm";

export interface AuditEntry {
	organizationId: string;
	userId: string;
	userEmail: string;
	userRole: string;
	action: AuditAction;
	resourceType: AuditResourceType;
	resourceId?: string;
	resourceName?: string;
	metadata?: Record<string, unknown>;
}

// A failed audit write must never make the audited action fail.
export const createAuditLog = async (entry: AuditEntry) => {
	try {
		await db.insert(auditLog).values({
			...entry,
			metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
		});
	} catch (error) {
		console.error("Audit log write failed", error);
	}
};

export interface AuditQuery {
	organizationId: string;
	limit: number;
	offset: number;
	from?: Date;
	to?: Date;
	userId?: string;
	action?: AuditAction;
	resourceType?: AuditResourceType;
}

export const listAuditLogs = async (q: AuditQuery) => {
	const filters: SQL[] = [eq(auditLog.organizationId, q.organizationId)];
	if (q.from) filters.push(gte(auditLog.createdAt, q.from));
	if (q.to) filters.push(lte(auditLog.createdAt, q.to));
	if (q.userId) filters.push(eq(auditLog.userId, q.userId));
	if (q.action) filters.push(eq(auditLog.action, q.action));
	if (q.resourceType) filters.push(eq(auditLog.resourceType, q.resourceType));
	const where = and(...filters);

	const [logs, [totals]] = await Promise.all([
		db
			.select()
			.from(auditLog)
			.where(where)
			.orderBy(desc(auditLog.createdAt))
			.limit(q.limit)
			.offset(q.offset),
		db.select({ total: count() }).from(auditLog).where(where),
	]);
	return { logs, total: totals?.total ?? 0 };
};
