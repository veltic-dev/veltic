import { schema } from "@veltic/db";
import { and, desc, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";

export async function deskSuggestionOrigin(ctx: OpCtx, agentId: string, suggestionId: string) {
  const [agent] = await ctx.db
    .select({
      name: schema.productAgents.name,
      scope: schema.productAgents.scope,
      definition: schema.deskVersions.definition,
    })
    .from(schema.productAgents)
    .leftJoin(
      schema.deskVersions,
      and(
        eq(schema.deskVersions.id, schema.productAgents.activeVersionId),
        eq(schema.deskVersions.accountId, ctx.accountId),
      ),
    )
    .where(and(eq(schema.productAgents.id, agentId), eq(schema.productAgents.accountId, ctx.accountId)));
  const runs = await ctx.db
    .select({ id: schema.productAgentRuns.id, brief: schema.productAgentRuns.brief })
    .from(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.agentId, agentId), eq(schema.productAgentRuns.accountId, ctx.accountId)))
    .orderBy(desc(schema.productAgentRuns.createdAt));
  return {
    deskId: agentId,
    deskName: agent?.name ?? "Desk",
    deskScope: agent?.scope ?? "project",
    deskTemplate: agent?.definition?.template,
    deskRunId: runs.find((run) => run.brief?.items.some((item) => item.suggestionId === suggestionId))?.id,
  };
}
