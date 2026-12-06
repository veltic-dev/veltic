import { createDb, schema } from "@veltic/db";
import { migrationsFolder, runMigrations } from "@veltic/db/migrate";
import { productAgentSettings } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { installRealtime } from "../../../packages/db/src/realtime-install.ts";
import { installTeamsData } from "../../../packages/db/src/teams-install.ts";
import { disposableDatabase, legacySpendColumns, legacyAgentWorkspaces, legacySession } from "./migrations.ts";

it("migrates a fresh database with passwordless tables and all installers", async () => {
  await disposableDatabase("gaps", async (url) => {
    await runMigrations(url);
    await runMigrations(url);
    const { db, pool } = createDb(url);
    try {
      expect(await db.select().from(schema.signinChallenges)).toEqual([]);
      expect(await db.select().from(schema.signinRateLimits)).toEqual([]);
      expect(await db.select().from(schema.memberSpend)).toEqual([]);
      const triggers = await db.execute(sql`
        select tgname from pg_trigger where not tgisinternal
          and tgname in ('record_member_spend', 'record_product_agent_spend', 'realtime_change', 'realtime_access')
      `);
      expect(triggers.rows.map((row) => row.tgname)).toEqual(
        expect.arrayContaining([
          "record_member_spend",
          "record_product_agent_spend",
          "realtime_change",
          "realtime_access",
        ]),
      );
      const indexes = await db.execute(sql`
        select indexname from pg_indexes where indexname = 'realtime_events_created_at_idx'
      `);
      expect(indexes.rows).toHaveLength(1);
    } finally {
      await pool.end();
    }
  });
});

