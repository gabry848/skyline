import type { AuditAction, AuditResourceType } from "@skyline/server/db/schema";
import { createAuditLog } from "@skyline/server/services/audit-log";
import type { RequestClient } from "@skyline/server/skyline/connected-apps";

interface AuditCtx {
	user: { id: string; email: string; role: string };
	session: { activeOrganizationId: string };
	client?: RequestClient | null;
	callSource?: "api" | "mcp";
}

interface AuditEvent {
	action: AuditAction;
	resourceType: AuditResourceType;
	resourceId?: string;
	resourceName?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Creates an audit log entry from a tRPC context.
 * Extracts userId, userEmail, userRole and organizationId automatically; a change made with a
 * token also records the app it came from (`metadata.via`), shown as "via Claude Code".
 *
 * Usage:
 *   await audit(ctx, { action: "create", resourceType: "project", resourceName: "my-app" });
 */
export const audit = (ctx: AuditCtx, event: AuditEvent) =>
	createAuditLog({
		organizationId: ctx.session.activeOrganizationId,
		userId: ctx.user.id,
		userEmail: ctx.user.email,
		userRole: ctx.user.role,
		...event,
		metadata: ctx.client
			? { ...event.metadata, via: { app: ctx.client.app, name: ctx.client.name, source: ctx.callSource ?? "api" } }
			: event.metadata,
	});
