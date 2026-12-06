import { encryptSecret, schema } from "@veltic/db";
import { secretBindingIssue, staleRevision, VelticError, type ContractInput, type contracts } from "@veltic/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { OpCtx } from "../../op.ts";
import { manageSecretTarget, type SecretTarget } from "./access.ts";

const { secrets, agentWorkspaces } = schema;
const bad = (message: string) => new VelticError("BAD_REQUEST", message);
export async function bumpWorkspaces(ctx: OpCtx, target: SecretTarget) {
  await ctx.db
    .update(agentWorkspaces)
    .set({ secretsVersion: sql`${agentWorkspaces.secretsVersion} + 1` })
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        ...(target.projectId ? [eq(agentWorkspaces.projectId, target.projectId)] : []),
        ...(target.scope === "personal" ? [eq(agentWorkspaces.ownerUserId, ctx.userId)] : []),
      ),
    );
}
export type SecretItem = ContractInput<typeof contracts.setManySecrets>["items"][number];
export async function saveSecret(ctx: OpCtx, target: SecretTarget, input: SecretItem) {
  if (input.delivery) {
    if (!target.projectId || !input.delivery.repo) throw bad("File delivery needs a project and repository.");
    if (input.delivery.path === ".env.local")
      throw bad("Use environment delivery for .env.local; file delivery writes the exact secret value.");
    const [repository] = await ctx.db
      .select({ id: schema.repositories.id })
      .from(schema.repositories)
      .where(
        and(
          eq(schema.repositories.accountId, ctx.accountId),
          eq(schema.repositories.projectId, target.projectId),
          eq(schema.repositories.slug, input.delivery.repo),
        ),
      )
      .limit(1);
    if (!repository) throw bad("Select a repository in this project for file delivery.");
  }
  if (input.mode === "brokered" && input.value === "")
    throw bad("Brokered credentials cannot be empty. Use app mode for empty configuration values.");
  const issue = secretBindingIssue(input.mode, input.hosts);
  if (issue) throw bad(issue);
  /* Serialize same-scope creates too, so concurrent first writes cannot silently win. */
  const lock = `${ctx.accountId}:${target.scope}:${target.projectId ?? ""}:${target.scope === "personal" ? ctx.userId : ""}:${input.name}`;
  await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
  const [existing] = await ctx.db
    .select()
    .from(secrets)
    .where(
      and(
        eq(secrets.accountId, ctx.accountId),
        eq(secrets.scope, target.scope),
        eq(secrets.name, input.name),
        target.projectId ? eq(secrets.projectId, target.projectId) : isNull(secrets.projectId),
        target.scope === "personal" ? eq(secrets.ownerUserId, ctx.userId) : isNull(secrets.ownerUserId),
      ),
    )
    .for("update");
  if (existing && input.expectedRevision !== existing.revision) throw staleRevision("Secret");
  if (!existing && input.expectedRevision !== undefined) throw staleRevision("Secret");
  if (!existing && input.value === undefined) throw bad("Provide a value when creating a secret.");
  const id = existing?.id ?? randomUUID();
  const encrypted =
    !existing || input.value === undefined ? {} : encryptSecret(input.value, { id, accountId: ctx.accountId });
  const common = {
    ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    mode: input.mode,
    hosts: [...new Set(input.hosts)],
    updatedBy: ctx.userId,
    ...encrypted,
    ...(input.value === undefined ? {} : { hint: input.value.length >= 16 ? input.value.slice(-4) : null }),
  };
  if (existing) {
    const [row] = await ctx.db
      .update(secrets)
      .set({ ...common, revision: existing.revision + 1, updatedAt: new Date() })
      .where(eq(secrets.id, id))
      .returning();
    return row!;
  }
  const [row] = await ctx.db
    .insert(secrets)
    .values({
      id,
      accountId: ctx.accountId,
      scope: target.scope,
      projectId: target.projectId ?? null,
      ownerUserId: target.scope === "personal" ? ctx.userId : null,
      name: input.name,
      createdBy: ctx.userId,
      ...common,
      ...encryptSecret(input.value!, { id, accountId: ctx.accountId }),
    })
    .returning();
  return row!;
}

export async function saveSecretItems(ctx: OpCtx, target: SecretTarget, items: SecretItem[]) {
  await manageSecretTarget(ctx, target);
  if (new Set(items.map((item) => item.name)).size !== items.length)
    throw bad("Each imported secret name must be unique.");
  const rows = [];
  for (const item of [...items].sort((a, b) => a.name.localeCompare(b.name)))
    rows.push(await saveSecret(ctx, target, item));
  if (rows.length) await bumpWorkspaces(ctx, target);
  return rows;
}
