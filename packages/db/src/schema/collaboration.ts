import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentWorkspaces } from "./agents.ts";
import { user } from "./auth.ts";
import { sharedChanges } from "./board.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

/* Drafts stay owner-private. Only an explicit approval publishes their selected content
   beside an immutable review candidate. */
export const runSummaries = pgTable(
  "run_summaries",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    workspaceId: uuid("workspace_id").references(() => agentWorkspaces.id, { onDelete: "set null" }),
    workspaceRevision: integer("workspace_revision").notNull(),
    shareId: uuid("share_id").references(() => sharedChanges.id, { onDelete: "cascade" }),
    candidate: text("candidate"),
    content: jsonb("content").notNull(),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("run_summaries_owner_idx").on(t.accountId, t.ownerUserId, t.workspaceId),
    uniqueIndex("run_summaries_share_idx").on(t.shareId),
  ],
);

/* Teammates receive a published file selection and an approved summary. These rows never
   reference either person's private workspace or the same-owner agent_handoffs flow. */
export const teammateHandoffs = pgTable(
  "teammate_handoffs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    senderUserId: text("sender_user_id")
      .notNull()
      .references(() => user.id),
    recipientUserId: text("recipient_user_id")
      .notNull()
      .references(() => user.id),
    shareId: uuid("share_id")
      .notNull()
      .references(() => sharedChanges.id, { onDelete: "cascade" }),
    candidate: text("candidate").notNull(),
    changes: jsonb("changes").notNull(),
    summary: jsonb("summary").notNull(),
    status: text("status", { enum: ["pending", "accepted", "cancelled"] })
      .notNull()
      .default("pending"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("teammate_handoffs_recipient_idx").on(t.accountId, t.recipientUserId, t.projectId),
    index("teammate_handoffs_sender_idx").on(t.accountId, t.senderUserId, t.projectId),
  ],
);
