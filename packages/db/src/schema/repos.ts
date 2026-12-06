import { integer, json, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { agentWorkspaces } from "./agents.ts";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

/* Hosted repositories. `files` and `sha` cache published Git for existing agent flows;
   `settings` retains sync metadata, legacy revision aliases and reconciliation history. */
export const repositories = pgTable(
  "repositories",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    stack: text("stack").notNull().default(""),
    branch: text("branch").notNull().default("main"),
    sha: text("sha").notNull().default(""),
    github: text("github"),
    sync: text("sync").notNull().default("none"),
    ahead: integer("ahead").notNull().default(0),
    files: json("files").notNull().default({}),
    settings: jsonb("settings").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("repositories_account_slug_idx").on(t.accountId, t.slug)],
);

/* A developer's private app setup for one repository: setup example, startup commands,
   sample secret, demo database and build checks. Owner-only; teammates have their own. */
export const appSetups = pgTable(
  "app_setups",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    stage: text("stage").notNull().default("detected"),
    body: jsonb("body").notNull().default({}),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("app_setups_owner_repo_idx").on(t.ownerUserId, t.repositoryId)],
);

/* A developer's sample issue-tracker and docs connection in a project, scoped to one of its
   repositories. No token is ever stored. */
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    repositoryId: uuid("repository_id").references(() => repositories.id, { onDelete: "set null" }),
    status: text("status").notNull().default("disconnected"),
    scope: text("scope").notNull().default("issues"),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("integration_connections_owner_project_idx").on(t.ownerUserId, t.projectId)],
);

/* What happens to one of your workspaces when it's idle, and the last simulated outcome. */
export const idlePolicies = pgTable("idle_policies", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  policy: text("policy").notNull().default("keep"),
  result: text("result").notNull().default(""),
  revision: integer("revision").notNull().default(0),
  updatedAt: updatedAt(),
});
