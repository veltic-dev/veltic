import { requireOrgRole, schema } from "@veltic/db";
import { notFound } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { OpCtx } from "./op.ts";

export async function isInstanceOperator(ctx: OpCtx) {
  const [owner] = await ctx.db
    .select({ id: schema.instanceSettings.id })
    .from(schema.instanceSettings)
    .where(
      and(
        eq(schema.instanceSettings.id, "instance"),
        eq(schema.instanceSettings.ownerUserId, ctx.userId),
        eq(schema.instanceSettings.accountId, ctx.accountId),
      ),
    );
  if (owner) return true;
  const [person] = await ctx.db
    .select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, ctx.userId));
  const operators = (process.env.VELTIC_OPERATOR_EMAILS ?? "")
    .split(",")
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);
  return Boolean(person && operators.includes(person.email.toLowerCase()));
}

export async function authorizeInstance(ctx: OpCtx) {
  if (!(await isInstanceOperator(ctx))) throw notFound("Instance");
  await requireOrgRole(ctx.db, ctx, ["owner"]);
}