it("upgrades the passwordless main schema, preserving auth, teams and spend while backfilling product costs once", async () => {
  const previous = await mkdtemp(path.join(tmpdir(), "veltic-gaps-main-migrations-"));
  try {
    const folders = (await readdir(migrationsFolder)).sort();
    const gaps = folders.find((folder) => folder.endsWith("_gaps"));
    expect(gaps).toBeTruthy();
    const main = folders.filter((folder) => folder < gaps!);
    expect(main.at(-1)).toMatch(/_passwordless_signin$/);
    for (const folder of main)
      await cp(path.join(migrationsFolder, folder), path.join(previous, folder), { recursive: true });
    await disposableDatabase("gaps", async (url) => {
      const { db, pool } = createDb(url);
      try {
        await migrate(db, { migrationsFolder: previous });
        await installTeamsData(db);
        await installRealtime(db);
        await db.insert(schema.user).values([
          { id: "upgrade_owner", name: "Owner", email: "owner@upgrade.test", emailVerified: true },
          { id: "upgrade_service", name: "Service", email: "service@upgrade.test" },
        ]);
        const [account] = await db
          .insert(schema.accounts)
          .values({ name: "Upgrade", slug: "upgrade", ownerUserId: "upgrade_owner" })
          .returning();
        const accountId = account!.id;
        await db.insert(schema.accountMembers).values({ accountId, userId: "upgrade_owner", role: "owner" });
        const [project] = await db
          .insert(schema.projects)
          .values({ accountId, name: "Upgrade", slug: "upgrade", key: "UPG" })
          .returning();
        const projectId = project!.id;
        await db.insert(schema.projectMembers).values({ accountId, projectId, userId: "upgrade_owner", role: "admin" });
        const [team] = await db.insert(schema.teams).values({ accountId, name: "Upgrade team" }).returning();
        await db.insert(schema.teamMembers).values({ accountId, teamId: team!.id, userId: "upgrade_owner" });
        await db.insert(schema.teamProjects).values({ accountId, teamId: team!.id, projectId, role: "viewer" });
        const [workspace] = await db
          .insert(legacyAgentWorkspaces)
          .values({
            accountId,
            projectId,
            ownerUserId: "upgrade_owner",
            slug: "upgrade",
            name: "Upgrade",
            body: { usage: { model: 2, compute: 1 } },
          })
          .returning();
        const expiresAt = new Date(Date.now() + 60_000);
        await db.insert(legacySession).values({
          id: "upgrade_session",
          userId: "upgrade_owner",
          token: "upgrade_session_token",
          activeAccountId: accountId,
          expiresAt,
        });
        await db.execute(sql`
          insert into signin_challenges
            (account_id, owner_user_id, email_hash, request_hash, token_hash, code_hash, expires_at)
          values (${accountId}, 'upgrade_owner', 'email', 'request', 'token', 'code', ${expiresAt.toISOString()})
        `);
        await db.insert(schema.signinRateLimits).values({ key: "upgrade_limit", count: 2, expiresAt });
        const settings = productAgentSettings.parse({});
        // This fixture deliberately targets the pre-Desks schema; current ORM inserts
        // name newly added columns even when their values use database defaults.
        const agent = (
          await db.execute<{ id: string }>(sql`insert into product_agents
          (account_id, project_id, service_user_id, kind, name, settings)
          values (${accountId}, ${projectId}, 'upgrade_service', 'competitors', 'Upgrade agent', ${JSON.stringify(settings)}::jsonb)
          returning id`)
        ).rows[0]!;
        const dated = new Date("2026-09-01T00:00:00Z");
        const run = (
          await db.execute<{ id: string }>(sql`insert into product_agent_runs
          (account_id, project_id, agent_id, scheduled_for, created_at, cost_usd, settings)
          values (${accountId}, ${projectId}, ${agent.id}, ${dated}, ${dated}, 0.4, ${JSON.stringify(settings)}::jsonb)
          returning id`)
        ).rows[0]!;
        const snapshot = async () => ({
          sessions: await db.select().from(legacySession),
          challenges: await db
            .select({
              id: schema.signinChallenges.id,
              accountId: schema.signinChallenges.accountId,
              ownerUserId: schema.signinChallenges.ownerUserId,
              emailHash: schema.signinChallenges.emailHash,
              requestHash: schema.signinChallenges.requestHash,
              tokenHash: schema.signinChallenges.tokenHash,
              codeHash: schema.signinChallenges.codeHash,
              expiresAt: schema.signinChallenges.expiresAt,
              consumedAt: schema.signinChallenges.consumedAt,
              failedAttempts: schema.signinChallenges.failedAttempts,
              revision: schema.signinChallenges.revision,
              createdAt: schema.signinChallenges.createdAt,
            })
            .from(schema.signinChallenges),
          limits: await db.select().from(schema.signinRateLimits),
          members: await db.select().from(schema.projectMembers),
          teams: await db.select().from(schema.teams),
          grants: await db.select().from(schema.teamProjects),
          runs: (
            await db.execute(sql`select id, account_id, project_id, agent_id, scheduled_for,
            status, reserved_usd, cost_usd, summary, settings, lease_expires_at, created_at, completed_at
            from product_agent_runs`)
          ).rows,
          spend: await db
            .select(legacySpendColumns)
            .from(schema.memberSpend)
            .where(eq(schema.memberSpend.workspaceId, workspace!.id)),
        });
        const before = await snapshot();
        expect(before.spend).toHaveLength(1);
        await runMigrations(url);
        await runMigrations(url);
        expect(await snapshot()).toEqual(before);
        expect(await db.select().from(schema.memberSpend).where(eq(schema.memberSpend.productRunId, run!.id))).toEqual([
          expect.objectContaining({
            amount: 0.4,
            source: "baseline",
            createdAt: dated,
            ownerUserId: "upgrade_service",
          }),
        ]);
        await db.update(schema.productAgentRuns).set({ costUsd: 0.6 }).where(eq(schema.productAgentRuns.id, run!.id));
        await db
          .update(schema.agentWorkspaces)
          .set({ body: { usage: { model: 3, compute: 1 } } })
          .where(eq(schema.agentWorkspaces.id, workspace!.id));
        expect(await db.select().from(schema.memberSpend).where(eq(schema.memberSpend.productRunId, run!.id))).toEqual(
          expect.arrayContaining([expect.objectContaining({ amount: 0.6 - 0.4, source: "metered" })]),
        );
        const workspaceSpend = await db
          .select()
          .from(schema.memberSpend)
          .where(eq(schema.memberSpend.workspaceId, workspace!.id));
        expect(workspaceSpend.reduce((sum, row) => sum + row.amount, 0)).toBe(4);
        await db.execute(sql`select realtime_flush()`);
        const events = await db.select().from(schema.realtimeEvents);
        expect(events.map((event) => event.topic)).toEqual(
          expect.arrayContaining(["agent_workspaces", "product_agent_runs"]),
        );
      } finally {
        await pool.end();
      }
    });
  } finally {
    await rm(previous, { recursive: true, force: true });
  }
});
