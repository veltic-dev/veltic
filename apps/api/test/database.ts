import { cp, glob, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDb, databaseUrl, schema } from "@veltic/db";
import { runMigrations } from "@veltic/db/migrate";
import { seed } from "@veltic/db/seed";
import { backfillGit } from "@veltic/gitsvc";
import { backfillComputeTargets, backfillWorkspaceFiles } from "@veltic/agents";
import { createHash } from "node:crypto";
import pg from "pg";

/* Tests run against real Postgres. Global setup builds one migrated, seeded template
   database; each test file clones it, so files run in parallel without sharing state. */
/* Named per checkout, so parallel worktrees don't rebuild each other's template. */
export const TEMPLATE = `veltic_test_${createHash("sha256").update(process.cwd()).digest("hex").slice(0, 8)}`;
const TEMPLATE_GIT = path.join(tmpdir(), `${TEMPLATE}-git`);
const adminUrl = () => {
  const url = new URL(process.env.TEST_DATABASE_URL ?? databaseUrl());
  url.pathname = "/postgres";
  return url;
};
const urlFor = (name: string) => {
  const url = adminUrl();
  url.pathname = `/${name}`;
  return url.toString();
};
async function admin<T>(fn: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: adminUrl().toString() });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

export async function buildTemplate() {
  await rm(TEMPLATE_GIT, { recursive: true, force: true });
  await mkdir(TEMPLATE_GIT, { recursive: true });
  process.env.VELTIC_GIT_DIR = TEMPLATE_GIT;
  await admin(async (c) => {
    await c.query(`drop database if exists ${TEMPLATE} with (force)`);
    await c.query(`create database ${TEMPLATE}`);
  });
  await runMigrations(urlFor(TEMPLATE));
  const { db, pool } = createDb(urlFor(TEMPLATE));
  try {
    await db.transaction(async (tx) => {
      await seed(tx);
      // Demo schedules must not become due in unrelated tests that advance the job clock.
      // Tests enqueue their own work; retain the seeded jobs beyond their time horizon.
      await tx.update(schema.jobs).set({ runAt: new Date(Date.now() + 365 * 86_400_000) });
    });
    // Prepare the same persisted state as startup once, instead of rebuilding private Git on every clone.
    await backfillGit(db);
    await backfillWorkspaceFiles(db);
    await backfillComputeTargets(db);
  } finally {
    await pool.end();
  }
}

export async function cloneDatabase() {
  const name = `${TEMPLATE}_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  await admin((c) => c.query(`create database ${name} template ${TEMPLATE}`));
  const gitDir = await mkdtemp(path.join(tmpdir(), "veltic-test-git-"));
  await cp(TEMPLATE_GIT, gitDir, { recursive: true });
  // Copied private repositories must read their clone's published objects, never the shared template.
  for await (const alternate of glob("private/*/*.git/objects/info/alternates", { cwd: gitDir })) {
    const file = path.join(gitDir, alternate);
    await writeFile(file, (await readFile(file, "utf8")).replaceAll(TEMPLATE_GIT, gitDir));
  }
  process.env.VELTIC_GIT_DIR = gitDir;
  const { db, pool } = createDb(urlFor(name));
  return {
    db,
    drop: async () => {
      await pool.end();
      await rm(gitDir, { recursive: true, force: true });
      await admin((c) => c.query(`drop database if exists ${name} with (force)`));
    },
  };
}
