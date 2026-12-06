CREATE TABLE "observability_settings" (
	"account_id" uuid PRIMARY KEY,
	"enabled" boolean DEFAULT false NOT NULL,
	"endpoint" text,
	"protocol" text DEFAULT 'http/json' NOT NULL,
	"header_names" text[] DEFAULT '{}'::text[] NOT NULL,
	"encrypted_headers" jsonb,
	"capture_content" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"last_export_at" timestamp with time zone,
	"span_count" bigint DEFAULT 0 NOT NULL,
	"last_error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "observability_settings" ADD CONSTRAINT "observability_settings_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;