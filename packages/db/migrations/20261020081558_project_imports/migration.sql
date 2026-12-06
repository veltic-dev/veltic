CREATE TABLE "project_imports" (
	"project_id" uuid PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"repository_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"progress" jsonb NOT NULL,
	"ready_at" timestamp with time zone,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"recoveries" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "project_imports_queue_idx" ON "project_imports" ("ready_at","lease_expires_at");--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_repository_id_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_imports" ADD CONSTRAINT "project_imports_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;