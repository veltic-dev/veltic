import { availableProviderKeys, can, decryptSecret, encryptSecret, schema } from "@veltic/db";
import { checkProviderKey } from "@veltic/gateway";
import {
  contracts,
  isVelticError,
  notFound,
  staleRevision,
  VelticError,
  type ModelKeyProvider,
  type OperationContract,
  type Prefs,
  type ProviderKey,
} from "@veltic/shared";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { op, type Op, type OpCtx } from "../op.ts";

const { providerKeys, userPrefs } = schema;
type Row = typeof providerKeys.$inferSelect;
type Scope = Row["scope"];
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export function providerKeyMetadata(row: Row): ProviderKey {
  return {
    id: row.id,
    provider: row.provider,
    scope: row.scope,
    keyHint: `•••• ${row.last4}`,
    enabled: row.enabled,
    revision: row.revision,
    checkedAt: row.checkedAt?.toISOString() ?? null,
    checkStatus: row.checkStatus,
    checkMessage: row.checkMessage,
  };
}
function keyCondition(ctx: OpCtx, provider: ModelKeyProvider, scope: Scope) {
  return and(
    eq(providerKeys.accountId, ctx.accountId),
    eq(providerKeys.provider, provider),
    eq(providerKeys.scope, scope),
    scope === "personal" ? eq(providerKeys.ownerUserId, ctx.userId) : isNull(providerKeys.ownerUserId),
  );
}
async function lockKey(ctx: OpCtx, provider: ModelKeyProvider, scope: Scope) {
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`${ctx.accountId}:${scope}:${scope === "personal" ? ctx.userId : "organization"}:${provider}:model-key`}, 0))`,
  );
  const [row] = await ctx.db
    .select()
    .from(providerKeys)
    .where(keyCondition(ctx, provider, scope))
    .for("update");
  return row;
}
async function connectionPrefs(ctx: OpCtx, provider: ModelKeyProvider, row: Row | null) {
  await ctx.db.insert(userPrefs).values({ accountId: ctx.accountId, userId: ctx.userId }).onConflictDoNothing();
  const [current] = await ctx.db
    .select()
    .from(userPrefs)
    .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)))
    .for("update");
  const prefs = record(current?.prefs) as Prefs;
  const aiConnections = { ...record(prefs.aiConnections) };
  if (row)
    aiConnections[provider] = {
      status: "connected",
      label: "Your API key",
      keyHint: `•••• ${row.last4}`,
      connectedAt: row.createdAt.toISOString(),
    };
  else delete aiConnections[provider];
  const [next] = await ctx.db
    .update(userPrefs)
    .set({ prefs: { ...prefs, aiConnections }, revision: (current?.revision ?? 0) + 1, updatedAt: new Date() })
    .where(and(eq(userPrefs.accountId, ctx.accountId), eq(userPrefs.userId, ctx.userId)))
    .returning();
  return { prefs: record(next?.prefs), revision: next?.revision ?? 0 };
}
export async function saveModelProviderKey(
  ctx: OpCtx,
  input: {
    provider: ModelKeyProvider;
    scope: Scope;
    key?: string;
    enabled?: boolean;
    expectedRevision: number;
    expectedKeyId: string | null;
    createOnly?: boolean;
  },
) {
  const current = await lockKey(ctx, input.provider, input.scope);
  if (input.createOnly && current) throw new VelticError("BAD_REQUEST", "Manage this key in Personal → API keys");
  checkKeyVersion(current, input);
  if (!current && !input.key) throw new VelticError("BAD_REQUEST", "Paste the complete API key.");
  const id = current?.id ?? randomUUID();
  const encrypted = input.key ? encryptSecret(input.key, { id, accountId: ctx.accountId }) : null;
  const values = {
    ...(input.key
      ? {
          ...encrypted!,
          last4: input.key.slice(-4),
          checkedAt: null,
          checkStatus: "unchecked" as const,
          checkMessage: null,
        }
      : {}),
    enabled: input.scope === "personal" ? true : (input.enabled ?? current?.enabled ?? false),
    updatedAt: new Date(),
  };
  const [row] = current
    ? await ctx.db
        .update(providerKeys)
        .set({ ...values, revision: current.revision + 1 })
        .where(eq(providerKeys.id, id))
        .returning()
    : await ctx.db
        .insert(providerKeys)
        .values({
          id,
          accountId: ctx.accountId,
          ownerUserId: input.scope === "personal" ? ctx.userId : null,
          scope: input.scope,
          provider: input.provider,
          revision: 1,
          ...values,
          ...encrypted!,
          last4: input.key!.slice(-4),
        })
        .returning();
  if (!row) throw notFound("API key");
  const prefs = input.scope === "personal" ? await connectionPrefs(ctx, input.provider, row) : null;
  return { row, prefs };
}
function checkKeyVersion(row: Row | undefined, input: { expectedKeyId: string | null; expectedRevision: number }) {
  if ((row?.id ?? null) !== input.expectedKeyId || (row?.revision ?? 0) !== input.expectedRevision)
    throw staleRevision("API key");
}
export function providerKeyOp<C extends OperationContract>(contract: C, run: Op<C>["run"]): Op<C> {
  const operation = op(contract, run);
  return {
    ...operation,
    run: async (ctx, input) => {
      try {
        return await operation.run(ctx, input);
      } catch (error) {
        if (isVelticError(error)) throw error;
        // oxlint-disable-next-line preserve-caught-error -- SQL parameters and provider keys must not escape through causes.
        throw new Error("API key storage is unavailable. Check the encryption key and database, then retry.");
      }
    },
  };
}
export const providerKeyOps = {
  providerKeys: providerKeyOp(contracts.providerKeys, async (ctx) => {
    const canManageOrganization = await can(ctx.db, ctx, "organization.manage");
    const rows = await ctx.db
      .select()
      .from(providerKeys)
      .where(
        and(
          eq(providerKeys.accountId, ctx.accountId),
          or(
            and(eq(providerKeys.scope, "personal"), eq(providerKeys.ownerUserId, ctx.userId)),
            ...(canManageOrganization ? [eq(providerKeys.scope, "organization")] : []),
          ),
        ),
      );
    return {
      personal: rows.filter((row) => row.scope === "personal").map(providerKeyMetadata),
      organization: rows.filter((row) => row.scope === "organization").map(providerKeyMetadata),
      canManageOrganization,
      availableProviders: await availableProviderKeys(ctx.db, { accountId: ctx.accountId, ownerUserId: ctx.userId }),
    };
  }),
  saveProviderKey: providerKeyOp(contracts.saveProviderKey, async (ctx, input) =>
    providerKeyMetadata((await saveModelProviderKey(ctx, input)).row),
  ),
  deleteProviderKey: providerKeyOp(contracts.deleteProviderKey, async (ctx, input) => {
    const row = await lockKey(ctx, input.provider, input.scope);
    if (!row) throw notFound("API key");
    checkKeyVersion(row, input);
    await ctx.db.delete(providerKeys).where(eq(providerKeys.id, row.id));
    if (row.scope === "personal") await connectionPrefs(ctx, input.provider, null);
    return providerKeyMetadata(row);
  }),
  checkProviderKey: providerKeyOp(contracts.checkProviderKey, async (ctx, input) => {
    const row = await lockKey(ctx, input.provider, input.scope);
    if (!row) throw notFound("API key");
    checkKeyVersion(row, input);
    const key = decryptSecret(row);
    const result =
      process.env.MODEL_MODE === "live"
        ? await checkProviderKey(input.provider, key)
        : /invalid|expired/i.test(key)
          ? { ok: false, message: "The provider rejected this API key. Check the key and try again." }
          : { ok: true, message: "API key works." };
    const message = result.message.replaceAll(key, "[redacted]").slice(0, 300);
    const [saved] = await ctx.db
      .update(providerKeys)
      .set({
        checkedAt: new Date(),
        checkStatus: result.ok ? "ok" : "error",
        checkMessage: message,
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(providerKeys.id, row.id))
      .returning();
    return providerKeyMetadata(saved!);
  }),
};
