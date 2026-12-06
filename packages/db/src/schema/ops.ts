import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth.ts";
import { createdAt, id } from "./common.ts";
import { accounts } from "./tenancy.ts";

/* Operation ledger: one row per idempotent mutation. */
export const operations = pgTable(
  "operations",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id),
    name: text("name").notNull(),
    scope: text("scope", { enum: ["account", "project", "owner"] })
      .notNull()
      .default("owner"),
    projectId: uuid("project_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    requestHash: text("request_hash").notNull(),
    status: text("status", { enum: ["pending", "done"] }).notNull(),
    result: jsonb("result"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("operations_idempotency_idx").on(t.accountId, t.userId, t.name, t.idempotencyKey)],
);

/* Scheduled work: the mock engine's progress steps now, provider reconcilers later. */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    runAt: timestamp("run_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload").notNull().default({}),
    status: text("status", { enum: ["pending", "done", "failed"] })
      .notNull()
      .default("pending"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    createdAt: createdAt(),
  },
  (t) => [index("jobs_due_idx").on(t.status, t.runAt)],
);
