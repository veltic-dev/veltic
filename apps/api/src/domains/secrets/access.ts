import {
  can,
  organizationMember,
  requireProjectRole,
  requireOrgRole,
  requireAction,
  requireOwnWorkspace,
  schema,
  secretsKey,
} from "@veltic/db";
import { id as resourceId, notFound, VelticError, type SecretScope } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";

export type SecretTarget = { scope: SecretScope; projectId?: string };
export async function manageSecretTarget(ctx: OpCtx, target: SecretTarget) {
  if (target.scope === "organization") {
    if (target.projectId) throw notFound("Secret scope");
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
  } else if (target.scope === "project") {
    if (!target.projectId) throw notFound("Project");
    await requireProjectRole(ctx.db, ctx, target.projectId, "admin");
  } else {
    if (!(await organizationMember(ctx.db, ctx))) throw notFound("Organization");
    if (target.projectId) await requireProjectRole(ctx.db, ctx, target.projectId, "viewer");
  }
}
export async function visibleSecret(ctx: OpCtx, id: string) {
  const [row] = await ctx.db
    .select()
    .from(schema.secrets)
    .where(and(eq(schema.secrets.id, id), eq(schema.secrets.accountId, ctx.accountId)));
  if (!row) throw notFound("Secret");
  if (row.scope === "personal" && row.ownerUserId !== ctx.userId) throw notFound("Secret");
  if (row.projectId) await requireProjectRole(ctx.db, ctx, row.projectId, "viewer");
  if (row.scope === "organization" && !(await can(ctx.db, ctx, "organization.read"))) throw notFound("Secret");
  return row;
}
/* This also runs on idempotent retries before the ledger returns a stored result. */
export async function authorizeSecrets(
  ctx: OpCtx,
  name: string,
  input: Record<string, unknown>,
  stored?: { projectId: string | null; scope: string },
) {
  secretsKey();
  if (name === "secrets.deviceSummary") {
    await requireAction(ctx.db, ctx, "agent.start", { projectId: String(input.projectId) });
    return;
  }
  if (name === "secrets.answer") {
    const match = /^([0-9a-f-]{36}):[1-9][0-9]*$/i.exec(String(input.questionId));
    if (!match || !resourceId.safeParse(match[1]).success) throw notFound("Secret request");
    await requireAction(ctx.db, ctx, "workspace.write", { workspaceId: match[1]! });
    if (Array.isArray(input.items)) {
      const workspace = await requireOwnWorkspace(ctx.db, ctx, match[1]!);
      if (input.projectId !== undefined && input.projectId !== workspace.projectId) throw notFound("Project");
      await manageSecretTarget(ctx, {
        scope: input.scope === "project" ? "project" : "personal",
        projectId: workspace.projectId,
      });
    }
    const [restore] = await ctx.db
      .select({ id: schema.sandboxRestores.id })
      .from(schema.sandboxRestores)
      .where(
        and(
          eq(schema.sandboxRestores.workspaceId, match[1]!),
          eq(schema.sandboxRestores.accountId, ctx.accountId),
          eq(schema.sandboxRestores.ownerUserId, ctx.userId),
          inArray(schema.sandboxRestores.status, ["pending", "running"]),
        ),
      )
      .limit(1);
    if (restore)
      throw new VelticError(
        "IN_PROGRESS",
        "Workspace restore is in progress. Wait for its result before answering this request.",
      );
    return;
  }
  if (typeof input.id === "string") {
    const [exists] = await ctx.db
      .select({ id: schema.secrets.id })
      .from(schema.secrets)
      .where(eq(schema.secrets.id, input.id));
    if (!exists && stored && name === "secrets.delete") {
      if (stored.scope === "account") await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
      if (stored.projectId)
        await requireProjectRole(ctx.db, ctx, stored.projectId, stored.scope === "project" ? "admin" : "viewer");
      return;
    }
    const row = await visibleSecret(ctx, input.id);
    if (name === "secrets.uses" && row.scope === "organization") await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    if (name === "secrets.delete")
      await manageSecretTarget(ctx, { scope: row.scope, ...(row.projectId ? { projectId: row.projectId } : {}) });
    return;
  }
  if (name === "secrets.list") {
    if (typeof input.workspaceId === "string")
      await requireAction(ctx.db, ctx, "workspace.read", { workspaceId: input.workspaceId });
    else if (typeof input.projectId === "string") await requireProjectRole(ctx.db, ctx, input.projectId, "viewer");
    return;
  }
  await manageSecretTarget(ctx, input as SecretTarget);
}
