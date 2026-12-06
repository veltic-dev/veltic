ALTER TABLE "preview_grants" ADD COLUMN "keep_alive" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "preview_grants" ADD COLUMN "wake_on_visit" boolean DEFAULT false NOT NULL;