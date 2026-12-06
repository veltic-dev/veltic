import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { accounts, projects } from "./tenancy.ts";
import { repositories } from "./repos.ts";
import { sharedChanges } from "./board.ts";
import { createdAt, id, updatedAt } from "./common.ts";

// Historical snapshot bindings survive branch replacement for exact-SHA result routing.
export const githubReviewMirrors = pgTable(
  "github_review_mirrors",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    shareId: uuid("share_id")
      .notNull()
      .references(() => sharedChanges.id, { onDelete: "cascade" }),
    branch: text("branch").notNull(),
    headSha: text("head_sha").notNull(),
    installationId: text("installation_id").notNull(),
    githubRepositoryId: text("github_repository_id").notNull(),
    remote: text("remote").notNull(),
    prNumber: integer("pr_number"),
    url: text("url"),
    state: text("state").notNull().default("draft"),
    githubUpdatedAt: text("github_updated_at"),
    error: text("error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("github_review_mirrors_snapshot_repo_idx").on(t.shareId, t.repositoryId),
    index("github_review_mirrors_sha_idx").on(t.accountId, t.repositoryId, t.headSha),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);

// One bounded replay chain retains all receipts that raced a mirror publication.
export const githubReviewFeedbackRetries = pgTable(
  "github_review_feedback_retries",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id").notNull(),
    headSha: text("head_sha").notNull(),
    deliveryIds: jsonb("delivery_ids").$type<string[]>().notNull().default([]),
    attempts: integer("attempts").notNull().default(0),
    status: text("status").notNull().default("pending"),
    firstReceivedAt: timestamp("first_received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("github_review_feedback_retries_repo_sha_idx").on(t.accountId, t.repositoryId, t.headSha),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
  ],
);
