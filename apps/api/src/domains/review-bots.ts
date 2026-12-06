import { can, requireProjectRole, schema } from "@veltic/db";
import { contracts, notFound, staleRevision } from "@veltic/shared";
import { and, eq, isNotNull } from "drizzle-orm";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

export const DEFAULT_REVIEW_BOTS = ["coderabbitai[bot]"];
export const configuredReviewBots = (settings: unknown): string[] => {
  const value = settings && typeof settings === "object" ? (settings as Record<string, unknown>).reviewBots : null;
  return Array.isArray(value) ? value.filter((bot): bot is string => typeof bot === "string") : DEFAULT_REVIEW_BOTS;
};
async function projectRow(ctx: OpCtx, projectId: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.id, projectId), eq(schema.projects.accountId, ctx.accountId)));
  if (!row) throw notFound("Project");
  return row;
}
const result = async (ctx: OpCtx, row: typeof schema.projects.$inferSelect) => ({
  projectId: row.id,
  bots: configuredReviewBots(row.settings),
  revision: row.revision,
  canManage: await can(ctx.db, ctx, "project.admin", { projectId: row.id }),
  linkState: (
    await ctx.db
      .select({ id: schema.githubReviewMirrors.id })
      .from(schema.githubReviewMirrors)
      .where(
        and(
          eq(schema.githubReviewMirrors.accountId, ctx.accountId),
          eq(schema.githubReviewMirrors.projectId, row.id),
          isNotNull(schema.githubReviewMirrors.prNumber),
        ),
      )
      .limit(1)
  ).length
    ? ("linked" as const)
    : ("not_linked" as const),
});
export const reviewBotOps = {
  getReviewBots: op(contracts.getReviewBots, async (ctx, input) => result(ctx, await projectRow(ctx, input.projectId))),
  setReviewBots: op(contracts.setReviewBots, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    const row = await projectRow(ctx, input.projectId);
    const [updated] = await ctx.db
      .update(schema.projects)
      .set({
        settings: { ...(row.settings as Record<string, unknown>), reviewBots: input.bots },
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(schema.projects.id, row.id),
          eq(schema.projects.accountId, ctx.accountId),
          eq(schema.projects.revision, input.expectedRevision),
        ),
      )
      .returning();
    if (!updated) throw staleRevision("Project");
    return result(ctx, updated);
  }),
};
export const reviewBotsRouter = t.router({
  get: asQuery(reviewBotOps.getReviewBots),
  set: asMutation(reviewBotOps.setReviewBots),
});
