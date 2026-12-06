import { schema } from "@veltic/db";
import { notFound, type DeskBrief, type DeskInput } from "@veltic/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { authorizeDesk, deskCanManage, visibleProjects, type DeskRow } from "./access.ts";
import { ensureDeskVersion, getVersion } from "./versions.ts";
import { findingDestination } from "./execution.ts";
import { visibleDeskMemory } from "./memory.ts";
export type RunRow = typeof schema.productAgentRuns.$inferSelect;
const dataObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
function memberInput(input: DeskInput): DeskInput[] {
  const data = dataObject(input.data);
  if (input.kind === "desk_run_reason") return [{ ...input, data: { reason: data.reason } }];
  if (!["fetched_page", "page", "advisory", "osv_advisory", "published_revision"].includes(input.kind)) return [];
  return [
    {
      ...input,
      data: {
        ...(typeof data.url === "string" ? { url: data.url } : {}),
        ...(typeof data.fetchedAt === "string" ? { fetchedAt: data.fetchedAt } : {}),
        ...(typeof data.status === "number" ? { status: data.status } : {}),
      },
    },
  ];
}
export function visibleHeadline(items: DeskBrief["items"], status: string) {
  if (!items.length)
    return ["failed", "stopped", "uncertain", "missed"].includes(status)
      ? `Run ${status}.`
      : "Nothing new for your products.";
  const names = [...new Set(items.map((item) => item.product.name))].sort((a, b) => a.localeCompare(b));
  const products = names.length < 2 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const allNew = items.every((item) => item.change === "new");
  const urgent = items.filter((item) => item.finding.severity === "p0").length;
  return `${items.length}${allNew ? " new" : ""} finding${items.length === 1 ? "" : "s"} about ${products}.${urgent ? ` ${urgent} ${urgent === 1 ? "is" : "are"} urgent.` : ""}`;
}
export async function filteredBrief(ctx: OpCtx, row: DeskRow, run: RunRow): Promise<DeskBrief> {
  await authorizeDesk(ctx, row);
  if (run.draft && run.draft !== ctx.userId) throw notFound("Draft run");
  if (!run.brief) throw notFound("Brief");
  const allowed = await visibleProjects(ctx);
  const version = run.versionId ? await getVersion(ctx.db, row, run.versionId) : await ensureDeskVersion(ctx.db, row);
  const canSee = (projectId?: string) => !projectId || allowed.has(projectId);
  const items = run.brief.items
    .filter((i) => canSee(i.product.projectId))
    .map((item) =>
      run.draft
        ? { ...item, wouldDestination: findingDestination(version.definition, item.finding, item.product) }
        : item,
    );
  const checked = run.brief.checked.filter((i) => canSee(i.projectId));
  const restricted = row.scope === "organization";
  const hideSpend = restricted && !(await deskCanManage(ctx, row));
  const inputs = run.inputs.filter((input) =>
    input.projectId ? allowed.has(input.projectId) : !restricted || Boolean(input.product),
  );
  const modelParts = inputs
    .filter((input) => input.kind === "model_response")
    .map((input) => dataObject(input.data).costUsd)
    .filter((cost): cost is number => typeof cost === "number" && Number.isFinite(cost));
  const modelCostUsd =
    !hideSpend && run.purpose === "improvement_trial"
      ? run.costUsd
      : !hideSpend && modelParts.length
        ? modelParts.reduce((total, cost) => total + cost, 0)
        : null;
  const sources = inputs
    .filter((input) => ["fetched_page", "page"].includes(input.kind))
    .flatMap((input) => {
      const data = dataObject(input.data);
      const url = typeof data.url === "string" ? data.url : input.key.startsWith("http") ? input.key : null;
      const fetchedAt = typeof data.fetchedAt === "string" ? data.fetchedAt : run.createdAt.toISOString();
      return url ? [{ url, fetchedAt }] : [];
    });
  return {
    ...run.brief,
    items,
    newCount: items.filter((i) => i.change !== "repeated").length,
    stillOpenCount: (await visibleDeskMemory(ctx, row)).filter(
      (m) =>
        m.kind === "reported" &&
        !items.some(
          (i) =>
            i.finding.fingerprint === m.fingerprint &&
            (i.product.projectId ?? i.product.url ?? i.product.name) === m.productKey,
        ),
    ).length,
    checked,
    versionNumber: version.number,
    model: version.definition.model,
    modelCostUsd,
    searchCostUsd: modelCostUsd === null ? null : Math.max(0, run.costUsd - modelCostUsd),
    elapsedMs: run.completedAt ? Math.max(0, run.completedAt.getTime() - run.createdAt.getTime()) : null,
    sources,
    ...(restricted
      ? {
          headline: visibleHeadline(items, run.status),
          omitted: 0,
          sourcesCount: checked.reduce((n, c) => n + c.sourcesCount, 0),
          ...(hideSpend ? { costUsd: 0 } : {}),
        }
      : {}),
  };
}
export async function deskRunView(ctx: OpCtx, row: DeskRow, run: RunRow) {
  if (run.draft && run.draft !== ctx.userId) throw notFound("Draft run");
  const allowed = await visibleProjects(ctx);
  const organization = row.scope === "organization";
  const hideSpend = organization && !(await deskCanManage(ctx, row));
  // Management grants aggregate spend, never another project's captured model context.
  const visibleInputs = run.inputs.filter((i) =>
    i.projectId ? allowed.has(i.projectId) : !organization || Boolean(i.product) || i.kind === "desk_run_reason",
  );
  const inputs: DeskInput[] = organization ? visibleInputs.flatMap(memberInput) : visibleInputs;
  const brief = run.brief ? await filteredBrief(ctx, row, run) : null;
  const version = run.versionId ? await getVersion(ctx.db, row, run.versionId) : await ensureDeskVersion(ctx.db, row);
  const reasonInput = inputs.find((input) => input.kind === "desk_run_reason");
  const reason = dataObject(reasonInput?.data).reason;
  return {
    id: run.id,
    deskId: row.id,
    versionId: run.versionId,
    versionNumber: version.number,
    reason: run.draft ? `Draft · v${version.number}` : typeof reason === "string" ? reason : "Scheduled",
    draft: Boolean(run.draft),
    status: run.status,
    summary: row.scope === "organization" ? (brief?.headline ?? run.status) : run.summary,
    newCount: brief?.items.filter((item) => item.change === "new").length ?? 0,
    updatedCount: brief?.items.filter((item) => item.change === "updated").length ?? 0,
    seenCount: brief?.items.filter((item) => item.change === "repeated").length ?? 0,
    reservedUsd: hideSpend ? 0 : run.reservedUsd,
    costUsd: hideSpend ? 0 : run.costUsd,
    createdAt: run.createdAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
    inputs,
  };
}
export async function visibleBriefs(ctx: OpCtx, after: Date | null, through: Date) {
  const desks = await ctx.db
    .select()
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.accountId, ctx.accountId), isNull(schema.productAgents.deletedAt)));
  const briefs: DeskBrief[] = [];
  for (const desk of desks) {
    try {
      await authorizeDesk(ctx, desk);
    } catch {
      continue;
    }
    const runs = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(and(eq(schema.productAgentRuns.agentId, desk.id), isNull(schema.productAgentRuns.draft)))
      .orderBy(desc(schema.productAgentRuns.completedAt));
    for (const run of runs) {
      if (!run.brief || !run.completedAt || run.completedAt > through || (after && run.completedAt <= after)) continue;
      const brief = await filteredBrief(ctx, desk, run);
      if (
        brief.items.length ||
        brief.checked.length ||
        desk.scope !== "organization" ||
        ["failed", "stopped", "uncertain", "missed"].includes(run.status)
      )
        briefs.push(brief);
    }
  }
  return briefs;
}
