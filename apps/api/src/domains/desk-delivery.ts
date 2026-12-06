import { randomUUID } from "node:crypto";
import { schedule, can, projectAccessCondition, schema, type Executor } from "@veltic/db";
import { notFound, staleRevision, VelticError } from "@veltic/shared";
import { and, desc, eq, isNull, or, sql } from "drizzle-orm";
import { deskDeliveryContracts as contracts } from "../../../../packages/shared/src/contracts/desk-delivery.ts";
import {
  deskDeliveries,
  deskDeliveryPreferences,
  deskInbox,
  notificationChannels,
} from "../../../../packages/db/src/schema/desk-delivery.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { visibleDeskInbox } from "./desk-delivery/outbox.ts";
import { DEFAULT_DIGEST_SETTINGS } from "./desk-delivery/time.ts";
import {
  deskWebhookKey,
  isPublicWebhookAddress,
  liveDeskWebhook,
  mockDeskWebhook,
  signDeskWebhook,
} from "./desk-delivery/webhook.ts";
import { isIP } from "node:net";
import { takeLimit } from "../signin-auth.ts";

export { enqueueDeskDeliveries, deskDeliveryJobs, reconcileDeskDeliveries } from "./desk-delivery/outbox.ts";
export { authorizeDeskDelivery } from "./desk-delivery/access.ts";
import {
  telegramChatId,
  vapidKeys,
  sealChannel,
  openChannel,
  providerUrl,
  chatRequest,
  sendExternal,
} from "./desk-delivery/providers.ts";
type Channel = typeof notificationChannels.$inferSelect;
const channelView = (row: Channel) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  enabled: row.enabled,
  config: row.config,
  projectId: row.projectId,
  details: row.details,
  secretSaved: Boolean(row.encryptedSecret),
  botName: row.botName ?? undefined,
  linked: row.kind === "telegram" ? Boolean(openChannel(row).chatId) : Boolean(row.encryptedSecret),
  revision: row.revision,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
const inboxView = (row: typeof deskInbox.$inferSelect) => ({
  id: row.id,
  deliveryId: row.deliveryId,
  deskId: row.deskId,
  runId: row.runId,
  payload: row.payload,
  readAt: row.readAt?.toISOString() ?? null,
  revision: row.revision,
  createdAt: row.createdAt.toISOString(),
});
async function ownChannel(ctx: OpCtx, id: string, expectedRevision?: number) {
  const [row] = await ctx.db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.id, id),
        eq(notificationChannels.accountId, ctx.accountId),
        eq(notificationChannels.ownerUserId, ctx.userId),
        isNull(notificationChannels.deletedAt),
      ),
    )
    .for("update");
  if (!row) throw notFound("Notification channel");
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("Notification channel");
  return row;
}
function validateWebhook(kind: string, enabled: boolean, url?: string) {
  if (kind !== "webhook" || !enabled || !url) return;
  const hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    (isIP(hostname) && !isPublicWebhookAddress(hostname))
  )
    throw new VelticError("BAD_REQUEST", "Webhook URL must be on the public internet.");
  deskWebhookKey("configuration-check");
}
async function preferences(db: Executor, accountId: string, ownerUserId: string) {
  const [row] = await db
    .select()
    .from(deskDeliveryPreferences)
    .where(and(eq(deskDeliveryPreferences.accountId, accountId), eq(deskDeliveryPreferences.ownerUserId, ownerUserId)));
  return { ...(row?.settings ?? DEFAULT_DIGEST_SETTINGS), revision: row?.revision ?? 0 };
}

