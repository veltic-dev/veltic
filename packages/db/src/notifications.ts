import { and, eq, isNull } from "drizzle-orm";
import type { DeskDeliveryPayload, DeskDigestSettings } from "@veltic/shared";
import type { Executor } from "./client.ts";
import { notificationChannels, deskDeliveryPreferences, deskDeliveries } from "./schema/desk-delivery.ts";
import { can } from "./authz.ts";
import { schedule } from "./jobs.ts";

export function notificationChoice(
  settings: DeskDigestSettings | undefined,
  kind: NonNullable<DeskDeliveryPayload["kind"]>,
  channel: string,
) {
  const choices = settings?.kinds?.[kind];
  const explicit = choices?.[channel as keyof NonNullable<typeof choices>];
  return (
    explicit ??
    (channel === "web_push"
      ? ["answers", "blockers", "reviews"].includes(kind)
      : ["in_app", "email", "webhook"].includes(channel) && (channel === "in_app" || kind !== "completion"))
  );
}
export async function enqueueNotification(
  db: Executor,
  input: { accountId: string; ownerUserId: string; projectId?: string; itemId: string; payload: DeskDeliveryPayload },
) {
  const auth = { accountId: input.accountId, userId: input.ownerUserId };
  if (
    !(await can(db, auth, "account.read")) ||
    (input.projectId && !(await can(db, auth, "project.read", { projectId: input.projectId })))
  )
    return;
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.accountId, input.accountId),
        eq(notificationChannels.ownerUserId, input.ownerUserId),
        eq(notificationChannels.enabled, true),
        isNull(notificationChannels.deletedAt),
      ),
    );
  const [preferences] = await db
    .select()
    .from(deskDeliveryPreferences)
    .where(
      and(
        eq(deskDeliveryPreferences.accountId, input.accountId),
        eq(deskDeliveryPreferences.ownerUserId, input.ownerUserId),
      ),
    );
  for (const channel of channels) {
    if (
      channel.kind === "in_app" ||
      (channel.projectId && (!input.payload.shared || channel.projectId !== input.projectId))
    )
      continue;
    if (!notificationChoice(preferences?.settings, input.payload.kind ?? "finding", channel.kind)) continue;
    const nextAttemptAt = new Date(Date.now() + (input.payload.kind === "answers" ? 30_000 : 0));
    const [delivery] = await db
      .insert(deskDeliveries)
      .values({ ...input, channelId: channel.id, dedupeKey: input.itemId, nextAttemptAt })
      .onConflictDoNothing()
      .returning();
    if (!delivery) continue;
    await schedule(db, {
      accountId: input.accountId,
      kind: "deskDelivery.send",
      payload: { deliveryId: delivery.id },
      runAt: nextAttemptAt,
    });
  }
}
