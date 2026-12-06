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

it("migrates a fresh database with realtime triggers for merged domains", async () => {
  await disposableDatabase("realtime", async (url) => {
    await runMigrations(url);
    const { db, pool } = createDb(url);
    try {
      expect(await db.select().from(schema.realtimeEvents)).toEqual([]);
      const triggers = await db.execute(sql`
        select c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where t.tgname = 'realtime_change' and not t.tgisinternal
      `);
      expect(triggers.rows.map((row) => row.relname)).toEqual(
        expect.arrayContaining([
          "sandbox_backups",
          "sandbox_restores",
          "sandbox_workspace_settings",
          "shared_changes",
          "agent_events",
          "product_agent_runs",
          "product_suggestions",
          "product_impact_checks",
          "integration_installs",
          "integration_inbound_events",
          "integration_outbound_calls",
          "integration_account_links",
        ]),
      );
    } finally {
      await pool.end();
    }
  });
});

it("upgrades main's latest sandbox migration without changing its data or team accounting", async () => {
  const previous = await mkdtemp(path.join(tmpdir(), "veltic-realtime-main-migrations-"));
  try {
    const folders = (await readdir(migrationsFolder)).sort();
    const realtimeMigration = folders.find((folder) => folder.endsWith("_realtime"));
    expect(realtimeMigration).toBeTruthy();
    for (const folder of folders.filter((name) => name < realtimeMigration!))
      await cp(path.join(migrationsFolder, folder), path.join(previous, folder), { recursive: true });
    await disposableDatabase("realtime", async (url) => {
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
        const scope = { accountId, ownerUserId: "migration_owner", workspaceId: workspace!.id };
        const [backup] = await db
          .insert(schema.sandboxBackups)
          .values({ ...scope, status: "succeeded" })
          .returning();
        await db.insert(schema.sandboxRestores).values({ ...scope, backupId: backup!.id, status: "succeeded" });
        await db.insert(schema.integrationInstalls).values({
          accountId,
          projectId,
          installedByUserId: "migration_owner",
          provider: "linear",
          externalWorkspaceId: "migration",
        });
        const snapshot = async () => ({
          members: await db.select().from(schema.projectMembers),
          grants: await db.select().from(schema.teamProjects),
          spend: await db.select(legacySpendColumns).from(schema.memberSpend),
          installs: await db.select().from(schema.integrationInstalls),
          backups: await db.select().from(schema.sandboxBackups),
          restores: await db.select().from(schema.sandboxRestores),
        });
        const before = await snapshot();
        expect(before.spend).toHaveLength(1);
        await runMigrations(url);
        await runMigrations(url);
        expect(await snapshot()).toEqual(before);
        await db
          .update(schema.sandboxBackups)
          .set({ restoredAt: new Date() })
          .where(eq(schema.sandboxBackups.id, backup!.id));
        await db
          .update(schema.agentWorkspaces)
          .set({ body: { usage: { model: 3, compute: 1 } } })
          .where(eq(schema.agentWorkspaces.id, workspace!.id));
        await db.execute(sql`select realtime_flush()`);
        const events = await db.select().from(schema.realtimeEvents);
        expect(events.map((event) => event.topic)).toEqual(
          expect.arrayContaining(["sandbox_backups", "agent_workspaces"]),
        );
        expect(events.every((event) => event.ownerUserId === "migration_owner")).toBe(true);
        const spend = await db.select(legacySpendColumns).from(schema.memberSpend);
        expect(spend).toHaveLength(2);
        expect(spend.reduce((total, entry) => total + entry.amount, 0)).toBe(4);
      } finally {
        await pool.end();
      }
    });
  } finally {
    await rm(previous, { recursive: true, force: true });
  }
});
