import { schema } from "@veltic/db";
import { contracts, notFound, staleRevision } from "@veltic/shared";
import { and, desc, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { ACCESS_TOKEN_PREFIX, hashAccessToken } from "../access-tokens.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const { accessTokens } = schema;
const own = (ctx: OpCtx) => and(eq(accessTokens.accountId, ctx.accountId), eq(accessTokens.ownerUserId, ctx.userId));
const metadata = (row: typeof accessTokens.$inferSelect) => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes,
  revision: row.revision,
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  expiresAt: row.expiresAt?.toISOString() ?? null,
  revokedAt: row.revokedAt?.toISOString() ?? null,
});
const create = op(contracts.createAccessToken, async (ctx, input) => {
  const token = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const [row] = await ctx.db
    .insert(accessTokens)
    .values({
      accountId: ctx.accountId,
      ownerUserId: ctx.userId,
      name: input.name,
      scopes: [...new Set(input.scopes)],
      tokenHash: hashAccessToken(token),
      expiresAt: input.expiry === "none" ? null : new Date(Date.now() + Number(input.expiry) * 86400000),
    })
    .returning();
  return { token, metadata: metadata(row!) };
});
export const accessTokenOps = {
  listAccessTokens: op(contracts.listAccessTokens, async (ctx) =>
    (await ctx.db.select().from(accessTokens).where(own(ctx)).orderBy(desc(accessTokens.createdAt))).map(metadata),
  ),
  createAccessToken: {
    ...create,
    /* Retries return metadata, and the durable ledger never contains the bearer credential. */
    ledgerResult: (result: Awaited<ReturnType<typeof create.run>>) => ({ ...result, token: null }),
  },
  revokeAccessToken: op(contracts.revokeAccessToken, async (ctx, input) => {
    const [row] = await ctx.db
      .select()
      .from(accessTokens)
      .where(and(own(ctx), eq(accessTokens.id, input.tokenId)))
      .for("update");
    if (!row) throw notFound("Access token");
    if (row.revision !== input.expectedRevision) throw staleRevision("Access token");
    const [updated] = await ctx.db
      .update(accessTokens)
      .set({
        revokedAt: row.revokedAt ?? new Date(),
        revision: row.revision + 1,
      })
      .where(eq(accessTokens.id, row.id))
      .returning();
    return metadata(updated!);
  }),
};
export const accessTokensRouter = t.router({
  list: asQuery(accessTokenOps.listAccessTokens),
  create: asMutation(accessTokenOps.createAccessToken),
  revoke: asMutation(accessTokenOps.revokeAccessToken),
});
