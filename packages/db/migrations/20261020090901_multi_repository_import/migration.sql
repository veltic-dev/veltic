ALTER TABLE "project_imports" DROP CONSTRAINT "project_imports_pkey";--> statement-breakpoint
ALTER TABLE "project_imports" ADD PRIMARY KEY ("repository_id");--> statement-breakpoint
ALTER TABLE "project_imports" ALTER COLUMN "workspace_id" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "project_imports_project_idx" ON "project_imports" ("account_id","project_id");