import { sql } from "drizzle-orm";
import {
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { SecretFileDelivery } from "@veltic/shared";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

export const secrets = pgTable(
  "secrets",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id"),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "cascade" }),
    scope: text("scope", { enum: ["organization", "project", "personal"] }).notNull(),
    name: text("name").notNull(),
    delivery: jsonb("delivery").$type<SecretFileDelivery>(),
    mode: text("mode", { enum: ["brokered", "app"] }).notNull(),
    hosts: text("hosts").array().notNull().default([]),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    tag: text("tag").notNull(),
    keyVersion: integer("key_version").notNull(),
    hint: text("hint"),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id),
    updatedBy: text("updated_by")
      .notNull()
      .references(() => user.id),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    useCount: integer("use_count").notNull().default(0),
  },
  (t) => [
    unique("secrets_scope_name_idx").on(t.accountId, t.scope, t.projectId, t.ownerUserId, t.name).nullsNotDistinct(),
    uniqueIndex("secrets_account_id_idx").on(t.accountId, t.id),
    index("secrets_account_project_idx").on(t.accountId, t.projectId),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
    check(
      "secrets_scope_check",
      sql`(${t.scope} = 'organization' and ${t.projectId} is null and ${t.ownerUserId} is null) or (${t.scope} = 'project' and ${t.projectId} is not null and ${t.ownerUserId} is null) or (${t.scope} = 'personal' and ${t.ownerUserId} is not null)`,
    ),
    check("secrets_name_check", sql`${t.name} ~ '^[A-Z_][A-Z0-9_]{0,127}$'`),
  ],
);
export const secretUses = pgTable(
  "secret_uses",
  {
    secretId: uuid("secret_id").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    host: text("host").notNull(),
    injected: integer("injected").notNull().default(0),
    blocked: integer("blocked").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.secretId, t.day, t.host] }),
    foreignKey({ columns: [t.accountId, t.secretId], foreignColumns: [secrets.accountId, secrets.id] }).onDelete(
      "cascade",
    ),
  ],
);
