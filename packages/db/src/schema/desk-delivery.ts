import {
  boolean,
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
import type {
  DeskDeliveryPayload,
  DeskDigestSettings,
  NotificationChannelConfig,
} from "../../../shared/src/domain/desk-delivery.ts";
import { user } from "./auth.ts";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

export const notificationChannels = pgTable(
  "notification_channels",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    kind: text("kind", {
      enum: ["in_app", "email", "webhook", "web_push", "slack_dm", "telegram", "discord"],
    }).notNull(),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    details: boolean("details").notNull().default(false),
    encryptedSecret: jsonb("encrypted_secret").$type<{
      ciphertext: string;
      iv: string;
      tag: string;
      keyVersion: number;
    }>(),
    botName: text("bot_name"),
    config: jsonb("config").$type<NotificationChannelConfig>().notNull().default({}),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("notification_channels_scope_idx").on(t.id, t.accountId, t.ownerUserId),
    index("notification_channels_owner_idx").on(t.accountId, t.ownerUserId),
  ],
);

export const deskDeliveryPreferences = pgTable(
  "desk_delivery_preferences",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    settings: jsonb("settings").$type<DeskDigestSettings>().notNull(),
    revision: integer("revision").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("desk_delivery_preferences_owner_idx").on(t.accountId, t.ownerUserId)],
);

export const deskDeliveries = pgTable(
  "deliveries",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id").notNull(),
    deskId: uuid("desk_id"),
    runId: uuid("run_id"),
    dedupeKey: text("dedupe_key"),
    itemId: text("item_id").notNull(),
    projectId: uuid("project_id"),
    payload: jsonb("payload").$type<DeskDeliveryPayload>().notNull(),
    status: text("status", { enum: ["pending", "succeeded", "failed", "cancelled"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("deliveries_dedupe_channel_idx").on(t.channelId, t.dedupeKey),
    uniqueIndex("deliveries_run_item_channel_idx").on(t.runId, t.itemId, t.channelId),
    index("deliveries_owner_idx").on(t.accountId, t.ownerUserId, t.createdAt),
    foreignKey({
      columns: [t.channelId, t.accountId, t.ownerUserId],
      foreignColumns: [notificationChannels.id, notificationChannels.accountId, notificationChannels.ownerUserId],
    }).onDelete("cascade"),
  ],
);

export const deskInbox = pgTable(
  "desk_inbox",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    deliveryId: uuid("delivery_id")
      .notNull()
      .references(() => deskDeliveries.id, { onDelete: "cascade" }),
    deskId: uuid("desk_id").notNull(),
    runId: uuid("run_id").notNull(),
    projectId: uuid("project_id"),
    payload: jsonb("payload").$type<DeskDeliveryPayload>().notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("desk_inbox_delivery_idx").on(t.deliveryId),
    index("desk_inbox_owner_idx").on(t.accountId, t.ownerUserId, t.createdAt),
  ],
);

// Instance infrastructure, encrypted with an instance-bound identity like GitHub App configuration.
export const webPushConfig = pgTable("web_push_config", {
  id: text("id").primaryKey(),
  encryptedKeys: jsonb("encrypted_keys")
    .$type<{ ciphertext: string; iv: string; tag: string; keyVersion: number }>()
    .notNull(),
  updatedAt: updatedAt(),
});
