import { can, organizationMember, schema } from "@veltic/db";
import { deskAbout } from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { scorecard } from "../product/store.ts";
import { deskCanManage, visibleProjects, type DeskRow } from "./access.ts";
import { deskView, ensureDeskVersion } from "./versions.ts";

export async function deskPresentation(ctx: OpCtx, row: DeskRow) {
  const canManage = await deskCanManage(ctx, row);
  const restricted = row.scope === "organization" && !canManage;
  const version = await ensureDeskVersion(ctx.db, row);
  const definition = version.definition;
  const allowed = await visibleProjects(ctx);
  const member = await organizationMember(ctx.db, ctx);
  const canAct = row.projectId
    ? await can(ctx.db, ctx, "project.write", { projectId: row.projectId })
    : Boolean(member && !member.guest && member.role !== "viewer");
  const runs = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.agentId, row.id), eq(schema.productAgentRuns.accountId, ctx.accountId)))
    .orderBy(desc(schema.productAgentRuns.createdAt));
  const recent = runs.filter((run) => !run.draft && run.createdAt.getTime() >= Date.now() - 30 * 86400_000);
  const items = recent
    .flatMap((run) => run.brief?.items ?? [])
    .filter(
      (item) =>
        item.change !== "repeated" &&
        (row.scope !== "organization" || !item.product.projectId || allowed.has(item.product.projectId)),
    );
  const suggestions = await ctx.db
    .select()
    .from(schema.productSuggestions)
    .where(and(eq(schema.productSuggestions.agentId, row.id), eq(schema.productSuggestions.accountId, ctx.accountId)));
  const acceptedIds = new Set(suggestions.filter((suggestion) => suggestion.status === "accepted").map((s) => s.id));
  const usedItems = items.filter((item) => item.taskId || (item.suggestionId && acceptedIds.has(item.suggestionId)));
  const taskForSuggestion = new Map(suggestions.map((suggestion) => [suggestion.id, suggestion.taskId]));
  let stats = null;
  if (!restricted) {
    const card = await scorecard(ctx.db, row);
    const tasks = await ctx.db
      .select({ id: schema.tasks.id, status: schema.tasks.status })
      .from(schema.tasks)
      .where(eq(schema.tasks.accountId, ctx.accountId));
    const shippedIds = new Set(tasks.filter((task) => task.status === "done").map((task) => task.id));
    const spentUsd = recent.reduce((total, run) => total + run.costUsd, 0);
    stats = {
      findings: items.length,
      used: usedItems.length,
      shipped: usedItems.filter((item) => {
        const taskId = item.taskId ?? (item.suggestionId ? taskForSuggestion.get(item.suggestionId) : null);
        return taskId && shippedIds.has(taskId);
      }).length,
      runs: recent.length,
      spentUsd,
      monthlySpentUsd: card.monthlySpentUsd,
      monthlyCap: definition.settings.monthlyCap,
      costPerUsed: usedItems.length ? spentUsd / usedItems.length : null,
    };
  }
  return {
    ...deskView(row),
    notifySeverities: definition.delivery.severities,
    canManage,
    canAct,
    activeVersionNumber: version.number,
    template: definition.template,
    definition: restricted ? null : definition,
    about: deskAbout.parse(definition),
    coverage: restricted ? null : definition.coverage,
    coveredProjectIds:
      row.scope === "project"
        ? row.projectId
          ? [row.projectId]
          : []
        : [...allowed].filter(
            (projectId) => definition.coverage.allProjects || definition.coverage.projectIds.includes(projectId),
          ),
    stats,
    findings: items.length,
    used: usedItems.length,
    lastRunStatus: runs.find((run) => !run.draft)?.status ?? null,
  };
}