export const deskDeliveryOps = {
  // Push and chat channels: credentials never enter responses or the operation result ledger.
  pushKey: op(contracts.deskDeliveryPushKey, async (ctx) => ({ publicKey: (await vapidKeys(ctx.db)).publicKey })),
  subscribePush: op(contracts.deskDeliverySubscribePush, async (ctx, input) => {
    await ctx.db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${ctx.userId}:push`}, 0))`);
    const rows = await ctx.db
      .select()
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.ownerUserId, ctx.userId),
          eq(notificationChannels.kind, "web_push"),
          isNull(notificationChannels.deletedAt),
        ),
      );
    const existing = rows.find(
      (row) =>
        row.accountId === ctx.accountId && openChannel(row).subscription?.endpoint === input.subscription.endpoint,
    );
    if (existing) {
      if (JSON.stringify(openChannel(existing).subscription) === JSON.stringify(input.subscription))
        return channelView(existing);
      const [updated] = await ctx.db
        .update(notificationChannels)
        .set({
          encryptedSecret: sealChannel(existing.id, ctx.accountId, { subscription: input.subscription }),
          revision: existing.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(notificationChannels.id, existing.id))
        .returning();
      return channelView(updated!);
    }
    if (rows.length >= 10)
      throw new VelticError("BAD_REQUEST", "You can connect up to 10 browsers. Remove one before adding another.");
    const id = randomUUID();
    const [row] = await ctx.db
      .insert(notificationChannels)
      .values({
        id,
        accountId: ctx.accountId,
        ownerUserId: ctx.userId,
        name: input.label,
        kind: "web_push",
        encryptedSecret: sealChannel(id, ctx.accountId, { subscription: input.subscription }),
      })
      .returning();
    return channelView(row!);
  }),
  // Phone web: the dedicated operation refuses every non-browser channel.
  unsubscribePush: op(contracts.deskDeliveryUnsubscribePush, async (ctx, input) => {
    const row = await ownChannel(ctx, input.channelId, input.expectedRevision);
    if (row.kind !== "web_push") throw notFound("Browser subscription");
    await ctx.db
      .update(notificationChannels)
      .set({
        enabled: false,
        deletedAt: new Date(),
        encryptedSecret: null,
        updatedAt: new Date(),
        revision: row.revision + 1,
      })
      .where(eq(notificationChannels.id, row.id));
    return { deleted: true };
  }),
  saveChat: op(contracts.deskDeliverySaveChat, async (ctx, input) => {
    const previous = input.channelId ? await ownChannel(ctx, input.channelId, input.expectedRevision) : undefined;
    if (previous && (input.expectedRevision === undefined || previous.kind !== input.kind))
      throw staleRevision("Notification channel");
    if (input.projectId && !(await can(ctx.db, ctx, "project.write", { projectId: input.projectId })))
      throw notFound("Project");
    const secret = previous ? openChannel(previous) : {};
    if (!input.credential && !secret.credential) throw new VelticError("BAD_REQUEST", "Enter a token or webhook URL.");
    const credential = input.credential ?? secret.credential!;
    let botName = previous?.botName;
    try {
      providerUrl(input.kind, credential);
      if (input.kind === "telegram" && input.credential) {
        const result = await chatRequest(providerUrl(input.kind, credential, "getMe"), {});
        const bot = result.data.result as { username?: string } | undefined;
        if (result.status !== 200 || !result.data.ok || !bot?.username || !/^[A-Za-z0-9_]+$/.test(bot.username))
          throw new Error("Bot unavailable.");
        botName = bot.username;
      }
    } catch {
      throw new VelticError("BAD_REQUEST", "Check the provider address or bot token and try again.");
    }
    const id = previous?.id ?? randomUUID();
    const values = {
      kind: input.kind,
      name: input.name,
      projectId: input.projectId,
      details: input.details,
      enabled: input.enabled,
      botName,
      encryptedSecret: sealChannel(id, ctx.accountId, {
        credential,
        chatId: input.chatId ?? (input.credential ? undefined : secret.chatId),
      }),
    };
    const [row] = previous
      ? await ctx.db
          .update(notificationChannels)
          .set({ ...values, revision: previous.revision + 1, updatedAt: new Date() })
          .where(eq(notificationChannels.id, id))
          .returning()
      : await ctx.db
          .insert(notificationChannels)
          .values({ ...values, id, accountId: ctx.accountId, ownerUserId: ctx.userId })
          .returning();
    return channelView(row!);
  }),
  linkTelegram: op(contracts.deskDeliveryLinkTelegram, async (ctx, input) => {
    const channel = await ownChannel(ctx, input.channelId, input.expectedRevision);
    const secret = openChannel(channel);
    if (channel.kind !== "telegram" || !secret.credential) throw notFound("Telegram channel");
    try {
      const chatId = await telegramChatId(secret.credential);
      const [row] = await ctx.db
        .update(notificationChannels)
        .set({
          encryptedSecret: sealChannel(channel.id, ctx.accountId, { ...secret, chatId }),
          revision: channel.revision + 1,
        })
        .where(eq(notificationChannels.id, channel.id))
        .returning();
      return channelView(row!);
    } catch {
      throw new VelticError(
        "BAD_REQUEST",
        "Send /start to your bot, then try again. If several chats started it, paste the chat id instead.",
      );
    }
  }),
  retryChannel: op(contracts.deskDeliveryRetryChannel, async (ctx, input) => {
    const channel = await ownChannel(ctx, input.channelId, input.expectedRevision);
    if (!channel.enabled) throw new VelticError("BAD_REQUEST", "Turn on the channel first.");
    const rows = await ctx.db
      .update(deskDeliveries)
      .set({
        status: "pending",
        attempts: 0,
        createdAt: new Date(),
        nextAttemptAt: new Date(),
        completedAt: null,
        lastError: null,
      })
      .where(
        and(
          eq(deskDeliveries.channelId, channel.id),
          eq(deskDeliveries.accountId, ctx.accountId),
          eq(deskDeliveries.ownerUserId, ctx.userId),
          eq(deskDeliveries.status, "failed"),
        ),
      )
      .returning();
    for (const row of rows)
      await schedule(ctx.db, { accountId: ctx.accountId, kind: "deskDelivery.send", payload: { deliveryId: row.id } });
    return { retried: rows.length };
  }),
  // Morning brief and Notifications: owner-only, revision-checked channel actions.
  replaceKey: op(contracts.deskDeliveryReplaceKey, async (ctx, input) => {
    const previous = await ownChannel(ctx, input.channelId, input.expectedRevision);
    if (previous.kind !== "webhook") throw new VelticError("BAD_REQUEST", "Choose a webhook channel.");
    await ctx.db
      .update(notificationChannels)
      .set({ enabled: false, deletedAt: new Date(), revision: previous.revision + 1 })
      .where(eq(notificationChannels.id, previous.id));
    const [row] = await ctx.db
      .insert(notificationChannels)
      .values({
        accountId: ctx.accountId,
        ownerUserId: ctx.userId,
        kind: previous.kind,
        name: previous.name,
        config: previous.config,
        enabled: previous.enabled,
      })
      .returning();
    await ctx.db
      .update(deskDeliveries)
      .set({ channelId: row!.id })
      .where(
        and(
          eq(deskDeliveries.channelId, previous.id),
          eq(deskDeliveries.accountId, ctx.accountId),
          eq(deskDeliveries.ownerUserId, ctx.userId),
          eq(deskDeliveries.status, "pending"),
        ),
      );
    return channelView(row!);
  }),
  testChannel: op(contracts.deskDeliveryTestChannel, async (ctx, input) => {
    const channel = await ownChannel(ctx, input.channelId, input.expectedRevision);
    if (!channel.enabled) throw new VelticError("BAD_REQUEST", "Save first, then send a test.");
    if (channel.kind === "email") {
      const [recipient] = await ctx.db.select().from(schema.user).where(eq(schema.user.id, ctx.userId));
      if (!recipient?.emailVerified) throw new VelticError("BAD_REQUEST", "Verify your sign-in email first.");
      await ctx.db.insert(schema.emailOutbox).values({
        accountId: ctx.accountId,
        ownerUserId: ctx.userId,
        to: recipient.email,
        subject: "Veltic test notification",
        text: "Your Veltic email notifications are connected. Open Veltic: /",
      });
      return { status: 200, elapsedMs: 0, delivered: true };
    }
    if (["web_push", "telegram", "discord", "slack_dm"].includes(channel.kind)) {
      if (channel.kind === "web_push" && !(await takeLimit(ctx.db, `push-test:${ctx.userId}`, 5, 60_000)))
        throw new VelticError("BAD_REQUEST", "You can send 5 test notifications per minute. Try again shortly.");
      try {
        const response = await sendExternal(
          ctx.db,
          channel,
          {
            kind: "answers",
            deskName: "",
            product: "",
            title: "Veltic test notification",
            severity: "p1",
            link: "/settings/personal/notifications",
          },
          `test:${channel.id}`,
          true,
          { test: true },
        );
        return { status: response.status, elapsedMs: 0, delivered: response.status >= 200 && response.status < 300 };
      } catch {
        return { status: 0, elapsedMs: 0, delivered: false };
      }
    }
    if (channel.kind !== "webhook" || !channel.config.url)
      throw new VelticError("BAD_REQUEST", "Choose Email or Webhook.");
    const body = JSON.stringify({ type: "notification.test", title: "Veltic test notification", url: "/" });
    const start = Date.now();
    try {
      const send = process.env.MODEL_MODE === "live" ? liveDeskWebhook : mockDeskWebhook;
      const response = await send({
        url: channel.config.url,
        body,
        headers: { "x-veltic-signature": signDeskWebhook(channel.id, body) },
      });
      return {
        status: response.status,
        elapsedMs: process.env.MODEL_MODE === "live" ? Date.now() - start : 0,
        delivered: response.status >= 200 && response.status < 300,
      };
    } catch {
      return { status: 0, elapsedMs: Date.now() - start, delivered: false };
    }
  }),
  channels: op(contracts.deskDeliveryChannels, async (ctx) =>
    (
      await ctx.db
        .select()
        .from(notificationChannels)
        .where(
          and(
            eq(notificationChannels.accountId, ctx.accountId),
            eq(notificationChannels.ownerUserId, ctx.userId),
            isNull(notificationChannels.deletedAt),
          ),
        )
        .orderBy(desc(notificationChannels.createdAt))
    ).map(channelView),
  ),
  createChannel: op(contracts.deskDeliveryCreateChannel, async (ctx, input) => {
    const definition = input.definition;
    if (!["email", "in_app", "webhook"].includes(definition.kind))
      throw new VelticError("BAD_REQUEST", "Use the browser or chat setup to connect this channel.");
    validateWebhook(definition.kind, definition.enabled, definition.config.url);
    const [row] = await ctx.db
      .insert(notificationChannels)
      .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, ...definition })
      .returning();
    return channelView(row!);
  }),
  updateChannel: op(contracts.deskDeliveryUpdateChannel, async (ctx, input) => {
    const previous = await ownChannel(ctx, input.channelId, input.expectedRevision);
    if (previous.kind !== input.definition.kind)
      throw new VelticError("BAD_REQUEST", "Create a new channel to change its kind.");
    if (!["email", "in_app", "webhook"].includes(previous.kind))
      throw new VelticError("BAD_REQUEST", "Use the browser or chat setup to update this channel.");
    validateWebhook(input.definition.kind, input.definition.enabled, input.definition.config.url);
    const [row] = await ctx.db
      .update(notificationChannels)
      .set({ ...input.definition, revision: previous.revision + 1, updatedAt: new Date() })
      .where(eq(notificationChannels.id, previous.id))
      .returning();
    return channelView(row!);
  }),
  deleteChannel: op(contracts.deskDeliveryDeleteChannel, async (ctx, input) => {
    const row = await ownChannel(ctx, input.channelId, input.expectedRevision);
    await ctx.db
      .update(notificationChannels)
      .set({
        enabled: false,
        deletedAt: new Date(),
        encryptedSecret: null,
        updatedAt: new Date(),
        revision: row.revision + 1,
      })
      .where(eq(notificationChannels.id, row.id));
    return { deleted: true };
  }),
  webhookKey: op(contracts.deskDeliveryWebhookKey, async (ctx, input) => {
    const channel = await ownChannel(ctx, input.channelId);
    if (channel.kind !== "webhook") throw new VelticError("BAD_REQUEST", "Choose a webhook channel.");
    return { key: deskWebhookKey(channel.id) };
  }),
  preferences: op(contracts.deskDeliveryPreferences, (ctx) => preferences(ctx.db, ctx.accountId, ctx.userId)),
  updatePreferences: op(contracts.deskDeliveryUpdatePreferences, async (ctx, input) => {
    await ctx.db
      .insert(deskDeliveryPreferences)
      .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, settings: DEFAULT_DIGEST_SETTINGS })
      .onConflictDoNothing();
    const [previous] = await ctx.db
      .select()
      .from(deskDeliveryPreferences)
      .where(
        and(eq(deskDeliveryPreferences.accountId, ctx.accountId), eq(deskDeliveryPreferences.ownerUserId, ctx.userId)),
      )
      .for("update");
    if (previous!.revision !== input.expectedRevision) throw staleRevision("Delivery preferences");
    await ctx.db
      .update(deskDeliveryPreferences)
      .set({ settings: input.settings, revision: previous!.revision + 1, updatedAt: new Date() })
      .where(eq(deskDeliveryPreferences.id, previous!.id));
    return { ...input.settings, revision: previous!.revision + 1 };
  }),
  inbox: op(contracts.deskDeliveryInbox, async (ctx, input) =>
    (await visibleDeskInbox(ctx.db, ctx.accountId, ctx.userId, input.unreadOnly, input.limit)).map(inboxView),
  ),
  readInbox: op(contracts.deskDeliveryReadInbox, async (ctx, input) => {
    const [entry] = await ctx.db
      .select()
      .from(deskInbox)
      .where(
        and(
          eq(deskInbox.id, input.inboxId),
          eq(deskInbox.accountId, ctx.accountId),
          eq(deskInbox.ownerUserId, ctx.userId),
        ),
      )
      .for("update");
    if (!entry || (entry.projectId && !(await can(ctx.db, ctx, "project.read", { projectId: entry.projectId }))))
      throw notFound("Notification");
    if (entry.revision !== input.expectedRevision) throw staleRevision("Notification");
    const [row] = await ctx.db
      .update(deskInbox)
      .set({ readAt: new Date(), revision: entry.revision + 1 })
      .where(eq(deskInbox.id, entry.id))
      .returning();
    return inboxView(row!);
  }),
  deliveries: op(contracts.deskDeliveryDeliveries, async (ctx, input) => {
    await ownChannel(ctx, input.channelId);
    const rows = await ctx.db
      .select()
      .from(deskDeliveries)
      .where(
        and(
          eq(deskDeliveries.channelId, input.channelId),
          eq(deskDeliveries.accountId, ctx.accountId),
          eq(deskDeliveries.ownerUserId, ctx.userId),
          or(isNull(deskDeliveries.projectId), projectAccessCondition(ctx, deskDeliveries.projectId)),
        ),
      )
      .orderBy(desc(deskDeliveries.createdAt))
      .limit(input.limit);
    const visible = [];
    for (const row of rows) {
      visible.push({
        id: row.id,
        deskId: row.deskId,
        runId: row.runId,
        channelId: row.channelId,
        payload: row.payload,
        status: row.status,
        attempts: row.attempts,
        lastError: row.lastError,
        nextAttemptAt: row.nextAttemptAt.toISOString(),
        completedAt: row.completedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      });
    }
    return visible;
  }),
};

