import { schema } from "@veltic/db";
import { contracts, notFound, staleRevision } from "@veltic/shared";
import { and, desc, eq, gt, ne } from "drizzle-orm";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

export async function ownSession(ctx: OpCtx, sessionId: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.session)
    .where(and(eq(schema.session.id, sessionId), eq(schema.session.userId, ctx.userId)));
  if (!row) throw notFound("Session");
  return row;
}
export const sessionOps = {
  list: op(contracts.listSessions, async (ctx) => {
    const rows = await ctx.db
      .select()
      .from(schema.session)
      .where(and(eq(schema.session.userId, ctx.userId), gt(schema.session.expiresAt, new Date())))
      .orderBy(desc(schema.session.createdAt));
    return rows.map((row) => ({
      id: row.id,
      name:
        row.clientId === "veltic-ios"
          ? row.id === ctx.sessionId
            ? "This iPhone"
            : "Veltic for iPhone"
          : row.clientId === "veltic-pwa"
            ? row.id === ctx.sessionId
              ? "This phone"
              : "Veltic phone app"
            : row.id === ctx.sessionId
              ? "This browser"
              : "Browser",
      current: row.id === ctx.sessionId,
      createdAt: row.createdAt.toISOString(),
      lastActiveAt: row.lastActiveAt.toISOString(),
      revision: row.revision,
    }));
  }),
  revoke: op(contracts.revokeSession, async (ctx, input) => {
    const removed = await ctx.db
      .delete(schema.session)
      .where(
        and(
          eq(schema.session.id, input.sessionId),
          eq(schema.session.userId, ctx.userId),
          eq(schema.session.revision, input.expectedRevision),
        ),
      )
      .returning({ id: schema.session.id });
    if (!removed.length) {
      await ownSession(ctx, input.sessionId);
      throw staleRevision("Session");
    }
    return { success: true as const };
  }),
  revokeOthers: op(contracts.revokeOtherSessions, async (ctx, input) => {
    if (input.sessionId !== ctx.sessionId) throw notFound("Session");
    const updated = await ctx.db
      .update(schema.session)
      .set({ revision: input.expectedRevision + 1 })
      .where(
        and(
          eq(schema.session.id, ctx.sessionId),
          eq(schema.session.userId, ctx.userId),
          eq(schema.session.revision, input.expectedRevision),
        ),
      )
      .returning({ id: schema.session.id });
    if (!updated.length) throw staleRevision("Session");
    await ctx.db
      .delete(schema.session)
      .where(and(eq(schema.session.userId, ctx.userId), ne(schema.session.id, ctx.sessionId)));
    return { success: true as const };
  }),
};
export const sessionsRouter = t.router({
  list: asQuery(sessionOps.list),
  revoke: asMutation(sessionOps.revoke),
  revokeOthers: asMutation(sessionOps.revokeOthers),
});
