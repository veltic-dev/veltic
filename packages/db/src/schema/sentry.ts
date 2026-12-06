import { boolean, foreignKey, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, updatedAt } from "./common.ts";
import { accounts, projects } from "./tenancy.ts";

export const sentryConnections = pgTable(
  "sentry_connections",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    encryptedSecret: jsonb("encrypted_secret").$type<{
      ciphertext: string;
      iv: string;
      tag: string;
      keyVersion: number;
    }>(),
    connected: boolean("connected").notNull().default(true),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("sentry_connections_project_idx").on(t.accountId, t.projectId),
    uniqueIndex("sentry_connections_scope_idx").on(t.accountId, t.projectId, t.id),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
    uniqueIndex("sentry_connections_token_idx").on(t.tokenHash),
  ],
);

export const sentryDeliveries = pgTable(
  "sentry_deliveries",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => sentryConnections.id, { onDelete: "cascade" }),
    deliveryId: text("delivery_id").notNull(),
    dedupeKey: text("dedupe_key"),
    kind: text("kind").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("sentry_deliveries_connection_delivery_idx").on(t.connectionId, t.deliveryId),
    index("sentry_deliveries_project_idx").on(t.accountId, t.projectId),
    uniqueIndex("sentry_deliveries_connection_dedupe_idx").on(t.connectionId, t.dedupeKey),
    foreignKey({ columns: [t.accountId, t.projectId], foreignColumns: [projects.accountId, projects.id] }).onDelete(
      "cascade",
    ),
    foreignKey({
      columns: [t.accountId, t.projectId, t.connectionId],
      foreignColumns: [sentryConnections.accountId, sentryConnections.projectId, sentryConnections.id],
    }).onDelete("cascade"),
  ],
);
