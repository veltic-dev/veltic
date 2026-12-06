import { rm } from "node:fs/promises";
import { createDb, schema } from "@veltic/db";
import { runMigrations } from "@veltic/db/migrate";
import { seed } from "@veltic/db/seed";
import pg from "pg";
import { DATABASE, DATABASE_URL } from "./env.ts";

/* A fresh, migrated, seeded database for every run. Playwright starts web servers before
   globalSetup, so the API server command runs this first. */

if (!process.env.VELTIC_GIT_DIR?.startsWith("/tmp/")) throw new Error("Browser tests require temporary Git storage");
await rm(process.env.VELTIC_GIT_DIR, { recursive: true, force: true });
const admin = new pg.Client({ connectionString: DATABASE_URL.replace(`/${DATABASE}`, "/postgres") });
await admin.connect();
await admin.query(`drop database if exists ${DATABASE} with (force)`);
await admin.query(`create database ${DATABASE}`);
await admin.end();
await runMigrations(DATABASE_URL);
const { db, pool } = createDb(DATABASE_URL);
await db.transaction(async (tx) => {
  await seed(tx);
  // Demo schedules must not fire while unrelated browser scenarios are running.
  await tx.update(schema.jobs).set({ runAt: new Date(Date.now() + 365 * 86_400_000) });
  // Automatic walkthroughs must not change fixture counts when the suite crosses a scheduled time.
  await tx.update(schema.productAgents).set({ nextRunAt: new Date(Date.now() + 7 * 24 * 60 * 60_000) });
});
await pool.end();