export const deskDeliveryRouter = t.router({
  // Push and chat channels.
  pushKey: asQuery(deskDeliveryOps.pushKey),
  subscribePush: asMutation(deskDeliveryOps.subscribePush),
  unsubscribePush: asMutation(deskDeliveryOps.unsubscribePush),
  saveChat: asMutation(deskDeliveryOps.saveChat),
  linkTelegram: asMutation(deskDeliveryOps.linkTelegram),
  retryChannel: asMutation(deskDeliveryOps.retryChannel),
  // Morning brief and Notifications.
  replaceKey: asMutation(deskDeliveryOps.replaceKey),
  testChannel: asMutation(deskDeliveryOps.testChannel),
  channels: asQuery(deskDeliveryOps.channels),
  createChannel: asMutation(deskDeliveryOps.createChannel),
  updateChannel: asMutation(deskDeliveryOps.updateChannel),
  deleteChannel: asMutation(deskDeliveryOps.deleteChannel),
  webhookKey: asQuery(deskDeliveryOps.webhookKey),
  preferences: asQuery(deskDeliveryOps.preferences),
  updatePreferences: asMutation(deskDeliveryOps.updatePreferences),
  inbox: asQuery(deskDeliveryOps.inbox),
  readInbox: asMutation(deskDeliveryOps.readInbox),
  deliveries: asQuery(deskDeliveryOps.deliveries),
});
