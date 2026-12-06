import {
  can,
  effectiveProjectIds,
  effectiveSecrets,
  schema,
  secretPrecedence,
  secretsKey,
  requireOwnWorkspace,
  requireAction,
  type SecretRow,
} from "@veltic/db";
import {
  contracts,
  parseSecretEnv,
  staleRevision,
  suggestSecret,
  VelticError,
  isVelticError,
  type OperationContract,
  type SecretMetadata,
} from "@veltic/shared";
import { and, asc, desc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { op, type Op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { manageSecretTarget, visibleSecret } from "./secrets/access.ts";
import { answerSecret } from "./secrets/answer.ts";
import { bumpWorkspaces, saveSecret, saveSecretItems } from "./secrets/save.ts";

const { secrets, secretUses } = schema;
const bad = (message: string) => new VelticError("BAD_REQUEST", message);
/* Database exceptions can embed SQL parameters. Never send encrypted payloads in errors. */
function secretOp<C extends OperationContract>(contract: C, run: Op<C>["run"]): Op<C> {
  const operation = op(contract, run);
  return {
    ...operation,
    run: async (ctx, input) => {
      try {
        /* A shared secret can invalidate several workspaces; lock before taking any of their row locks. */
        if (contract.kind === "mutation")
          await ctx.db.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${`${ctx.accountId}:secrets-write`}, 0))`,
          );
        return await operation.run(ctx, input);
      } catch (error) {
        if (isVelticError(error)) throw error;
        // oxlint-disable-next-line preserve-caught-error -- SQL parameters must not escape through error causes.
        throw new Error("Secret storage is unavailable. Check the encryption key and database, then retry.");
      }
    },
  };
}
async function visibleRows(ctx: OpCtx, projectId?: string) {
  const projects = projectId ? [projectId] : await effectiveProjectIds(ctx.db, ctx);
  const orgRead = await can(ctx.db, ctx, "organization.read");
  return ctx.db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.accountId, ctx.accountId),
        or(
          ...(orgRead ? [eq(secrets.scope, "organization")] : []),
          and(
            eq(secrets.scope, "personal"),
            eq(secrets.ownerUserId, ctx.userId),
            or(isNull(secrets.projectId), ...(projects.length ? [inArray(secrets.projectId, projects)] : [])),
          ),
          ...(projects.length ? [and(eq(secrets.scope, "project"), inArray(secrets.projectId, projects))] : []),
        ),
      ),
    )
    .orderBy(asc(secrets.name));
}
async function metadata(
  ctx: OpCtx,
  row: SecretRow,
  rows: SecretRow[] = [row],
  projectId?: string,
  runtime = false,
): Promise<SecretMetadata> {
  const candidates = rows.filter(
    (r) => r.name === row.name && (!r.projectId || r.projectId === (projectId ?? row.projectId)),
  );
  const winner = effectiveSecrets(candidates)[0] ?? row;
  const overridden = winner.id !== row.id && secretPrecedence(winner) > secretPrecedence(row);
  const canManage =
    row.scope === "personal"
      ? row.ownerUserId === ctx.userId
      : await can(ctx.db, ctx, row.scope === "organization" ? "organization.manage" : "project.admin", {
          ...(row.projectId ? { projectId: row.projectId } : {}),
        });
  const publicNames = {
    id: row.id,
    name: row.name,
    scope: row.scope,
    projectId: row.projectId,
    ownerUserId: row.ownerUserId,
    revision: row.revision,
    canManage,
    effective: !overridden,
    overriddenBy: overridden ? winner.id : null,
    precedenceNote: overridden
      ? winner.scope === "personal"
        ? "Overridden by your personal value"
        : "Overridden by the project value"
      : null,
  };
  if (runtime) return { ...publicNames, mode: row.mode, hosts: row.hosts, delivery: row.delivery };
  if (row.scope === "organization" && !canManage) return publicNames;
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    projectId: row.projectId,
    ownerUserId: row.ownerUserId,
    mode: row.mode,
    hosts: row.hosts,
    delivery: row.delivery,
    hint: row.hint,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    useCount: row.useCount,
    canManage,
    effective: !overridden,
    overriddenBy: overridden ? winner.id : null,
    precedenceNote: overridden
      ? winner.scope === "personal"
        ? "Overridden by your personal value"
        : "Overridden by the project value"
      : null,
  };
}
export const secretOps = {
  secretDeviceSummary: secretOp(contracts.secretDeviceSummary, async (ctx, input) => {
    await requireAction(ctx.db, ctx, "agent.start", { projectId: input.projectId });
    const rows = await visibleRows(ctx, input.projectId);
    return { unavailableOnDevices: effectiveSecrets(rows).filter((secret) => secret.mode === "brokered").length };
  }),
  listSecrets: secretOp(contracts.listSecrets, async (ctx, input) => {
    secretsKey();
    const workspace = input.workspaceId ? await requireOwnWorkspace(ctx.db, ctx, input.workspaceId) : null;
    const projectId = workspace?.projectId ?? input.projectId;
    const rows = await visibleRows(ctx, projectId);
    return Promise.all(rows.map((row) => metadata(ctx, row, rows, projectId, Boolean(workspace))));
  }),
  setSecret: secretOp(contracts.setSecret, async (ctx, input) => {
    secretsKey();
    await manageSecretTarget(ctx, input);
    const row = await saveSecret(ctx, input, input);
    await bumpWorkspaces(ctx, input);
    return metadata(ctx, row, await visibleRows(ctx, input.projectId), input.projectId);
  }),
  deleteSecret: secretOp(contracts.deleteSecret, async (ctx, input) => {
    secretsKey();
    const row = await visibleSecret(ctx, input.id);
    const target = { scope: row.scope, ...(row.projectId ? { projectId: row.projectId } : {}) };
    await manageSecretTarget(ctx, target);
    if (row.revision !== input.expectedRevision) throw staleRevision("Secret");
    const deleted = await ctx.db
      .delete(secrets)
      .where(and(eq(secrets.id, row.id), eq(secrets.revision, input.expectedRevision)))
      .returning();
    if (!deleted.length) throw staleRevision("Secret");
    await bumpWorkspaces(ctx, target);
    return metadata(ctx, row);
  }),
  importSecretEnv: secretOp(contracts.importSecretEnv, async (ctx, input) => {
    secretsKey();
    await manageSecretTarget(ctx, input);
    let parsed;
    try {
      parsed = parseSecretEnv(input.text);
    } catch (error) {
      throw bad(error instanceof Error ? error.message : "Invalid environment text.");
    }
    const rows = await visibleRows(ctx, input.projectId);
    return parsed.map(({ name, value }) => {
      const existing = rows.find(
        (r) => r.name === name && r.scope === input.scope && r.projectId === (input.projectId ?? null),
      );
      return {
        name,
        ...suggestSecret(name, value),
        wouldOverride: rows.some(
          (r) =>
            r.name === name &&
            secretPrecedence(r) < secretPrecedence({ scope: input.scope, projectId: input.projectId ?? null }),
        ),
        existingRevision: existing?.revision ?? null,
      };
    });
  }),
  setManySecrets: secretOp(contracts.setManySecrets, async (ctx, input) => {
    secretsKey();
    const rows = await saveSecretItems(ctx, input, input.items);
    const visible = await visibleRows(ctx, input.projectId);
    return Promise.all(rows.map((row) => metadata(ctx, row, visible, input.projectId)));
  }),
  secretUses: secretOp(contracts.secretUses, async (ctx, input) => {
    secretsKey();
    const row = await visibleSecret(ctx, input.id);
    const rows = await ctx.db
      .select({
        day: secretUses.day,
        host: secretUses.host,
        injected: secretUses.injected,
        blocked: secretUses.blocked,
        lastUsedAt: secretUses.lastUsedAt,
      })
      .from(secretUses)
      .where(
        and(
          eq(secretUses.accountId, ctx.accountId),
          eq(secretUses.secretId, row.id),
          gte(secretUses.day, new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)),
        ),
      )
      .orderBy(desc(secretUses.day));
    return rows.map((use) => ({ ...use, lastUsedAt: use.lastUsedAt?.toISOString() ?? null }));
  }),
  answerSecret: secretOp(contracts.answerSecret, answerSecret),
};
export const secretsRouter = t.router({
  deviceSummary: asQuery(secretOps.secretDeviceSummary),
  list: asQuery(secretOps.listSecrets),
  set: asMutation(secretOps.setSecret),
  delete: asMutation(secretOps.deleteSecret),
  importEnv: asMutation(secretOps.importSecretEnv),
  setMany: asMutation(secretOps.setManySecrets),
  uses: asQuery(secretOps.secretUses),
  answer: asMutation(secretOps.answerSecret),
});
