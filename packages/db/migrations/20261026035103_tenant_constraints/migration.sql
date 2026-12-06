CREATE TABLE "github_review_feedback_retries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"head_sha" text NOT NULL,
	"delivery_ids" jsonb DEFAULT '[]' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"first_received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "device_code" ADD COLUMN "requested_ip" text;--> statement-breakpoint
ALTER TABLE "device_code" ADD COLUMN "requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_spend" ADD COLUMN "budget_user_id" text;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "rubric_grade_runs" ADD COLUMN "requested_by_user_id" text;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "github_webhook_deliveries" ADD CONSTRAINT "github_webhook_deliveries_dedupe_key_key" UNIQUE("dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sentry_connections_scope_idx" ON "sentry_connections" ("account_id","project_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "sentry_deliveries_connection_dedupe_idx" ON "sentry_deliveries" ("connection_id","dedupe_key");--> statement-breakpoint
CREATE UNIQUE INDEX "github_review_feedback_retries_repo_sha_idx" ON "github_review_feedback_retries" ("account_id","repository_id","head_sha");--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_budget_user_id_user_id_fkey" FOREIGN KEY ("budget_user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "rubric_grade_runs" ADD CONSTRAINT "rubric_grade_runs_requested_by_user_id_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "sentry_connections" ADD CONSTRAINT "sentry_connections_lVPD1Z2Ki7CM_fkey" FOREIGN KEY ("account_id","project_id") REFERENCES "projects"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD CONSTRAINT "sentry_deliveries_uQMVV6ZFyZ0J_fkey" FOREIGN KEY ("account_id","project_id") REFERENCES "projects"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sentry_deliveries" ADD CONSTRAINT "sentry_deliveries_dfnwug0TLP4n_fkey" FOREIGN KEY ("account_id","project_id","connection_id") REFERENCES "sentry_connections"("account_id","project_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_feedback_retries" ADD CONSTRAINT "github_review_feedback_retries_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_feedback_retries" ADD CONSTRAINT "github_review_feedback_retries_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_feedback_retries" ADD CONSTRAINT "github_review_feedback_retries_8V2FqRvih3SC_fkey" FOREIGN KEY ("account_id","project_id") REFERENCES "projects"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_mirrors" ADD CONSTRAINT "github_review_mirrors_Ho1sH3IUkY6y_fkey" FOREIGN KEY ("account_id","project_id") REFERENCES "projects"("account_id","id") ON DELETE CASCADE;