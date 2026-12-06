CREATE TABLE "member_spend" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"workspace_id" uuid,
	"amount" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"account_id" uuid NOT NULL,
	"team_id" uuid,
	"user_id" text,
	CONSTRAINT "team_members_pkey" PRIMARY KEY("team_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "team_projects" (
	"account_id" uuid NOT NULL,
	"team_id" uuid,
	"project_id" uuid,
	"role" text DEFAULT 'member' NOT NULL,
	CONSTRAINT "team_projects_pkey" PRIMARY KEY("team_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "teams" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb DEFAULT '{}' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "run_summaries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"owner_user_id" text NOT NULL,
	"workspace_id" uuid,
	"workspace_revision" integer NOT NULL,
	"share_id" uuid,
	"candidate" text,
	"content" jsonb NOT NULL,
	"approved_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "teammate_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"sender_user_id" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"share_id" uuid NOT NULL,
	"candidate" text NOT NULL,
	"changes" jsonb NOT NULL,
	"summary" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_outbox" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"invitation_id" uuid NOT NULL,
	"to" text NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"logged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"guest" boolean DEFAULT false NOT NULL,
	"projects" jsonb DEFAULT '[]' NOT NULL,
	"invited_by_user_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "session" ADD COLUMN "active_account_id" uuid;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "scope" text DEFAULT 'owner' NOT NULL;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "account_members" ADD COLUMN "guest" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account_members" ADD COLUMN "monthly_limit" double precision;--> statement-breakpoint
ALTER TABLE "account_members" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_members" ADD COLUMN "role" text DEFAULT 'member' NOT NULL;--> statement-breakpoint
CREATE INDEX "member_spend_month_idx" ON "member_spend" ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "teams_account_id_idx" ON "teams" ("account_id","id");--> statement-breakpoint
CREATE INDEX "run_summaries_owner_idx" ON "run_summaries" ("account_id","owner_user_id","workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "run_summaries_share_idx" ON "run_summaries" ("share_id");--> statement-breakpoint
CREATE INDEX "teammate_handoffs_recipient_idx" ON "teammate_handoffs" ("account_id","recipient_user_id","project_id");--> statement-breakpoint
CREATE INDEX "teammate_handoffs_sender_idx" ON "teammate_handoffs" ("account_id","sender_user_id","project_id");--> statement-breakpoint
CREATE INDEX "email_outbox_account_idx" ON "email_outbox" ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "org_invitations_token_idx" ON "org_invitations" ("token_hash");--> statement-breakpoint
CREATE INDEX "org_invitations_account_idx" ON "org_invitations" ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "org_invitations_email_idx" ON "org_invitations" ("account_id","email");--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "member_spend" ADD CONSTRAINT "member_spend_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_account_id_team_id_teams_account_id_id_fkey" FOREIGN KEY ("account_id","team_id") REFERENCES "teams"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_QbQUdA4P541P_fkey" FOREIGN KEY ("account_id","user_id") REFERENCES "account_members"("account_id","user_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_projects" ADD CONSTRAINT "team_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "team_projects" ADD CONSTRAINT "team_projects_account_id_team_id_teams_account_id_id_fkey" FOREIGN KEY ("account_id","team_id") REFERENCES "teams"("account_id","id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_summaries" ADD CONSTRAINT "run_summaries_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_summaries" ADD CONSTRAINT "run_summaries_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_summaries" ADD CONSTRAINT "run_summaries_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "run_summaries" ADD CONSTRAINT "run_summaries_workspace_id_agent_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "agent_workspaces"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "run_summaries" ADD CONSTRAINT "run_summaries_share_id_shared_changes_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shared_changes"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teammate_handoffs" ADD CONSTRAINT "teammate_handoffs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teammate_handoffs" ADD CONSTRAINT "teammate_handoffs_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "teammate_handoffs" ADD CONSTRAINT "teammate_handoffs_sender_user_id_user_id_fkey" FOREIGN KEY ("sender_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "teammate_handoffs" ADD CONSTRAINT "teammate_handoffs_recipient_user_id_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "user"("id");--> statement-breakpoint
ALTER TABLE "teammate_handoffs" ADD CONSTRAINT "teammate_handoffs_share_id_shared_changes_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shared_changes"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_invitation_id_org_invitations_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "org_invitations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "org_invitations" ADD CONSTRAINT "org_invitations_invited_by_user_id_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "user"("id");