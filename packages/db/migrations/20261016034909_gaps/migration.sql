ALTER TABLE "member_spend" ADD COLUMN "product_run_id" uuid;--> statement-breakpoint
CREATE INDEX "realtime_events_created_at_idx" ON "realtime_events" ("created_at");--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_product_run_id_product_agent_runs_id_fkey" FOREIGN KEY ("product_run_id") REFERENCES "product_agent_runs"("id") ON DELETE SET NULL;