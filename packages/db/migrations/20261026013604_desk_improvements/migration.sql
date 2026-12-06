CREATE TABLE "desk_improvements" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"desk_id" uuid NOT NULL,
	"base_version_id" uuid NOT NULL,
	"analysis_run_id" uuid NOT NULL,
	"source_run_id" uuid,
	"requested_by_user_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"proposal_revision" integer DEFAULT 0 NOT NULL,
	"payload" jsonb,
	"evidence" jsonb DEFAULT '[]' NOT NULL,
	"analysis" jsonb NOT NULL,
	"trial_run_id" uuid,
	"approved_version_id" uuid,
	"approved_by_user_id" text,
	"dismiss_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "product_agent_runs" ADD COLUMN "purpose" text DEFAULT 'brief' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "improvement_weekly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "improvement_user_id" text;--> statement-breakpoint
ALTER TABLE "product_agents" ADD COLUMN "next_improvement_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "desk_versions" ADD COLUMN "proposal_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "desk_improvement_analysis_idx" ON "desk_improvements" ("analysis_run_id");--> statement-breakpoint
CREATE INDEX "desk_improvement_history_idx" ON "desk_improvements" ("account_id","desk_id","created_at");--> statement-breakpoint
ALTER TABLE "product_agents" ADD CONSTRAINT "product_agents_improvement_user_id_user_id_fkey" FOREIGN KEY ("improvement_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "desk_improvements" ADD CONSTRAINT "desk_improvements_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_improvements" ADD CONSTRAINT "desk_improvements_requested_by_user_id_user_id_fkey" FOREIGN KEY ("requested_by_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "desk_improvements" ADD CONSTRAINT "desk_improvements_approved_by_user_id_user_id_fkey" FOREIGN KEY ("approved_by_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "desk_improvements" ADD CONSTRAINT "desk_improvements_DitjrY0orWrW_fkey" FOREIGN KEY ("desk_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_improvements" ADD CONSTRAINT "desk_improvements_7pAIbfTq2NwC_fkey" FOREIGN KEY ("base_version_id","desk_id","account_id") REFERENCES "desk_versions"("id","desk_id","account_id");