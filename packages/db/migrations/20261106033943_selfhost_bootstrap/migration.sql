CREATE TABLE "instance_settings" (
	"id" text PRIMARY KEY,
	"owner_user_id" text,
	"account_id" uuid,
	"setup_code_hash" text,
	"setup_boot_id" text,
	"setup_completed_at" timestamp with time zone,
	"models_configured" boolean DEFAULT false NOT NULL,
	"password_signin" boolean,
	"email_provider" text,
	"email_from" text,
	"email_secret_ciphertext" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE RESTRICT;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD CONSTRAINT "instance_settings_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE RESTRICT;