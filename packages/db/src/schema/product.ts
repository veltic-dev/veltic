import {
  type PgTableExtraConfigValue,
  check,
  boolean,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { DeskBrief, DeskCoverage, DeskInput, ProductAgentSettings, ProductFinding } from "@veltic/shared";
import { user } from "./auth.ts";
import { deskVersions } from "./desks.ts";
import { tasks } from "./board.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

export const productAgents = pgTable(
  "product_agents",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["personal", "project", "organization"] }).notNull().default("project"),
    ownerUserId: text("owner_user_id").references(() => user.id),
    coverage: jsonb("coverage").$type<DeskCoverage>().notNull().default({ allProjects: false, projectIds: [], externalProducts: [] }),
    activeVersionId: uuid("active_version_id"),
    improvementWeekly: boolean("improvement_weekly").notNull().default(false),
    improvementUserId: text("improvement_user_id").references(() => user.id),
    nextImprovementAt: timestamp("next_improvement_at", { withTimezone: true }),
    serviceUserId: text("service_user_id")
      .notNull()
      .references(() => user.id),
    kind: text("kind", { enum: ["walkthrough", "competitors", "market"] }).notNull(),
    name: text("name").notNull(),
    settings: jsonb("settings").$type<ProductAgentSettings>().notNull(),
    status: text("status", { enum: ["active", "paused", "throttled"] })
      .notNull()
      .default("active"),
    pauseReason: text("pause_reason"),
    cadenceMultiplier: integer("cadence_multiplier").notNull().default(1),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    check("product_agents_desk_scope_check", sql`(${t.scope} = 'project' and ${t.projectId} is not null and ${t.ownerUserId} is null) or (${t.scope} = 'personal' and ${t.projectId} is null and ${t.ownerUserId} is not null) or (${t.scope} = 'organization' and ${t.projectId} is null and ${t.ownerUserId} is null)`),
    foreignKey({ columns: [t.activeVersionId, t.id, t.accountId], foreignColumns: [deskVersions.id, deskVersions.deskId, deskVersions.accountId] }),
    uniqueIndex("product_agents_account_desk_idx").on(t.id, t.accountId),
    uniqueIndex("product_agents_scope_idx").on(t.id, t.projectId, t.accountId),
    uniqueIndex("product_agents_service_idx").on(t.serviceUserId),
  ],
);
export const productAgentRuns = pgTable(
  "product_agent_runs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    agentId: uuid("agent_id").notNull(),
    versionId: uuid("version_id"),
    purpose: text("purpose", { enum: ["brief", "improvement", "improvement_trial"] }).notNull().default("brief"),
    draft: text("draft_editor_user_id").references(() => user.id),
    inputs: jsonb("inputs").$type<DeskInput[]>().notNull().default([]),
    brief: jsonb("brief").$type<DeskBrief>(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    status: text("status", { enum: ["queued", "running", "succeeded", "failed", "missed", "stopped", "uncertain"] })
      .notNull()
      .default("queued"),
    reservedUsd: doublePrecision("reserved_usd").notNull().default(0),
    costUsd: doublePrecision("cost_usd").notNull().default(0),
    summary: text("summary").notNull().default(""),
    settings: jsonb("settings").$type<ProductAgentSettings>().notNull(),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({ columns: [t.agentId, t.accountId], foreignColumns: [productAgents.id, productAgents.accountId] }).onDelete("cascade"),
    foreignKey({ columns: [t.versionId, t.agentId, t.accountId], foreignColumns: [deskVersions.id, deskVersions.deskId, deskVersions.accountId] }),
    uniqueIndex("product_runs_window_idx").on(t.agentId, t.scheduledFor),
    index("product_runs_project_idx").on(t.projectId, t.createdAt),
    foreignKey({
      columns: [t.agentId, t.projectId, t.accountId],
      foreignColumns: [productAgents.id, productAgents.projectId, productAgents.accountId],
    }).onDelete("cascade"),
  ],
);
export const productAgentMemory = pgTable(
  "product_agent_memory",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    agentId: uuid("agent_id").notNull(),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    foreignKey({ columns: [t.agentId, t.accountId], foreignColumns: [productAgents.id, productAgents.accountId] }).onDelete("cascade"),
    uniqueIndex("product_memory_key_idx").on(t.agentId, t.key),
    foreignKey({
      columns: [t.agentId, t.projectId, t.accountId],
      foreignColumns: [productAgents.id, productAgents.projectId, productAgents.accountId],
    }).onDelete("cascade"),
  ],
);
export const productSuggestions = pgTable(
  "product_suggestions",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    title: text("title").notNull(),
    problem: text("problem").notNull(),
    evidence: jsonb("evidence").$type<ProductFinding["evidence"]>().notNull(),
    severity: text("severity", { enum: ["p0", "p1", "p2", "p3"] }).notNull(),
    confidence: doublePrecision("confidence").notNull(),
    proposedChange: text("proposed_change").notNull(),
    predictedMetric: text("predicted_metric").notNull(),
    checkDate: timestamp("check_date", { withTimezone: true }),
    status: text("status", { enum: ["new", "accepted", "rejected", "snoozed"] })
      .notNull()
      .default("new"),
    rejectReason: text("reject_reason"),
    revisitCondition: text("revisit_condition"),
    taskId: uuid("task_id").references(() => tasks.id),
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t): PgTableExtraConfigValue[] => [
    uniqueIndex("product_suggestions_fingerprint_idx").on(t.projectId, t.fingerprint),
    foreignKey({
      columns: [t.agentId, t.accountId],
      foreignColumns: [productAgents.id, productAgents.accountId],
    }).onDelete("cascade"),
  ],
);
export const productShots = pgTable("product_shots", {
  id: text("id").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  runId: uuid("run_id")
    .notNull()
    .references(() => productAgentRuns.id, { onDelete: "cascade" }),
  path: text("path").notNull(),
  viewport: integer("viewport").notNull(),
  mimeType: text("mime_type").notNull(),
  data: text("data").notNull(),
  createdAt: createdAt(),
});
export const productImpactChecks = pgTable(
  "product_impact_checks",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    suggestionId: uuid("suggestion_id")
      .notNull()
      .references(() => productSuggestions.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id),
    shareId: uuid("share_id").notNull(),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    verdict: text("verdict", { enum: ["fixed", "still happening", "unclear"] }),
    createdAt: createdAt(),
  },
  (t): PgTableExtraConfigValue[] => [uniqueIndex("product_impact_merge_idx").on(t.suggestionId, t.shareId)],
);
