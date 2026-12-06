import { index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { agentWorkspaces } from "./agents.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

/* Agent roles: personal (owner set, no project) or shared with a project (project set; the
   owner is whoever created it). Agents keep a snapshot of the role they started from. */
export const roles = pgTable(
  "roles",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    body: jsonb("body").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("roles_owner_idx").on(t.accountId, t.ownerUserId), index("roles_project_idx").on(t.projectId)],
);

/* Schedules and triggers that run one of the owner's agents. The body holds the schedule,
   limits and runs; runs finish through jobs (settings.automationRun). */
export const automations = pgTable(
  "automations",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
    body: jsonb("body").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("automations_owner_idx").on(t.accountId, t.ownerUserId),
    uniqueIndex("automations_workspace_idx").on(t.workspaceId),
  ],
);

/* Execution targets: a customer cloud or a connected machine. Every row is someone's own
   (owner set) and never a teammate's default; Veltic Cloud is built in, not a row. */
export const targets = pgTable(
  "targets",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    body: jsonb("body").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("targets_owner_idx").on(t.accountId, t.ownerUserId)],
);

/* Versioned instruction layers. key is "org", "project:<projectId>", "personal:<userId>" or
   "personal:<userId>:<projectId>"; personal layers carry their owner. rules is the current
   version, history every version with its author. */
export const instructionLayers = pgTable(
  "instruction_layers",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    rules: jsonb("rules").notNull().default([]),
    history: jsonb("history").notNull().default([]),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("instruction_layers_key_idx").on(t.accountId, t.key)],
);

/* Suggested instructions learned from the owner's own messages and reviews. Nothing changes
   until the owner accepts one; "never" keeps the text so it isn't suggested again. */
export const instructionSuggestions = pgTable(
  "instruction_suggestions",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    layer: text("layer").notNull(),
    status: text("status", { enum: ["open", "accepted", "dismissed", "never"] })
      .notNull()
      .default("open"),
    text: text("text").notNull(),
    why: text("why").notNull().default(""),
    evidence: jsonb("evidence").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("instruction_suggestions_owner_idx").on(t.accountId, t.ownerUserId)],
);
