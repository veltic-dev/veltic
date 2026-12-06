import { createDb, schema } from "@veltic/db";
import { migrationsFolder, runMigrations } from "@veltic/db/migrate";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { installTeamsData } from "../../../packages/db/src/teams-install.ts";
import { disposableDatabase, legacySpendColumns, legacyAgentWorkspaces } from "./migrations.ts";

it("migrates a fresh database with sandbox durability and all main areas", async () => {
  await disposableDatabase("sandboxes", async (url) => {
    await runMigrations(url);
    const { db, pool } = createDb(url);
    try {
      for (const table of [
        schema.sandboxPolicies,
        schema.sandboxWorkspaceSettings,
        schema.sandboxBackups,
        schema.sandboxRestores,
        schema.teams,
        schema.productAgents,
        schema.gitTokens,
        schema.integrationInstalls,
      ])
        expect(await db.select().from(table)).toEqual([]);
      const triggers = await db.execute(sql`
        select tgname from pg_trigger where tgname = 'record_member_spend' and not tgisinternal
      `);
      expect(triggers.rows).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });
});

it("upgrades main to sandbox durability while preserving team grants and spend accounting", async () => {
  const previous = await mkdtemp(path.join(tmpdir(), "veltic-sandboxes-main-migrations-"));
  try {
    const folders = (await readdir(migrationsFolder)).sort();
    const sandboxMigration = folders.find((folder) => folder.endsWith("_sandboxes"));
    expect(sandboxMigration).toBeTruthy();
    for (const folder of folders.filter((name) => name < sandboxMigration!))
      await cp(path.join(migrationsFolder, folder), path.join(previous, folder), { recursive: true });
    await disposableDatabase("sandboxes", async (url) => {
      const { db, pool } = createDb(url);
      try {
        await migrate(db, { migrationsFolder: previous });
        await installTeamsData(db);
        await db.insert(schema.user).values({ id: "migration_owner", name: "Owner", email: "owner@migration.test" });
        const [account] = await db
          .insert(schema.accounts)
          .values({
            name: "Migration",
            slug: "migration",
            ownerUserId: "migration_owner",
          })
          .returning();
        const accountId = account!.id;
        await db.insert(schema.accountMembers).values({ accountId, userId: "migration_owner", role: "owner" });
        const [project] = await db
          .insert(schema.projects)
          .values({
            accountId,
            slug: "migration",
            key: "MIG",
            name: "Migration",
          })
          .returning();
        const projectId = project!.id;
        await db
          .insert(schema.projectMembers)
          .values({ accountId, projectId, userId: "migration_owner", role: "admin" });
        const [team] = await db.insert(schema.teams).values({ accountId, name: "Migration team" }).returning();
        await db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId: "migration_owner" });
        await db.insert(schema.teamProjects).values({ accountId, projectId, teamId: team!.id, role: "viewer" });
        const [workspace] = await db
          .insert(legacyAgentWorkspaces)
          .values({
            accountId,
            projectId,
            ownerUserId: "migration_owner",
            slug: "migration",
            name: "Migration",
            body: { usage: { model: 2, compute: 1 } },
          })
          .returning();
        await db.insert(schema.integrationInstalls).values({
          accountId,
          projectId,
          installedByUserId: "migration_owner",
          provider: "linear",
          externalWorkspaceId: "migration",
        });
        const before = {
          members: await db.select().from(schema.projectMembers),
          grants: await db.select().from(schema.teamProjects),
          spend: await db.select(legacySpendColumns).from(schema.memberSpend),
          installs: await db.select().from(schema.integrationInstalls),
        };
        expect(before.spend).toHaveLength(1);
        await runMigrations(url);
        await runMigrations(url);
        expect(await db.select().from(schema.projectMembers)).toEqual(before.members);
        expect(await db.select().from(schema.teamProjects)).toEqual(before.grants);
        expect(await db.select(legacySpendColumns).from(schema.memberSpend)).toEqual(before.spend);
        expect(await db.select().from(schema.integrationInstalls)).toEqual(before.installs);
        const scope = { accountId, ownerUserId: "migration_owner", workspaceId: workspace!.id };
        await db.insert(schema.sandboxPolicies).values({ accountId });
        await db.insert(schema.sandboxWorkspaceSettings).values(scope);
        const [backup] = await db.insert(schema.sandboxBackups).values(scope).returning();
        await db.insert(schema.sandboxRestores).values({ ...scope, backupId: backup!.id });
        expect(await db.select().from(schema.sandboxRestores)).toHaveLength(1);
        await db
          .update(schema.agentWorkspaces)
          .set({ body: { usage: { model: 3, compute: 1 } } })
          .where(eq(schema.agentWorkspaces.id, workspace!.id));
        const entries = await db.select(legacySpendColumns).from(schema.memberSpend);
        expect(entries).toHaveLength(2);
        expect(entries.reduce((total, entry) => total + entry.amount, 0)).toBe(4);
      } finally {
        await pool.end();
      }
    });
  } finally {
    await rm(previous, { recursive: true, force: true });
  }
});
