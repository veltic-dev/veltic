import { requireProjectRole, schema } from "@veltic/db";
import { notFound, VelticError } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import type { DeskRow } from "./access.ts";
import { routeDeskFindings } from "./execution.ts";
import { ensureDeskVersion, getVersion } from "./versions.ts";

export async function authorizeBriefItemPublication(ctx: OpCtx, row: DeskRow, runId: string, itemId: string) {
  const [run] = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(
      and(
        eq(schema.productAgentRuns.id, runId),
        eq(schema.productAgentRuns.agentId, row.id),
        eq(schema.productAgentRuns.accountId, ctx.accountId),
      ),
    )
    .for("update");
  const item = run?.brief?.items.find((entry) => entry.id === itemId);
  if (!run || !item || run.draft || !item.product.projectId) throw notFound("Project brief finding");
  await requireProjectRole(ctx.db, ctx, item.product.projectId, "member");
  const version = run.versionId ? await getVersion(ctx.db, row, run.versionId) : await ensureDeskVersion(ctx.db, row);
  if (version.definition.tools.includes("private_activity"))
    throw new VelticError("BAD_REQUEST", "Findings from your agents' activity stay private in the brief.");
  return { run, item, definition: version.definition };
}

export async function publishBriefItem(
  ctx: OpCtx,
  row: DeskRow,
  input: { runId: string; itemId: string; to: "tasks" | "suggestions" },
) {
  const { run, item, definition } = await authorizeBriefItemPublication(ctx, row, input.runId, input.itemId);
  if (item.destination !== "brief") {
    if (item.destination !== input.to)
      throw new VelticError("BAD_REQUEST", "This finding has already been sent. Open it to continue.");
    return { item, revision: row.revision };
  }
  const [routed] = await routeDeskFindings(
    ctx.db,
    row,
    run,
    { ...definition, routing: { ...definition.routing, to: input.to, rules: [] } },
    item.product,
    [item.finding],
    { manual: true },
  );
  if (!routed) throw new VelticError("BAD_REQUEST", "This finding could not be sent. Try again.");
  const published = {
    ...routed,
    id: item.id,
    change: item.change,
    ...(item.changeReason !== undefined ? { changeReason: item.changeReason } : {}),
  };
  await ctx.db
    .update(schema.productAgentRuns)
    .set({
      brief: { ...run.brief!, items: run.brief!.items.map((entry) => (entry.id === item.id ? published : entry)) },
    })
    .where(eq(schema.productAgentRuns.id, run.id));
  const revision = row.revision + 1;
  await ctx.db
    .update(schema.productAgents)
    .set({ revision, updatedAt: new Date() })
    .where(eq(schema.productAgents.id, row.id));
  return { item: published, revision };
}
