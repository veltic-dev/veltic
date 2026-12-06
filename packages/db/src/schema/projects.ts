import { index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { ProjectImport } from "@veltic/shared";
import { agentWorkspaces } from "./agents.ts";
import { user } from "./auth.ts";
import { createdAt } from "./common.ts";
import { jobs } from "./ops.ts";
import { repositories } from "./repos.ts";
import { accounts, projects } from "./tenancy.ts";

/* Durable import queue. Only its progress is projected to shared project metadata. */
export const projectImports = pgTable(
  "project_imports",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    repositoryId: uuid("repository_id")
      .primaryKey()
      .references(() => repositories.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    progress: jsonb("progress").$type<ProjectImport>().notNull(),
    readyAt: timestamp("ready_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    recoveries: integer("recoveries").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index("project_imports_queue_idx").on(t.readyAt, t.leaseExpiresAt),
    index("project_imports_project_idx").on(t.accountId, t.projectId),
  ],
);

/* Kept after project deletion so reconnects can observe the actual teardown result. */
export const projectDeletions = pgTable(
  "project_deletions",
  {
    jobId: uuid("job_id")
      .primaryKey()
      .references(() => jobs.id),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    requestedByUserId: text("requested_by_user_id")
      .notNull()
      .references(() => user.id),
    status: text("status", { enum: ["pending", "succeeded", "failed"] })
      .notNull()
      .default("pending"),
    error: text("error"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("project_deletions_project_idx").on(t.accountId, t.projectId)],
);

/* Disposable check compute is tracked outside the long-running check transaction. */
export const reviewSandboxes = pgTable(
  "review_sandboxes",
  {
    workspaceId: uuid("workspace_id").primaryKey(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    driver: text("driver").notNull(),
    externalId: text("external_id").notNull(),
    volumeId: text("volume_id"),
    url: text("url").notNull(),
    headers: jsonb("headers").$type<Record<string, string>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("review_sandboxes_project_idx").on(t.accountId, t.projectId)],
);
