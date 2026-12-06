import {
  type PgTableExtraConfigValue,
  foreignKey,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  uniqueIndex,
  uuid,
  timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { DeskDefinition, DeskImprovementOutput } from "@veltic/shared";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";
import { productAgents, productSuggestions } from "./product.ts";
import { tasks } from "./board.ts";

export const deskVersions = pgTable(
  "desk_versions",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    deskId: uuid("desk_id").notNull(),
    number: integer("number").notNull(),
    definition: jsonb("definition").$type<DeskDefinition>().notNull(),
    authorUserId: text("author_user_id")
      .notNull()
      .references(() => user.id),
    note: text("note"),
    proposalId: uuid("proposal_id"),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    uniqueIndex("desk_versions_number_idx").on(t.deskId, t.number),
    uniqueIndex("desk_versions_scope_idx").on(t.id, t.deskId, t.accountId),
    foreignKey({
      columns: [t.deskId, t.accountId],
      foreignColumns: [productAgents.id, productAgents.accountId],
    }).onDelete("cascade"),
  ],
);
export const deskReadStates = pgTable(
  "desk_read_states",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    readThrough: timestamp("read_through", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
  },
  (t): PgTableExtraConfigValue[] => [uniqueIndex("desk_read_owner_idx").on(t.accountId, t.ownerUserId)],
);

// Desks semantic memory, separate from source snapshots and run bookkeeping.
export const deskMemory = pgTable(
  "desk_memory",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    deskId: uuid("desk_id").notNull(),
    scope: text("scope", { enum: ["personal", "project", "organization"] }).notNull(),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    productKey: text("product_key").notNull(),
    kind: text("kind", { enum: ["reported", "dismissed", "resolved"] })
      .notNull()
      .default("reported"),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    fingerprint: text("fingerprint").notNull(),
    embedding: real("embedding").array().notNull(),
    severity: text("severity", { enum: ["p0", "p1", "p2", "p3"] }).notNull(),
    suggestionId: uuid("suggestion_id").references(() => productSuggestions.id, { onDelete: "set null" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    timesSeen: integer("times_seen").notNull().default(1),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({
      columns: [t.deskId, t.accountId],
      foreignColumns: [productAgents.id, productAgents.accountId],
    }).onDelete("cascade"),
    uniqueIndex("desk_memory_fingerprint_idx").on(t.deskId, t.productKey, t.fingerprint),
    index("desk_memory_recency_idx").on(t.accountId, t.deskId, t.lastSeen),
    check(
      "desk_memory_owner_check",
      sql`(${t.scope} = 'personal' and ${t.ownerUserId} is not null) or (${t.scope} in ('project', 'organization') and ${t.ownerUserId} is null)`,
    ),
    check("desk_memory_embedding_check", sql`array_length(${t.embedding}, 1) = 768`),
  ],
);

// Desk improvements
export const deskImprovements = pgTable("desk_improvements", {
  id: id(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  deskId: uuid("desk_id").notNull(),
  baseVersionId: uuid("base_version_id").notNull(),
  analysisRunId: uuid("analysis_run_id").notNull(),
  sourceRunId: uuid("source_run_id"),
  requestedByUserId: text("requested_by_user_id").notNull().references(() => user.id),
  status: text("status", { enum: ["queued", "ready", "approved", "dismissed", "failed"] }).notNull().default("queued"),
  proposalRevision: integer("proposal_revision").notNull().default(0),
  payload: jsonb("payload").$type<DeskImprovementOutput>(),
  evidence: jsonb("evidence").$type<Array<{ id: string; runId: string; projectId?: string }>>().notNull().default([]),
  analysis: jsonb("analysis").$type<unknown>().notNull(),
  trialRunId: uuid("trial_run_id"),
  approvedVersionId: uuid("approved_version_id"),
  approvedByUserId: text("approved_by_user_id").references(() => user.id),
  dismissReason: text("dismiss_reason"),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  foreignKey({ columns: [t.deskId, t.accountId], foreignColumns: [productAgents.id, productAgents.accountId] }).onDelete("cascade"),
  foreignKey({ columns: [t.baseVersionId, t.deskId, t.accountId], foreignColumns: [deskVersions.id, deskVersions.deskId, deskVersions.accountId] }),
  uniqueIndex("desk_improvement_analysis_idx").on(t.analysisRunId),
  index("desk_improvement_history_idx").on(t.accountId, t.deskId, t.createdAt),
]);
