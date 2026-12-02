import { boolean, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { nanoid } from "nanoid";
import { organization } from "./account";
import { user } from "./user";

/** One Auth0 access token seen by Skyline: the "session" of an OAuth app, keyed by the token's hash. */
export const connectedAppSession = pgTable(
	"connected_app_session",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		organizationId: text("organization_id").references(() => organization.id, { onDelete: "set null" }),
		clientId: text("client_id").notNull(),
		tokenHash: text("token_hash").notNull().unique(),
		issuedAt: timestamp("issued_at").notNull(),
		expiresAt: timestamp("expires_at").notNull(),
		firstSeenAt: timestamp("first_seen_at").defaultNow().notNull(),
		lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
		ip: text("ip"),
		userAgent: text("user_agent"),
		agent: text("agent"),
		revokedAt: timestamp("revoked_at"),
	},
	(t) => ({
		userClientIdx: index("connectedAppSession_user_client_idx").on(t.userId, t.clientId),
	}),
);

/** An OAuth app the user disconnected: its tokens are refused until the user reconnects it. */
export const connectedAppBlock = pgTable(
	"connected_app_block",
	{
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		clientId: text("client_id").notNull(),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => ({
		pk: primaryKey({ columns: [t.userId, t.clientId] }),
	}),
);

/** Every MCP tool call and every API call made with a token, reads included. */
export const connectedAppCall = pgTable(
	"connected_app_call",
	{
		id: text("id")
			.primaryKey()
			.$defaultFn(() => nanoid()),
		userId: text("user_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		organizationId: text("organization_id").references(() => organization.id, { onDelete: "set null" }),
		/** `oauth:<Auth0 client id>` or `key:<API key id>`. */
		app: text("app").notNull(),
		sessionId: text("session_id").references(() => connectedAppSession.id, { onDelete: "set null" }),
		source: text("source").$type<"mcp" | "api">().notNull(),
		name: text("name").notNull(),
		write: boolean("write").notNull(),
		ok: boolean("ok").notNull(),
		project: text("project"),
		service: text("service"),
		args: text("args"),
		result: text("result"),
		durationMs: integer("duration_ms").notNull(),
		userAgent: text("user_agent"),
		agent: text("agent"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => ({
		userAppIdx: index("connectedAppCall_user_app_created_idx").on(t.userId, t.app, t.createdAt),
		createdIdx: index("connectedAppCall_created_idx").on(t.createdAt),
	}),
);

export type ConnectedAppCall = typeof connectedAppCall.$inferSelect;
