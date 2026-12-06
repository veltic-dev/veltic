CREATE TABLE "integration_account_links" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_user_id" text NOT NULL,
	"external_user_name" text DEFAULT '' NOT NULL,
	"token_ref" text DEFAULT '' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_external_refs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"task_id" uuid,
	"external_id" text NOT NULL,
	"external_key" text DEFAULT '' NOT NULL,
	"external_url" text DEFAULT '' NOT NULL,
	"external_parent_id" text DEFAULT '' NOT NULL,
	"data" jsonb DEFAULT '{}' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"delivery_id" text NOT NULL,
	"kind" text DEFAULT 'unknown' NOT NULL,
	"external_user_id" text,
	"task_id" uuid,
	"self_generated" boolean DEFAULT false NOT NULL,
	"payload" jsonb DEFAULT '{}' NOT NULL,
	"result" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_installs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid,
	"provider" text NOT NULL,
	"external_workspace_id" text NOT NULL,
	"external_workspace_name" text DEFAULT '' NOT NULL,
	"installed_by_user_id" text NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"sample" boolean DEFAULT true NOT NULL,
	"token_ref" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_mcp_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" uuid,
	"token_hash" text NOT NULL,
	"providers" text[] DEFAULT '{}'::text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_outbound_calls" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"method" text NOT NULL,
	"task_id" uuid,
	"dedupe_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'sent' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration_pending_actions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"install_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"kind" text NOT NULL,
	"external_user_id" text NOT NULL,
	"user_id" text,
	"task_id" uuid,
	"payload" jsonb DEFAULT '{}' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "integration_links_install_user_idx" ON "integration_account_links" ("install_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_links_install_external_idx" ON "integration_account_links" ("install_id","external_user_id");--> statement-breakpoint
CREATE INDEX "integration_links_user_idx" ON "integration_account_links" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_refs_install_kind_external_idx" ON "integration_external_refs" ("install_id","kind","external_id");--> statement-breakpoint
CREATE INDEX "integration_refs_task_idx" ON "integration_external_refs" ("task_id");--> statement-breakpoint
CREATE INDEX "integration_refs_project_idx" ON "integration_external_refs" ("project_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_inbound_install_delivery_idx" ON "integration_inbound_events" ("install_id","delivery_id");--> statement-breakpoint
CREATE INDEX "integration_inbound_install_created_idx" ON "integration_inbound_events" ("install_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_installs_account_provider_ws_idx" ON "integration_installs" ("account_id","provider","external_workspace_id");--> statement-breakpoint
CREATE INDEX "integration_installs_project_idx" ON "integration_installs" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_mcp_tokens_hash_idx" ON "integration_mcp_tokens" ("token_hash");--> statement-breakpoint
CREATE INDEX "integration_mcp_tokens_owner_idx" ON "integration_mcp_tokens" ("account_id","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "integration_outbound_install_dedupe_idx" ON "integration_outbound_calls" ("install_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "integration_outbound_task_idx" ON "integration_outbound_calls" ("task_id");--> statement-breakpoint
CREATE INDEX "integration_outbound_install_created_idx" ON "integration_outbound_calls" ("install_id","created_at");--> statement-breakpoint
CREATE INDEX "integration_pending_install_status_idx" ON "integration_pending_actions" ("install_id","status");--> statement-breakpoint
ALTER TABLE "integration_account_links" ADD CONSTRAINT "integration_account_links_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_account_links" ADD CONSTRAINT "integration_account_links_zfa5TNENJEg4_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_account_links" ADD CONSTRAINT "integration_account_links_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_external_refs" ADD CONSTRAINT "integration_external_refs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_external_refs" ADD CONSTRAINT "integration_external_refs_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_external_refs" ADD CONSTRAINT "integration_external_refs_2nyBzkJUWVD3_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_external_refs" ADD CONSTRAINT "integration_external_refs_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_inbound_events" ADD CONSTRAINT "integration_inbound_events_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_inbound_events" ADD CONSTRAINT "integration_inbound_events_g0D2VZcT0Ptw_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_inbound_events" ADD CONSTRAINT "integration_inbound_events_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "integration_installs" ADD CONSTRAINT "integration_installs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_installs" ADD CONSTRAINT "integration_installs_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_installs" ADD CONSTRAINT "integration_installs_installed_by_user_id_user_id_fkey" FOREIGN KEY ("installed_by_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "integration_mcp_tokens" ADD CONSTRAINT "integration_mcp_tokens_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_mcp_tokens" ADD CONSTRAINT "integration_mcp_tokens_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_mcp_tokens" ADD CONSTRAINT "integration_mcp_tokens_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_outbound_calls" ADD CONSTRAINT "integration_outbound_calls_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_outbound_calls" ADD CONSTRAINT "integration_outbound_calls_wehDWmvjU969_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_outbound_calls" ADD CONSTRAINT "integration_outbound_calls_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "integration_pending_actions" ADD CONSTRAINT "integration_pending_actions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_pending_actions" ADD CONSTRAINT "integration_pending_actions_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_pending_actions" ADD CONSTRAINT "integration_pending_actions_9wwjMiPrbzPG_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_pending_actions" ADD CONSTRAINT "integration_pending_actions_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "integration_pending_actions" ADD CONSTRAINT "integration_pending_actions_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL;