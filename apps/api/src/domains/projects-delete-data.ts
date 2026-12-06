import { schema, type Executor } from "@veltic/db";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { DeskBrief, DeskInput } from "@veltic/shared";

function scrubActivity(input: DeskInput, projectId: string): DeskInput {
  if (input.kind !== "private_activity" || !input.data || typeof input.data !== "object") return input;
  const data = input.data as Record<string, unknown>;
  if (!Array.isArray(data.activities)) return input;
  return {
    ...input,
    data: {
      ...data,
      activities: data.activities.filter(
        (item: unknown) =>
          !item || typeof item !== "object" || (item as { projectId?: string }).projectId !== projectId,
      ),
    },
  };
}

function remainingHeadline(items: DeskBrief["items"]) {
  if (!items.length) return "No findings remain after project deletion.";
  const products = [...new Set(items.map((item) => item.product.name))].join(", ");
  return `${items.length} finding${items.length === 1 ? "" : "s"} about ${products}.`;
}

async function projectImprovementSnapshots(db: Executor, accountId: string, projectId: string) {
  const proposals = await db
    .select({
      proposal: schema.deskImprovements,
      definition: schema.deskVersions.definition,
      sourceInputs: schema.productAgentRuns.inputs,
    })
    .from(schema.deskImprovements)
    .innerJoin(schema.deskVersions, eq(schema.deskVersions.id, schema.deskImprovements.baseVersionId))
    .leftJoin(schema.productAgentRuns, eq(schema.productAgentRuns.id, schema.deskImprovements.sourceRunId))
    .where(eq(schema.deskImprovements.accountId, accountId))
    .for("update", { of: schema.deskImprovements });
  return proposals
    .filter(
      ({ proposal, definition, sourceInputs }) =>
        definition.coverage.projectIds.includes(projectId) ||
        JSON.stringify([proposal.evidence, proposal.analysis, sourceInputs]).includes(projectId),
    )
    .map(({ proposal }) => proposal);
}

export async function scrubProjectRecords(db: Executor, accountId: string, projectId: string, workspaceIds: string[]) {
  const repos = await db
    .select({ id: schema.repositories.id })
    .from(schema.repositories)
    .where(and(eq(schema.repositories.accountId, accountId), eq(schema.repositories.projectId, projectId)));
  const tasks = await db
    .select({ id: schema.tasks.id })
    .from(schema.tasks)
    .where(and(eq(schema.tasks.accountId, accountId), eq(schema.tasks.projectId, projectId)));
  const runs = await db
    .select({ id: schema.productAgentRuns.id })
    .from(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.accountId, accountId), eq(schema.productAgentRuns.projectId, projectId)));
  const desks = await db
    .select({ id: schema.productAgents.id })
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.accountId, accountId), eq(schema.productAgents.projectId, projectId)));
  const sharedDesks = await db
    .select()
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.accountId, accountId), isNull(schema.productAgents.projectId)))
    .for("update");
  const proposals = await projectImprovementSnapshots(db, accountId, projectId);
  const ids = [
    projectId,
    ...workspaceIds,
    ...repos.map((r) => r.id),
    ...tasks.map((t) => t.id),
    ...runs.map((r) => r.id),
    ...desks.map((d) => d.id),
    ...proposals.map((proposal) => proposal.id),
  ];
  await db.delete(schema.jobs).where(
    and(
      eq(schema.jobs.accountId, accountId),
      ne(schema.jobs.kind, "projects.delete"),
      sql`exists (select 1 from jsonb_each_text(${schema.jobs.payload}) as item where item.key in ('projectId', 'workspaceId', 'repoId', 'repositoryId', 'taskId', 'runId', 'agentId') and item.value in (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )}))`,
    ),
  );
  const containsResource = sql`exists (select 1 from jsonb_path_query(${schema.operations.result}, '$.**') as captured(value) where captured.value #>> '{}' in (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}))`;
  await db
    .update(schema.operations)
    .set({ result: { projectDeleted: true } })
    .where(
      and(
        eq(schema.operations.accountId, accountId),
        ne(schema.operations.name, "projects.delete"),
        or(
          eq(schema.operations.projectId, projectId),
          sql`${schema.operations.result}->'project'->>'id' = ${projectId}`,
          sql`${schema.operations.result}->>'projectId' = ${projectId}`,
          containsResource,
        ),
      ),
    );
  for (const proposal of proposals) {
    const runIds = [proposal.analysisRunId, ...(proposal.trialRunId ? [proposal.trialRunId] : [])];
    await db
      .update(schema.productAgentRuns)
      .set({
        status: "stopped",
        reservedUsd: sql`${schema.productAgentRuns.costUsd}`,
        completedAt: new Date(),
        summary: "Proposal inputs were removed when a project was deleted.",
      })
      .where(
        and(
          eq(schema.productAgentRuns.accountId, accountId),
          inArray(schema.productAgentRuns.id, runIds),
          eq(schema.productAgentRuns.status, "queued"),
        ),
      );
    await db
      .update(schema.productAgentRuns)
      .set({
        status: "uncertain",
        completedAt: new Date(),
        summary: "Proposal inputs were removed during paid work. Reservation held for reconciliation.",
      })
      .where(
        and(
          eq(schema.productAgentRuns.accountId, accountId),
          inArray(schema.productAgentRuns.id, runIds),
          eq(schema.productAgentRuns.status, "running"),
        ),
      );
    // Keep attribution links to immutable approved versions, without retaining their analysis snapshots.
    await db
      .update(schema.deskImprovements)
      .set({
        analysis: { projectDeleted: true },
        evidence: [],
        payload: null,
        sourceRunId: null,
        trialRunId: null,
        dismissReason: null,
        status: proposal.status === "approved" ? "approved" : "failed",
        proposalRevision: proposal.proposalRevision + 1,
      })
      .where(eq(schema.deskImprovements.id, proposal.id));
  }
  for (const desk of sharedDesks) {
    if (!desk.coverage.projectIds.includes(projectId)) continue;
    await db
      .update(schema.productAgents)
      .set({
        coverage: { ...desk.coverage, projectIds: desk.coverage.projectIds.filter((id) => id !== projectId) },
        revision: sql`${schema.productAgents.revision} + 1`,
      })
      .where(eq(schema.productAgents.id, desk.id));
  }
  const sharedRuns = await db
    .select()
    .from(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.accountId, accountId), isNull(schema.productAgentRuns.projectId)))
    .for("update");
  for (const run of sharedRuns) {
    const inputs = run.inputs
      .filter((input) => input.projectId !== projectId)
      .map((input) => scrubActivity(input, projectId));
    const items = run.brief?.items.filter((item) => item.product.projectId !== projectId);
    const checked = run.brief?.checked.filter((item) => item.projectId !== projectId);
    if (
      JSON.stringify(inputs) === JSON.stringify(run.inputs) &&
      items?.length === run.brief?.items.length &&
      checked?.length === run.brief?.checked.length
    )
      continue;
    const headline = remainingHeadline(items ?? []);
    await db
      .update(schema.productAgentRuns)
      .set({
        inputs,
        summary: headline,
        ...(run.brief
          ? {
              brief: {
                ...run.brief,
                items: items!,
                checked: checked!,
                headline,
                sources: run.brief.sources?.filter((source) =>
                  inputs.some(
                    (input) =>
                      input.data &&
                      typeof input.data === "object" &&
                      (input.data as { url?: string }).url === source.url,
                  ),
                ),
                sourcesCount: (checked ?? []).reduce((sum, item) => sum + item.sourcesCount, 0),
              },
            }
          : {}),
      })
      .where(eq(schema.productAgentRuns.id, run.id));
  }
  await db
    .delete(schema.productAgentMemory)
    .where(
      and(
        eq(schema.productAgentMemory.accountId, accountId),
        sql`${schema.productAgentMemory.key} like ${`product:${projectId}:%`}`,
      ),
    );
  const scopeKeys = [`${accountId}:project:${projectId}`, ...workspaceIds.map((id) => `${accountId}:workspace:${id}`)];
  return async () => {
    await db
      .delete(schema.realtimePending)
      .where(and(eq(schema.realtimePending.accountId, accountId), inArray(schema.realtimePending.scopeKey, scopeKeys)));
    await db
      .delete(schema.realtimeScopes)
      .where(and(eq(schema.realtimeScopes.accountId, accountId), inArray(schema.realtimeScopes.key, scopeKeys)));
  };
}
