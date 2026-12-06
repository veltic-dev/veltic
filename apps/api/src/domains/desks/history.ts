import { schema } from "@veltic/db";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { visibleProjects, type DeskRow } from "./access.ts";
import { versionView } from "./versions.ts";

export async function deskHistory(ctx: OpCtx, row: DeskRow) {
  const allowed = await visibleProjects(ctx);
  const versions = await ctx.db
    .select()
    .from(schema.deskVersions)
    .where(and(eq(schema.deskVersions.deskId, row.id), eq(schema.deskVersions.accountId, ctx.accountId)))
    .orderBy(desc(schema.deskVersions.number));
  const runs = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.agentId, row.id), eq(schema.productAgentRuns.accountId, ctx.accountId)));
  const operations = await ctx.db
    .select()
    .from(schema.operations)
    .where(
      and(
        eq(schema.operations.accountId, ctx.accountId),
        eq(schema.operations.status, "done"),
        inArray(schema.operations.name, [
          "desks.update",
          "desks.promote",
          "desks.rollback",
          "desks.deliveryRules",
          "desks.approveImprovement",
        ]),
        or(
          sql`${schema.operations.result}->>'id' = ${row.id}`,
          sql`${schema.operations.result}->'desk'->>'id' = ${row.id}`,
        ),
      ),
    );
  const people = await ctx.db
    .select({ id: schema.user.id, name: schema.user.name })
    .from(schema.user)
    .where(
      inArray(schema.user.id, [
        ...new Set([
          ...versions.map((version) => version.authorUserId),
          ...runs.flatMap((run) => (run.draft ? [run.draft] : [])),
          ...operations.map((operation) => operation.userId),
        ]),
      ]),
    );
  const names = new Map(people.map((person) => [person.id, person.name]));
  const suggestions = await ctx.db
    .select()
    .from(schema.productSuggestions)
    .where(and(eq(schema.productSuggestions.accountId, ctx.accountId), eq(schema.productSuggestions.agentId, row.id)));
  const accepted = new Set(suggestions.filter((s) => s.status === "accepted").map((s) => s.id));
  return versions.map((version) => {
    const normal = runs.filter((run) => run.versionId === version.id && !run.draft);
    const draftRuns = runs.filter((run) => run.versionId === version.id && run.draft && run.purpose !== "improvement");
    const editorCounts = new Map<string, number>();
    for (const run of draftRuns) editorCounts.set(run.draft!, (editorCounts.get(run.draft!) ?? 0) + 1);
    const findings = normal
      .flatMap((run) => run.brief?.items ?? [])
      .filter(
        (item) =>
          item.change !== "repeated" &&
          (row.scope !== "organization" || !item.product.projectId || allowed.has(item.product.projectId)),
      );
    const activationEvents = operations
      .flatMap((operation) => {
        const result = operation.result as {
          activeVersionId?: string;
          desk?: { activeVersionId?: string };
          version?: { id?: string };
        } | null;
        const activeVersionId = result?.desk?.activeVersionId ?? result?.activeVersionId;
        if (activeVersionId !== version.id || (result?.version && result.version.id !== activeVersionId)) return [];
        return [
          {
            kind: operation.name === "desks.rollback" ? ("rollback" as const) : ("use" as const),
            authorUserId: operation.userId,
            authorName: names.get(operation.userId) ?? "Member",
            createdAt: operation.createdAt.toISOString(),
          },
        ];
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      ...versionView(version),
      authorName: names.get(version.authorUserId) ?? "Member",
      runCount: normal.length,
      findingCount: findings.length,
      usedCount: findings.filter((item) => item.taskId || (item.suggestionId && accepted.has(item.suggestionId)))
        .length,
      draftRunCount: draftRuns.length,
      draftEditors: [...editorCounts].map(([userId, count]) => ({
        userId,
        name: names.get(userId) ?? "Member",
        count,
      })),
      activationEvents,
    };
  });
}
