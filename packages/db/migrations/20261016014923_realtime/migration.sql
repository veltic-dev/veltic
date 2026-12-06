CREATE TABLE "realtime_events" (
	"scope_key" text,
	"account_id" uuid NOT NULL,
	"owner_user_id" text,
	"cursor" bigint,
	"topic" text NOT NULL,
	"source_seq" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "realtime_events_pkey" PRIMARY KEY("scope_key","cursor")
);
--> statement-breakpoint
CREATE TABLE "realtime_pending" (
	"id" bigserial PRIMARY KEY,
	"scope_key" text NOT NULL,
	"account_id" uuid NOT NULL,
	"owner_user_id" text,
	"topic" text NOT NULL,
	"source_seq" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "realtime_scopes" (
	"key" text PRIMARY KEY,
	"account_id" uuid NOT NULL,
	"owner_user_id" text,
	"cursor" bigint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX "realtime_pending_order_idx" ON "realtime_pending" ("created_at","id");--> statement-breakpoint
ALTER TABLE "realtime_events" ADD CONSTRAINT "realtime_events_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "realtime_events" ADD CONSTRAINT "realtime_events_scope_key_realtime_scopes_key_fkey" FOREIGN KEY ("scope_key") REFERENCES "realtime_scopes"("key") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "realtime_pending" ADD CONSTRAINT "realtime_pending_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "realtime_scopes" ADD CONSTRAINT "realtime_scopes_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;