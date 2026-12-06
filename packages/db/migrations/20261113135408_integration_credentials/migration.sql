CREATE TABLE "integration_credentials" (
	"install_id" uuid PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" text,
	"external_workspace_id" text DEFAULT '' NOT NULL,
	"encrypted" jsonb,
	"hint" text DEFAULT '' NOT NULL,
	"checked_at" timestamp with time zone,
	"check_message" text DEFAULT '' NOT NULL,
	"settings" jsonb DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "integration_credentials_scope_idx" UNIQUE NULLS NOT DISTINCT("account_id","project_id","provider","owner_user_id"),
	CONSTRAINT "integration_credentials_scope_check" CHECK (("scope" = 'personal' and "owner_user_id" is not null) or ("scope" = 'project' and "owner_user_id" is null))
);
--> statement-breakpoint
ALTER TABLE "integration_outbound_calls" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_outbound_calls" ADD COLUMN "last_error" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_install_id_integration_installs_id_fkey" FOREIGN KEY ("install_id") REFERENCES "integration_installs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;