CREATE TABLE "github_review_mirrors" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"branch" text NOT NULL,
	"head_sha" text NOT NULL,
	"installation_id" text NOT NULL,
	"github_repository_id" text NOT NULL,
	"remote" text NOT NULL,
	"pr_number" integer,
	"url" text,
	"state" text DEFAULT 'draft' NOT NULL,
	"github_updated_at" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "github_review_mirrors_snapshot_repo_idx" ON "github_review_mirrors" ("share_id","repository_id");--> statement-breakpoint
CREATE INDEX "github_review_mirrors_sha_idx" ON "github_review_mirrors" ("account_id","repository_id","head_sha");--> statement-breakpoint
ALTER TABLE "github_review_mirrors" ADD CONSTRAINT "github_review_mirrors_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_mirrors" ADD CONSTRAINT "github_review_mirrors_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_mirrors" ADD CONSTRAINT "github_review_mirrors_repository_id_repositories_id_fkey" FOREIGN KEY ("repository_id") REFERENCES "repositories"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "github_review_mirrors" ADD CONSTRAINT "github_review_mirrors_share_id_shared_changes_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shared_changes"("id") ON DELETE CASCADE;