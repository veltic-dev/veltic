CREATE TABLE "sandbox_backups" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"manifest" jsonb DEFAULT '{"version":1,"reason":"manual","databases":[]}' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"restored_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sandbox_policies" (
	"account_id" uuid PRIMARY KEY,
	"policy" jsonb DEFAULT '{"allowedHosts":[],"allowWorkspaceExtensions":true}' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_restores" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"backup_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"report" jsonb DEFAULT '{}' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sandbox_workspace_settings" (
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" uuid PRIMARY KEY,
	"allowances" text[] DEFAULT '{}'::text[] NOT NULL,
	"databases" jsonb DEFAULT '[]' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "sandbox_backups_workspace_idx" ON "sandbox_backups" ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "sandbox_restores_workspace_idx" ON "sandbox_restores" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "sandbox_backups" ADD CONSTRAINT "sandbox_backups_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_backups" ADD CONSTRAINT "sandbox_backups_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "sandbox_backups" ADD CONSTRAINT "sandbox_backups_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_policies" ADD CONSTRAINT "sandbox_policies_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_restores" ADD CONSTRAINT "sandbox_restores_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_restores" ADD CONSTRAINT "sandbox_restores_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "sandbox_restores" ADD CONSTRAINT "sandbox_restores_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_restores" ADD CONSTRAINT "sandbox_restores_backup_id_sandbox_backups_id_fkey" FOREIGN KEY ("backup_id") REFERENCES "sandbox_backups"("id");--> statement-breakpoint
ALTER TABLE "sandbox_workspace_settings" ADD CONSTRAINT "sandbox_workspace_settings_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_workspace_settings" ADD CONSTRAINT "sandbox_workspace_settings_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "sandbox_workspace_settings" ADD CONSTRAINT "sandbox_workspace_settings_vDt8QCrEQ9SI_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;