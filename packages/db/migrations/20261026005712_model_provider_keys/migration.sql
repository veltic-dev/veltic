CREATE TABLE "model_provider_keys" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text,
	"scope" text NOT NULL,
	"provider" text NOT NULL,
	"ciphertext" text NOT NULL,
	"iv" text NOT NULL,
	"tag" text NOT NULL,
	"key_version" integer NOT NULL,
	"last4" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"checked_at" timestamp with time zone,
	"check_status" text DEFAULT 'unchecked' NOT NULL,
	"check_message" text,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_provider_keys_scope_provider_idx" UNIQUE NULLS NOT DISTINCT("account_id","scope","owner_user_id","provider"),
	CONSTRAINT "model_provider_keys_scope_check" CHECK (("scope" = 'personal' and "owner_user_id" is not null) or ("scope" = 'organization' and "owner_user_id" is null))
);
--> statement-breakpoint
ALTER TABLE "model_provider_keys" ADD CONSTRAINT "model_provider_keys_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "model_provider_keys" ADD CONSTRAINT "model_provider_keys_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;