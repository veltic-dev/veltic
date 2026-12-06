CREATE TABLE "review_sandboxes" (
	"workspace_id" uuid PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"driver" text NOT NULL,
	"external_id" text NOT NULL,
	"volume_id" text,
	"url" text NOT NULL,
	"headers" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "review_sandboxes_project_idx" ON "review_sandboxes" ("account_id","project_id");--> statement-breakpoint
ALTER TABLE "review_sandboxes" ADD CONSTRAINT "review_sandboxes_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "review_sandboxes" ADD CONSTRAINT "review_sandboxes_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");