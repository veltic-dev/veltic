CREATE TABLE "rubric_grade_runs" (
	"id" uuid PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"candidate" text NOT NULL,
	"snapshot_shas" jsonb NOT NULL,
	"reserved_usd" double precision NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "rubric" jsonb;--> statement-breakpoint
CREATE INDEX "rubric_grade_runs_project_idx" ON "rubric_grade_runs" ("account_id","project_id");--> statement-breakpoint
ALTER TABLE "rubric_grade_runs" ADD CONSTRAINT "rubric_grade_runs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rubric_grade_runs" ADD CONSTRAINT "rubric_grade_runs_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "rubric_grade_runs" ADD CONSTRAINT "rubric_grade_runs_share_id_shared_changes_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shared_changes"("id") ON DELETE CASCADE;