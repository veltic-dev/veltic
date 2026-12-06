import { integer, jsonb, pgTable, text, timestamp, uuid, index } from "drizzle-orm/pg-core";
import type { SandboxBackupManifest, SandboxDataDeclaration, SandboxEgressPolicy } from "@veltic/shared";
import { user } from "./auth.ts";
import { agentWorkspaces } from "./agents.ts";
import { createdAt, id } from "./common.ts";
import { accounts } from "./tenancy.ts";

export const sandboxPolicies = pgTable("sandbox_policies", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  policy: jsonb("policy")
    .$type<SandboxEgressPolicy>()
    .notNull()
    .default({ allowedHosts: [], allowWorkspaceExtensions: true }),
  revision: integer("revision").notNull().default(0),
});
const scope = () => ({
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
});
export const sandboxWorkspaceSettings = pgTable("sandbox_workspace_settings", {
  ...scope(),
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => agentWorkspaces.id, { onDelete: "cascade" }),
  allowances: text("allowances").array().notNull().default([]),
  databases: jsonb("databases").$type<SandboxDataDeclaration[]>().notNull().default([]),
  revision: integer("revision").notNull().default(0),
});
export const sandboxBackups = pgTable(
  "sandbox_backups",
  {
    id: id(),
    ...scope(),
    status: text("status", { enum: ["pending", "succeeded", "failed"] })
      .notNull()
      .default("pending"),
    manifest: jsonb("manifest")
      .$type<SandboxBackupManifest>()
      .notNull()
      .default({ version: 1, reason: "manual", databases: [] }),
    error: text("error"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    restoredAt: timestamp("restored_at", { withTimezone: true }),
  },
  (t) => [index("sandbox_backups_workspace_idx").on(t.workspaceId, t.createdAt)],
);
export const sandboxRestores = pgTable(
  "sandbox_restores",
  {
    id: id(),
    ...scope(),
    backupId: uuid("backup_id").references(() => sandboxBackups.id),
    status: text("status", { enum: ["pending", "running", "succeeded", "failed"] })
      .notNull()
      .default("pending"),
    report: jsonb("report").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    createdAt: createdAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("sandbox_restores_workspace_idx").on(t.workspaceId, t.createdAt)],
);
