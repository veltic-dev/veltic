import { integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, boolean } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts } from "./tenancy.ts";
import { user, session } from "./auth.ts";

/* Instance infrastructure, deliberately outside tenant ownership. All app configuration
   is encrypted together with instance-bound authenticated encryption. */
export const githubAppConfig = pgTable("github_app_config", {
  id: text("id").primaryKey(),
  ciphertext: text("ciphertext").notNull(),
  iv: text("iv").notNull(),
  tag: text("tag").notNull(),
  keyVersion: integer("key_version").notNull(),
  updatedAt: updatedAt(),
});

export const githubAppStates = pgTable("github_app_states", {
  id: id(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  sessionId: text("session_id")
    .notNull()
    .references(() => session.id, { onDelete: "cascade" }),
  stateHash: text("state_hash").notNull().unique(),
  purpose: text("purpose", { enum: ["manifest", "installation"] }).notNull(),
  installationId: text("installation_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: createdAt(),
});

export const githubInstallations = pgTable("github_installations", {
  id: id(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  installationId: text("installation_id").notNull().unique(),
  githubAccount: text("github_account").notNull(),
  accountType: text("account_type").notNull(),
  repositorySelection: text("repository_selection", { enum: ["all", "selected"] }).notNull(),
  status: text("status", { enum: ["connected", "suspended", "deleted", "disconnected"] })
    .notNull()
    .default("connected"),
  installedByUserId: text("installed_by_user_id")
    .notNull()
    .references(() => user.id),
  revision: integer("revision").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const githubInstallationRepositories = pgTable(
  "github_installation_repositories",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    installationId: uuid("installation_id")
      .notNull()
      .references(() => githubInstallations.id, { onDelete: "cascade" }),
    githubRepositoryId: text("github_repository_id").notNull(),
    fullName: text("full_name").notNull(),
    name: text("name").notNull(),
    owner: text("owner").notNull(),
    private: boolean("private").notNull(),
    defaultBranch: text("default_branch").notNull(),
    available: boolean("available").notNull().default(true),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("github_installation_repository_idx").on(t.installationId, t.githubRepositoryId)],
);

export const githubWebhookDeliveries = pgTable("github_webhook_deliveries", {
  id: id(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  installationId: uuid("installation_id")
    .notNull()
    .references(() => githubInstallations.id, { onDelete: "cascade" }),
  deliveryId: text("delivery_id").notNull().unique(),
  dedupeKey: text("dedupe_key").unique(),
  event: text("event").notNull(),
  payload: jsonb("payload").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  createdAt: createdAt(),
});
