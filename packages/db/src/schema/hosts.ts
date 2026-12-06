import type { HostCapabilities, HostReadings } from "@veltic/shared";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts } from "./tenancy.ts";

export const hosts = pgTable(
  "hosts",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    os: text("os", { enum: ["macos", "linux", "windows"] }).notNull(),
    arch: text("arch", { enum: ["arm64", "x64"] }).notNull(),
    osVersion: text("os_version").notNull(),
    version: text("version").notNull(),
    tokenHash: text("token_hash"),
    capabilities: jsonb("capabilities").$type<HostCapabilities>(),
    readings: jsonb("readings").$type<HostReadings>(),
    paused: boolean("paused").notNull().default(false),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: createdAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
  },
  (t) => [uniqueIndex("hosts_token_idx").on(t.tokenHash), index("hosts_owner_idx").on(t.accountId, t.ownerUserId)],
);

export const hostPairings = pgTable(
  "host_pairings",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    hostId: uuid("host_id").references(() => hosts.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("host_pairings_code_idx").on(t.codeHash)],
);

/* A deleted workspace can outlive the API process while its device is away. */
export const hostDeletes = pgTable(
  "host_deletes",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id),
    hostId: uuid("host_id")
      .notNull()
      .references(() => hosts.id),
    workspaceId: uuid("workspace_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("host_deletes_workspace_idx").on(t.hostId, t.workspaceId)],
);
