CREATE TABLE "secret_uses" (
	"secret_id" uuid,
	"account_id" uuid NOT NULL,
	"day" date,
	"host" text,
	"injected" integer DEFAULT 0 NOT NULL,
	"blocked" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "secret_uses_pkey" PRIMARY KEY("secret_id","day","host")
);
--> statement-breakpoint
CREATE TABLE "secrets" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid,
	"owner_user_id" text,
	"scope" text NOT NULL,
	"name" text NOT NULL,
	"mode" text NOT NULL,
	"hosts" text[] DEFAULT '{}'::text[] NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"key_version" integer NOT NULL,
	"hint" text,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"use_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "secrets_scope_name_idx" UNIQUE NULLS NOT DISTINCT("account_id","scope","project_id","owner_user_id","name"),
	CONSTRAINT "secrets_scope_check" CHECK (("scope" = 'organization' and "project_id" is null and "owner_user_id" is null) or ("scope" = 'project' and "project_id" is not null and "owner_user_id" is null) or ("scope" = 'personal' and "owner_user_id" is not null)),
	CONSTRAINT "secrets_name_check" CHECK ("name" ~ '^[A-Z_][A-Z0-9_]{0,127}$')
);
--> statement-breakpoint
CREATE TABLE "desk_read_states" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"read_through" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_versions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"desk_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"author_user_id" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deliveries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"channel_id" uuid NOT NULL,
	"desk_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"item_id" text NOT NULL,
	"project_id" uuid,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_delivery_preferences" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"settings" jsonb NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "desk_inbox" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"delivery_id" uuid NOT NULL,
	"desk_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"project_id" uuid,
	"payload" jsonb NOT NULL,
	"read_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_channels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"config" jsonb DEFAULT '{}' NOT NULL,
	"deleted_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_suggestions" DROP CONSTRAINT "product_suggestions_rHMeDkj7BUfm_fkey";--> statement-breakpoint
ALTER TABLE "agent_transcripts" ADD COLUMN "secret_history" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_workspaces" ADD COLUMN "secrets_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD COLUMN "version_id" uuid;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD COLUMN "draft_editor_user_id" text;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD COLUMN "inputs" jsonb DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD COLUMN "brief" jsonb;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "scope" text DEFAULT 'project' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "owner_user_id" text;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "coverage" jsonb DEFAULT '{"allProjects":false,"projectIds":[],"externalProducts":[]}' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "active_version_id" uuid;--> statement-breakpoint
ALTER TABLE "product_agent_memory" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agents" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "member_spend" ALTER COLUMN "project_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "product_agents_account_desk_idx" ON "product_agents" ("id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "secrets_account_id_idx" ON "secrets" ("account_id","id");--> statement-breakpoint
CREATE INDEX "secrets_account_project_idx" ON "secrets" ("account_id","project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_read_owner_idx" ON "desk_read_states" ("account_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_versions_number_idx" ON "desk_versions" ("desk_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_versions_scope_idx" ON "desk_versions" ("id","desk_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_run_item_channel_idx" ON "deliveries" ("run_id","item_id","channel_id");--> statement-breakpoint
CREATE INDEX "deliveries_owner_idx" ON "deliveries" ("account_id","owner_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_delivery_preferences_owner_idx" ON "desk_delivery_preferences" ("account_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "desk_inbox_delivery_idx" ON "desk_inbox" ("delivery_id");--> statement-breakpoint
CREATE INDEX "desk_inbox_owner_idx" ON "desk_inbox" ("account_id","owner_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "notification_channels_scope_idx" ON "notification_channels" ("id","account_id","owner_user_id");--> statement-breakpoint
CREATE INDEX "notification_channels_owner_idx" ON "notification_channels" ("account_id","owner_user_id");--> statement-breakpoint
ALTER TABLE "product_agent_memory" ADD CONSTRAINT "product_agent_memory_UD6bdk7UJnV2_fkey" FOREIGN KEY ("agent_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD CONSTRAINT "product_agent_runs_draft_editor_user_id_user_id_fkey" FOREIGN KEY ("draft_editor_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD CONSTRAINT "product_agent_runs_ub0ctdUU8UR1_fkey" FOREIGN KEY ("agent_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD CONSTRAINT "product_agent_runs_C1e2XARzXZi7_fkey" FOREIGN KEY ("version_id","agent_id","account_id") REFERENCES "desk_versions"("id","desk_id","account_id");--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_Q6d2nPHDCqpi_fkey" FOREIGN KEY ("active_version_id","id","account_id") REFERENCES "desk_versions"("id","desk_id","account_id");--> statement-breakpoint
ALTER TABLE "product_suggestions" ADD CONSTRAINT "product_suggestions_ej8R6zmY1GZy_fkey" FOREIGN KEY ("agent_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "secret_uses" ADD CONSTRAINT "secret_uses_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "secret_uses" ADD CONSTRAINT "secret_uses_account_id_secret_id_secrets_account_id_id_fkey" FOREIGN KEY ("account_id","secret_id") REFERENCES "secrets"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_created_by_user_id_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_updated_by_user_id_fkey" FOREIGN KEY ("updated_by") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_account_id_project_id_projects_account_id_id_fkey" FOREIGN KEY ("account_id","project_id") REFERENCES "projects"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_read_states" ADD CONSTRAINT "desk_read_states_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_read_states" ADD CONSTRAINT "desk_read_states_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_versions" ADD CONSTRAINT "desk_versions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_versions" ADD CONSTRAINT "desk_versions_author_user_id_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "desk_versions" ADD CONSTRAINT "desk_versions_lE14JG0my9qU_fkey" FOREIGN KEY ("desk_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "deliveries" ADD CONSTRAINT "deliveries_KrMihuVHUppl_fkey" FOREIGN KEY ("channel_id","account_id","owner_user_id") REFERENCES "notification_channels"("id","account_id","owner_user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_delivery_preferences" ADD CONSTRAINT "desk_delivery_preferences_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_delivery_preferences" ADD CONSTRAINT "desk_delivery_preferences_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_inbox" ADD CONSTRAINT "desk_inbox_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_inbox" ADD CONSTRAINT "desk_inbox_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_inbox" ADD CONSTRAINT "desk_inbox_delivery_id_deliveries_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "deliveries"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_desk_scope_check" CHECK (("scope" = 'project' and "project_id" is not null and "owner_user_id" is null) or ("scope" = 'personal' and "project_id" is null and "owner_user_id" is not null) or ("scope" = 'organization' and "project_id" is null and "owner_user_id" is null));