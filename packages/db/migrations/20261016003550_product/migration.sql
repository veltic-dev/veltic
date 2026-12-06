CREATE TABLE "product_agent_memory" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"reserved_usd" double precision DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"settings" jsonb NOT NULL,
	"lease_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "product_agents" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"service_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"pause_reason" text,
	"cadence_multiplier" integer DEFAULT 1 NOT NULL,
	"next_run_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_impact_checks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"suggestion_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"verdict" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_shots" (
	"id" text PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"path" text NOT NULL,
	"viewport" integer NOT NULL,
	"mime_type" text NOT NULL,
	"data" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_suggestions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"title" text NOT NULL,
	"problem" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"severity" text NOT NULL,
	"confidence" double precision NOT NULL,
	"proposed_change" text NOT NULL,
	"predicted_metric" text NOT NULL,
	"check_date" timestamp with time zone,
	"status" text DEFAULT 'new' NOT NULL,
	"reject_reason" text,
	"revisit_condition" text,
	"task_id" uuid,
	"snoozed_until" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automation_runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"automation_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone,
	"source_event_id" text,
	"budget_month" text NOT NULL,
	"template_version" integer NOT NULL,
	"rendered_prompt" text NOT NULL,
	"reserved_micros" bigint DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"outcome" text NOT NULL,
	"cloud_approved_at" timestamp with time zone,
	"body" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "product_memory_key_idx" ON "product_agent_memory" ("agent_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "product_runs_window_idx" ON "product_agent_runs" ("agent_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "product_runs_project_idx" ON "product_agent_runs" ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "product_agents_scope_idx" ON "product_agents" ("id","project_id","account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_agents_service_idx" ON "product_agents" ("service_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_impact_merge_idx" ON "product_impact_checks" ("suggestion_id","share_id");--> statement-breakpoint
CREATE UNIQUE INDEX "product_suggestions_fingerprint_idx" ON "product_suggestions" ("project_id","fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_schedule_idx" ON "automation_runs" ("automation_id","scheduled_for");--> statement-breakpoint
CREATE UNIQUE INDEX "automation_runs_event_idx" ON "automation_runs" ("automation_id","source_event_id");--> statement-breakpoint
CREATE INDEX "automation_runs_owner_idx" ON "automation_runs" ("account_id","owner_user_id","automation_id");--> statement-breakpoint
ALTER TABLE "product_agent_memory" ADD CONSTRAINT "product_agent_memory_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agent_memory" ADD CONSTRAINT "product_agent_memory_mGLidrQ6GIqM_fkey" FOREIGN KEY ("agent_id","project_id","account_id") REFERENCES "product_agents"("id","project_id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD CONSTRAINT "product_agent_runs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD CONSTRAINT "product_agent_runs_pKyRReNOtucn_fkey" FOREIGN KEY ("agent_id","project_id","account_id") REFERENCES "product_agents"("id","project_id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_service_user_id_user_id_fkey" FOREIGN KEY ("service_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "product_impact_checks" ADD CONSTRAINT "product_impact_checks_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_impact_checks" ADD CONSTRAINT "product_impact_checks_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_impact_checks" ADD CONSTRAINT "product_impact_checks_suggestion_id_product_suggestions_id_fkey" FOREIGN KEY ("suggestion_id") REFERENCES "product_suggestions"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_impact_checks" ADD CONSTRAINT "product_impact_checks_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id");--> statement-breakpoint
ALTER TABLE "product_shots" ADD CONSTRAINT "product_shots_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_shots" ADD CONSTRAINT "product_shots_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_shots" ADD CONSTRAINT "product_shots_run_id_product_agent_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "product_agent_runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_suggestions" ADD CONSTRAINT "product_suggestions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "product_suggestions" ADD CONSTRAINT "product_suggestions_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id");--> statement-breakpoint
ALTER TABLE "product_suggestions" ADD CONSTRAINT "product_suggestions_rHMeDkj7BUfm_fkey" FOREIGN KEY ("agent_id","project_id","account_id") REFERENCES "product_agents"("id","project_id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_automation_id_automations_id_fkey" FOREIGN KEY ("automation_id") REFERENCES "automations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;