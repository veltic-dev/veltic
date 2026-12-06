import {
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { TeamSettings } from "@veltic/shared";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts, accountMembers, projects } from "./tenancy.ts";
import { agentWorkspaces } from "./agents.ts";
// Budgets
import { productAgentRuns } from "./product.ts";

export const teams = pgTable(
  "teams",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    settings: jsonb("settings").$type<TeamSettings>().notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("teams_account_id_idx").on(t.accountId, t.id)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    accountId: uuid("account_id").notNull(),
    teamId: uuid("team_id").notNull(),
    userId: text("user_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    foreignKey({ columns: [t.accountId, t.teamId], foreignColumns: [teams.accountId, teams.id] }).onDelete("cascade"),
    foreignKey({
      columns: [t.accountId, t.userId],
      foreignColumns: [accountMembers.accountId, accountMembers.userId],
    }).onDelete("cascade"),
  ],
);

export const teamProjects = pgTable(
  "team_projects",
  {
    accountId: uuid("account_id").notNull(),
    teamId: uuid("team_id").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    role: text("role", { enum: ["admin", "member", "viewer", "guest"] })
      .notNull()
      .default("member"),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.projectId] }),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
    foreignKey({ columns: [t.accountId, t.teamId], foreignColumns: [teams.accountId, teams.id] }).onDelete("cascade"),
  ],
);

/* Dated usage deltas preserve monthly totals when cumulative workspace counters change. */
export const memberSpend = pgTable(
  "member_spend",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id").references(() => agentWorkspaces.id, { onDelete: "set null" }),
    productRunId: uuid("product_run_id").references(() => productAgentRuns.id, { onDelete: "set null" }),
    budgetUserId: text("budget_user_id").references(() => user.id, { onDelete: "set null" }),
    amount: doublePrecision("amount").notNull(),
    source: text("source", { enum: ["baseline", "metered"] })
      .notNull()
      .default("metered"),
    createdAt: createdAt(),
  },
  (t) => [index("member_spend_month_idx").on(t.accountId, t.createdAt)],
);
