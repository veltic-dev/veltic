import { createDb, schema } from "@veltic/db";
import { migrationsFolder, runMigrations } from "@veltic/db/migrate";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { disposableDatabase, legacySpendColumns, legacyAgentWorkspaces } from "./migrations.ts";
import { installTeamsData } from "../../../packages/db/src/teams-install.ts";

it("migrates a fresh database with integrations, Git, teams and the product loop", async () => {
  await disposableDatabase("integrations", async (url) => {
    await runMigrations(url);
    const { db, pool } = createDb(url);
    try {
      for (const table of [
        schema.integrationInstalls,
        schema.integrationMcpTokens,
        schema.gitTokens,
        schema.teams,
        schema.productAgents,
        schema.productImpactChecks,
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

it("upgrades the latest main without changing roles, team grants, legacy connections or spend", async () => {
  const previous = await mkdtemp(path.join(tmpdir(), "veltic-integrations-main-migrations-"));
  try {
    const folders = (await readdir(migrationsFolder)).sort();
    const integrationMigration = folders.find((folder) => folder.endsWith("_integrations"));
    expect(integrationMigration).toBeTruthy();
    for (const folder of folders.filter((name) => name < integrationMigration!))
      await cp(path.join(migrationsFolder, folder), path.join(previous, folder), { recursive: true });
    await disposableDatabase("integrations", async (url) => {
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
        const [repo] = await db
          .insert(schema.repositories)
          .values({
            accountId,
            projectId,
            slug: "migration",
            name: "Migration",
            sha: "legacy123",
            files: { "README.md": "Published before the upgrade\n" },
          })
          .returning();
        await db.insert(schema.integrationConnections).values({
          accountId,
          projectId,
          ownerUserId: "migration_owner",
          status: "connected",
        });
        const before = {
          members: await db.select().from(schema.projectMembers),
          grants: await db.select().from(schema.teamProjects),
          spend: await db.select(legacySpendColumns).from(schema.memberSpend),
          repos: await db.select().from(schema.repositories),
          connections: await db.select().from(schema.integrationConnections),
        };
        expect(before.spend).toHaveLength(1);
        await runMigrations(url);
        await runMigrations(url);
        expect(await db.select().from(schema.projectMembers)).toEqual(before.members);
        expect(await db.select().from(schema.teamProjects)).toEqual(before.grants);
        expect(await db.select(legacySpendColumns).from(schema.memberSpend)).toEqual(before.spend);
        expect(await db.select().from(schema.repositories)).toEqual(before.repos);
        expect(await db.select().from(schema.integrationConnections)).toEqual(before.connections);
        await db.insert(schema.integrationInstalls).values({
          accountId,
          projectId,
          installedByUserId: "migration_owner",
          provider: "linear",
          externalWorkspaceId: "migration-sample",
        });
        expect(await db.select().from(schema.integrationInstalls)).toHaveLength(1);
        await db.insert(schema.gitTokens).values({
          accountId,
          ownerUserId: "migration_owner",
          workspaceId: workspace!.id,
          repositoryId: repo!.id,
          tokenHash: "migration-test-hash",
          expiresAt: new Date(Date.now() + 60_000),
        });
        expect(await db.select().from(schema.gitTokens)).toHaveLength(1);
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
