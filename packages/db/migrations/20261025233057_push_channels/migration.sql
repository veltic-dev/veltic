CREATE TABLE "web_push_config" (
	"id" text PRIMARY KEY,
	"encrypted_keys" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deliveries" ADD COLUMN "dedupe_key" text;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "details" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "encrypted_secret" jsonb;--> statement-breakpoint
ALTER TABLE "notification_channels" ADD COLUMN "bot_name" text;--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "desk_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deliveries" ALTER COLUMN "run_id" DROP NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "deliveries_dedupe_channel_idx" ON "deliveries" ("channel_id","dedupe_key");--> statement-breakpoint
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;