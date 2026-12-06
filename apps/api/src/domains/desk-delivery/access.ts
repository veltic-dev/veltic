import { can, schema } from "@veltic/db";
import { notFound } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { deskInbox, notificationChannels } from "../../../../../packages/db/src/schema/desk-delivery.ts";

export async function authorizeDeskDelivery(ctx: OpCtx, _name: string, input: Record<string, unknown>) {
  if (typeof input.channelId === "string") {
    const [channel] = await ctx.db
      .select()
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.id, input.channelId),
          eq(notificationChannels.accountId, ctx.accountId),
          eq(notificationChannels.ownerUserId, ctx.userId),
        ),
      );
    if (!channel) throw notFound("Notification channel");
  }
  if (typeof input.inboxId === "string") {
    const [entry] = await ctx.db
      .select()
      .from(deskInbox)
      .where(
        and(
          eq(deskInbox.id, input.inboxId),
          eq(deskInbox.accountId, ctx.accountId),
          eq(deskInbox.ownerUserId, ctx.userId),
        ),
      );
    if (!entry || (entry.projectId && !(await can(ctx.db, ctx, "project.read", { projectId: entry.projectId }))))
      throw notFound("Notification");
  }
  const [member] = await ctx.db
    .select({ id: schema.accountMembers.userId })
    .from(schema.accountMembers)
    .where(and(eq(schema.accountMembers.accountId, ctx.accountId), eq(schema.accountMembers.userId, ctx.userId)));
  if (!member) throw notFound("Organization");
}
