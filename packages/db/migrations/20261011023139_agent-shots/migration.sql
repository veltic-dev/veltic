CREATE TABLE "agent_shots" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"path" text NOT NULL,
	"viewport" text NOT NULL,
	"mime_type" text NOT NULL,
	"data" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_shots_workspace_idx" ON "agent_shots" ("workspace_id","created_at");--> statement-breakpoint
ALTER TABLE "agent_shots" ADD CONSTRAINT "agent_shots_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_shots" ADD CONSTRAINT "agent_shots_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "agent_shots" ADD CONSTRAINT "agent_shots_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");