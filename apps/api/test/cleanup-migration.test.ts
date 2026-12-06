import { backfillComputeTargets } from "@veltic/agents";
import { can, createDb, schema } from "@veltic/db";
import { runMigrations } from "@veltic/db/migrate";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { disposableDatabase } from "./migrations.ts";

/* Cleanup has no DDL changes: main's latest migrations are the upgrade baseline. */
it("backfills latest-main compute targets without changing team roles, spend or sandbox data", async () => {
  await disposableDatabase("cleanup", async (url) => {
    await runMigrations(url);
    const { db, pool } = createDb(url);
    try {
      const userId = "cleanup_migration_owner";
      await db.insert(schema.user).values({ id: userId, name: "Owner", email: "owner@cleanup.test" });
      const [account] = await db
        .insert(schema.accounts)
        .values({ name: "Cleanup", slug: "cleanup", ownerUserId: userId })
        .returning();
      const accountId = account!.id;
      await db.insert(schema.accountMembers).values({ accountId, userId, role: "member" });
      const [project] = await db
        .insert(schema.projects)
        .values({ accountId, slug: "cleanup", key: "CLN", name: "Cleanup" })
        .returning();
      const projectId = project!.id;
      const [team] = await db.insert(schema.teams).values({ accountId, name: "Cleanup team" }).returning();
      await db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId });
      await db.insert(schema.teamProjects).values({ accountId, projectId, teamId: team!.id, role: "viewer" });
      const [target] = await db
        .insert(schema.targets)
        .values({ accountId, ownerUserId: userId, kind: "cloud", name: "Cloud" })
        .returning();
      const hostId = randomUUID();
      const refs = [
        { body: { infrastructureTarget: target!.id, target: "managed" }, want: { kind: "cloud", id: target!.id } },
        { body: { target: "machine", hostId }, want: { kind: "host", id: hostId } },
      ];
      const workspaces = [];
      for (const [i, ref] of refs.entries()) {
        const [workspace] = await db
          .insert(schema.agentWorkspaces)
          .values({
            accountId,
            projectId,
            ownerUserId: userId,
            slug: `cleanup-${i}`,
            name: "Cleanup",
            body: { ...ref.body, usage: { model: 2, compute: 1 } },
          })
          .returning();
        workspaces.push(workspace!);
        await db
          .insert(schema.sandboxBackups)
          .values({ accountId, ownerUserId: userId, workspaceId: workspace!.id, status: "succeeded" });
      }
      const snapshot = async () => ({
        roles: await db.select().from(schema.teamProjects),
        spend: await db.select().from(schema.memberSpend),
        backups: await db.select().from(schema.sandboxBackups),
      });
      const before = await snapshot();
      await runMigrations(url);
      expect(await backfillComputeTargets(db)).toEqual({ updated: 2 });
      await runMigrations(url);
      expect(await backfillComputeTargets(db)).toEqual({ updated: 0 });
      expect(await snapshot()).toEqual(before);
      for (const [i, workspace] of workspaces.entries()) {
        const [row] = await db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id));
        expect(row!.revision).toBe(workspace.revision);
        expect(row!.body).toEqual({ computeTarget: refs[i]!.want, usage: { model: 2, compute: 1 } });
      }
      const actor = { accountId, userId };
      expect(await can(db, actor, "project.read", { projectId })).toBe(true);
      expect(await can(db, actor, "agent.start", { projectId })).toBe(false);
      await db.execute(sql`select realtime_flush()`);
      const events = await db.select().from(schema.realtimeEvents);
      expect(events).toEqual(
        expect.arrayContaining([expect.objectContaining({ topic: "agent_workspaces", ownerUserId: userId })]),
      );
    } finally {
      await pool.end();
    }
  });
});
