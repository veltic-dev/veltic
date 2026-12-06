import { databaseUrl, schema } from "@veltic/db";
import { pgTable, uuid, text, jsonb, integer, timestamp } from "drizzle-orm/pg-core";
import { getTableColumns, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import pg from "pg";

// Budgets: upgrade fixtures select only columns present in their historical schema.
const { productRunId: _productRunId, budgetUserId: _budgetUserId, ...legacySpendColumns } = getTableColumns(schema.memberSpend);
export { legacySpendColumns };

// Historical upgrade fixtures cannot insert columns introduced by later migrations.
export const legacyAgentWorkspaces = pgTable("agent_workspaces", {
  id: uuid("id")
    .primaryKey()
    .default(sql`uuidv7()`),
  accountId: uuid("account_id").notNull(),
  projectId: uuid("project_id").notNull(),
  ownerUserId: text("owner_user_id").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  body: jsonb("body").notNull().default({}),
  revision: integer("revision").notNull().default(0),
});

// Native sign-in adds metadata later; upgrade fixtures keep the original auth columns.
export const legacySession = pgTable("session", {
  id: text("id").primaryKey(),
  token: text("token").notNull(),
  userId: text("user_id").notNull(),
  activeAccountId: uuid("active_account_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

async function waitForDisconnects(admin: pg.Client, name: string) {
  // pg-pool's end promise can settle before its idle sockets finish closing.
  for (let attempt = 0; ; attempt++) {
    const { rows } = await admin.query("select pid from pg_stat_activity where datname = $1", [name]);
    if (!rows.length) return;
    if (attempt >= 100) throw new Error(`Connections to migration test database ${name} did not close.`);
    await setTimeout(10);
  }
}

export async function disposableDatabase(area: string, run: (url: string) => Promise<void>) {
  if (!/^[a-z]{1,12}$/.test(area)) throw new Error("A migration test area is required.");
  const name = `veltic_test_${area}_mig_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(process.env.TEST_DATABASE_URL ?? databaseUrl());
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
    url.pathname = `/${name}`;
    await run(url.toString());
  } finally {
    try {
      await waitForDisconnects(admin, name);
      await admin.query(`drop database if exists ${name}`);
    } finally {
      await admin.end();
    }
  }
}
