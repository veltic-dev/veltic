CREATE TABLE "sentry_connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"encrypted_secret" jsonb,
	"connected" boolean DEFAULT true NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sentry_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sentry_connections_project_idx" ON "sentry_connections" ("account_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sentry_connections_token_idx" ON "sentry_connections" ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "sentry_deliveries_connection_delivery_idx" ON "sentry_deliveries" ("connection_id","delivery_id");--> statement-breakpoint
CREATE INDEX "sentry_deliveries_project_idx" ON "sentry_deliveries" ("account_id","project_id");--> statement-breakpoint
ALTER TABLE "sentry_connections" ADD CONSTRAINT "sentry_connections_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_connections" ADD CONSTRAINT "sentry_connections_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD CONSTRAINT "sentry_deliveries_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD CONSTRAINT "sentry_deliveries_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD CONSTRAINT "sentry_deliveries_connection_id_sentry_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "sentry_connections"("id") ON DELETE CASCADE;