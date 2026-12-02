CREATE TABLE "connected_app_block" (
	"user_id" text NOT NULL,
	"client_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "connected_app_block_user_id_client_id_pk" PRIMARY KEY("user_id","client_id")
);
--> statement-breakpoint
CREATE TABLE "connected_app_call" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"app" text NOT NULL,
	"session_id" text,
	"source" text NOT NULL,
	"name" text NOT NULL,
	"write" boolean NOT NULL,
	"ok" boolean NOT NULL,
	"project" text,
	"service" text,
	"args" text,
	"result" text,
	"duration_ms" integer NOT NULL,
	"user_agent" text,
	"agent" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connected_app_session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text,
	"client_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"issued_at" timestamp NOT NULL,
	"expires_at" timestamp NOT NULL,
	"first_seen_at" timestamp DEFAULT now() NOT NULL,
	"last_seen_at" timestamp DEFAULT now() NOT NULL,
	"ip" text,
	"user_agent" text,
	"agent" text,
	"revoked_at" timestamp,
	CONSTRAINT "connected_app_session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "connected_app_block" ADD CONSTRAINT "connected_app_block_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_app_call" ADD CONSTRAINT "connected_app_call_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_app_call" ADD CONSTRAINT "connected_app_call_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_app_call" ADD CONSTRAINT "connected_app_call_session_id_connected_app_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."connected_app_session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_app_session" ADD CONSTRAINT "connected_app_session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connected_app_session" ADD CONSTRAINT "connected_app_session_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connectedAppCall_user_app_created_idx" ON "connected_app_call" USING btree ("user_id","app","created_at");--> statement-breakpoint
CREATE INDEX "connectedAppCall_created_idx" ON "connected_app_call" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "connectedAppSession_user_client_idx" ON "connected_app_session" USING btree ("user_id","client_id");