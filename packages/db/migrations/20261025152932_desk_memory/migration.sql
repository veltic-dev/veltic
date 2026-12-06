CREATE TABLE "desk_memory" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"account_id" uuid NOT NULL,
	"desk_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" text,
	"project_id" uuid,
	"product_key" text NOT NULL,
	"kind" text DEFAULT 'reported' NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"fingerprint" text NOT NULL,
	"embedding" real[] NOT NULL,
	"severity" text NOT NULL,
	"suggestion_id" uuid,
	"task_id" uuid,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"times_seen" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "desk_memory_owner_check" CHECK (("scope" = 'personal' and "owner_user_id" is not null) or ("scope" in ('project', 'organization') and "owner_user_id" is null)),
	CONSTRAINT "desk_memory_embedding_check" CHECK (array_length("embedding", 1) = 768)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "desk_memory_fingerprint_idx" ON "desk_memory" ("desk_id","product_key","fingerprint");--> statement-breakpoint
CREATE INDEX "desk_memory_recency_idx" ON "desk_memory" ("account_id","desk_id","last_seen");--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_owner_user_id_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "user"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_suggestion_id_product_suggestions_id_fkey" FOREIGN KEY ("suggestion_id") REFERENCES "product_suggestions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "desk_memory" ADD CONSTRAINT "desk_memory_8PL2mnYn9nCA_fkey" FOREIGN KEY ("desk_id","account_id") REFERENCES "product_agents"("id","account_id") ON DELETE CASCADE;