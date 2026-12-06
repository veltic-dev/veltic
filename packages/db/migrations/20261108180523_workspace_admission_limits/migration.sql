CREATE TABLE "workspace_admissions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "workspace_admissions_account_time_idx" ON "workspace_admissions" ("account_id","created_at");--> statement-breakpoint
ALTER TABLE "workspace_admissions" ADD CONSTRAINT "workspace_admissions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_admissions" ADD CONSTRAINT "workspace_admissions_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;