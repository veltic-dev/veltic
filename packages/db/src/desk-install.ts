import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { legacyDefinition } from "@veltic/shared";
import type { Executor } from "./client.ts";
import { deskVersions, productAgents, productAgentRuns } from "./schema/index.ts";

/* The installer is idempotent so an integrator can regenerate DDL without losing the
   incremental data migration. Old snapshots become versions before the current config. */
export async function installDeskData(executor: Executor) {
  const agents = await executor
    .select()
    .from(productAgents)
    .where(and(eq(productAgents.scope, "project"), isNull(productAgents.activeVersionId)));
  for (const candidate of agents) {
    await executor.transaction(async (db) => {
      const [agent] = await db.select().from(productAgents).where(eq(productAgents.id, candidate.id)).for("update");
      if (!agent?.projectId || agent.activeVersionId) return;
      const runs = await db
        .select()
        .from(productAgentRuns)
        .where(eq(productAgentRuns.agentId, agent.id))
        .orderBy(asc(productAgentRuns.createdAt));
      const existing = await db.select().from(deskVersions).where(eq(deskVersions.deskId, agent.id));
      const versions = new Map(existing.map((v) => [JSON.stringify(v.definition), v.id]));
      let number = Math.max(0, ...existing.map((v) => v.number));
      for (const snapshot of [
        ...runs.map((r) => ({ settings: r.settings, runId: r.id, createdAt: r.createdAt })),
        { settings: agent.settings, runId: null, createdAt: agent.createdAt },
      ]) {
        const definition = legacyDefinition(agent.kind, snapshot.settings, agent.projectId);
        const key = JSON.stringify(definition);
        let versionId = versions.get(key);
        if (!versionId) {
          const [version] = await db
            .insert(deskVersions)
            .values({
              accountId: agent.accountId,
              deskId: agent.id,
              number: ++number,
              definition,
              authorUserId: agent.serviceUserId,
              createdAt: snapshot.createdAt,
              note: "Migrated existing project agent snapshot",
            })
            .returning();
          versionId = version!.id;
          versions.set(key, versionId);
        }
        if (snapshot.runId)
          await db.update(productAgentRuns).set({ versionId }).where(eq(productAgentRuns.id, snapshot.runId));
        else
          await db
            .update(productAgents)
            .set({ activeVersionId: versionId, coverage: definition.coverage })
            .where(eq(productAgents.id, agent.id));
      }
    });
  }
  await executor
    .update(productAgents)
    .set({ name: "Market desk" })
    .where(
      and(
        eq(productAgents.scope, "project"),
        eq(productAgents.kind, "market"),
        eq(productAgents.name, "Market Scout"),
        sql`exists (select 1 from ${deskVersions} where ${deskVersions.id} = ${productAgents.activeVersionId}
      and ${deskVersions.accountId} = ${productAgents.accountId}
      and ${deskVersions.definition}->>'legacyKind' = 'market')`,
      ),
    );
  await executor.execute(sql`
    create or replace function immutable_desk_version() returns trigger language plpgsql as $$
    begin raise exception 'Desk versions are immutable'; end $$;
    create or replace trigger immutable_desk_version before update on desk_versions
      for each row execute function immutable_desk_version();
  `);
}
