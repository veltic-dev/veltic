import { bigserial, bigint, index, foreignKey, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { createdAt } from "./common.ts";
import { accounts } from "./tenancy.ts";

/* Realtime: counters serialize writers per scope, so commit order cannot skip a cursor. */
export const realtimeScopes = pgTable("realtime_scopes", {
  key: text("key").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  ownerUserId: text("owner_user_id"),
  cursor: bigint("cursor", { mode: "bigint" }).notNull().default(0n),
});
export const realtimeEvents = pgTable(
  "realtime_events",
  {
    scopeKey: text("scope_key").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id"),
    cursor: bigint("cursor", { mode: "bigint" }).notNull(),
    topic: text("topic").notNull(),
    sourceSeq: bigint("source_seq", { mode: "bigint" }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.scopeKey, t.cursor] }),
    foreignKey({ columns: [t.scopeKey], foreignColumns: [realtimeScopes.key] }).onDelete("cascade"),
    index("realtime_events_created_at_idx").on(t.createdAt),
  ],
);

/* Domain transactions append here; the projector only locks event tables, never tasks or
   workspaces. This avoids scope-counter locks reversing the domain's own row-lock order. */
export const realtimePending = pgTable(
  "realtime_pending",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    scopeKey: text("scope_key").notNull(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    ownerUserId: text("owner_user_id"),
    topic: text("topic").notNull(),
    sourceSeq: bigint("source_seq", { mode: "bigint" }),
    createdAt: createdAt(),
  },
  (t) => [index("realtime_pending_order_idx").on(t.createdAt, t.id)],
);
