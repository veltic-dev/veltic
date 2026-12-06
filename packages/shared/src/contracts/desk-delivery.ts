import { z } from "zod";
import {
  chatChannelKind,
  chatCredential,
  pushSubscription,
  deskDeliveryRecord,
  deskDigestPreferences,
  deskDigestSettings,
  deskInboxEntry,
  notificationChannel,
  notificationChannelDefinition,
} from "../domain/desk-delivery.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const channelId = z.uuid();
const expectedRevision = z.number().int().nonnegative();
const queryBoolean = z.union([z.boolean(), z.stringbool({ truthy: ["true"], falsy: ["false"] })]);
export const deskDeliveryContracts = {
  // Push and chat channels.
  deskDeliveryPushKey: query({
    name: "deskDelivery.pushKey",
    path: "/desk-notifications/push-key",
    summary: "Get this instance's public Web Push key",
    scope: "account",
    input: z.object({}),
    output: z.object({ publicKey: z.string() }),
  }),
  deskDeliverySubscribePush: mutation({
    name: "deskDelivery.subscribePush",
    path: "/desk-notifications/push/subscribe",
    summary: "Subscribe this browser to private notifications",
    scope: "account",
    input: z.object({ subscription: pushSubscription, label: z.string().trim().min(1).max(100), idempotencyKey }),
    output: notificationChannel,
  }),
  // Phone web: removing a browser subscription never grants chat channel management.
  deskDeliveryUnsubscribePush: mutation({
    name: "deskDelivery.unsubscribePush",
    path: "/desk-notifications/push/:channelId/unsubscribe",
    summary: "Unsubscribe one of your browsers from private notifications",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: z.object({ deleted: z.boolean() }),
  }),
  deskDeliverySaveChat: mutation({
    name: "deskDelivery.saveChat",
    path: "/desk-notifications/chat/save",
    summary: "Save or replace an encrypted chat channel",
    scope: "account",
    input: z.object({
      channelId: channelId.optional(),
      expectedRevision: expectedRevision.optional(),
      kind: chatChannelKind,
      name: z.string().trim().min(1).max(100),
      credential: chatCredential.optional(),
      chatId: z
        .string()
        .regex(/^-?\d{1,20}$/)
        .optional(),
      projectId: z.uuid().nullable().default(null),
      details: z.boolean().default(false),
      enabled: z.boolean().default(true),
      idempotencyKey,
    }),
    output: notificationChannel,
  }),
  deskDeliveryLinkTelegram: mutation({
    name: "deskDelivery.linkTelegram",
    path: "/desk-notifications/channels/:channelId/link-telegram",
    summary: "Link a Telegram chat from one start command",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: notificationChannel,
  }),
  deskDeliveryRetryChannel: mutation({
    name: "deskDelivery.retryChannel",
    path: "/desk-notifications/channels/:channelId/retry",
    summary: "Retry failed channel deliveries",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: z.object({ retried: z.number() }),
  }),
  // Morning brief and Notifications: personal channel actions.
  deskDeliveryTestChannel: mutation({
    name: "deskDelivery.testChannel",
    path: "/desk-notifications/channels/:channelId/test",
    summary: "Send a minimal test notification to your channel",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: z.object({ status: z.number().int(), elapsedMs: z.number(), delivered: z.boolean() }),
  }),
  deskDeliveryReplaceKey: mutation({
    name: "deskDelivery.replaceKey",
    path: "/desk-notifications/channels/:channelId/replace-key",
    summary: "Replace your webhook channel and revoke its old signing key",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: notificationChannel,
  }),
  deskDeliveryChannels: query({
    name: "deskDelivery.channels",
    path: "/desk-notifications/channels",
    summary: "List your notification channels",
    scope: "account",
    input: z.object({}),
    output: z.array(notificationChannel),
  }),
  deskDeliveryCreateChannel: mutation({
    name: "deskDelivery.createChannel",
    path: "/desk-notifications/channels/create",
    summary: "Create a private notification channel",
    scope: "account",
    input: z.object({ definition: notificationChannelDefinition, idempotencyKey }),
    output: notificationChannel,
  }),
  deskDeliveryUpdateChannel: mutation({
    name: "deskDelivery.updateChannel",
    path: "/desk-notifications/channels/:channelId/update",
    summary: "Update your notification channel",
    scope: "owner",
    input: z.object({ channelId, definition: notificationChannelDefinition, expectedRevision, idempotencyKey }),
    output: notificationChannel,
  }),
  deskDeliveryDeleteChannel: mutation({
    name: "deskDelivery.deleteChannel",
    path: "/desk-notifications/channels/:channelId/delete",
    summary: "Delete your notification channel",
    scope: "owner",
    input: z.object({ channelId, expectedRevision, idempotencyKey }),
    output: z.object({ deleted: z.boolean() }),
  }),
  deskDeliveryWebhookKey: query({
    name: "deskDelivery.webhookKey",
    path: "/desk-notifications/channels/:channelId/webhook-key",
    summary: "Get your webhook verification key",
    scope: "owner",
    input: z.object({ channelId }),
    output: z.object({ key: z.string() }),
  }),
  deskDeliveryPreferences: query({
    name: "deskDelivery.preferences",
    path: "/desk-notifications/preferences",
    summary: "Read your digest and quiet hours preferences",
    scope: "account",
    input: z.object({}),
    output: deskDigestPreferences,
  }),
  deskDeliveryUpdatePreferences: mutation({
    name: "deskDelivery.updatePreferences",
    path: "/desk-notifications/preferences/update",
    summary: "Update your digest and quiet hours preferences",
    scope: "account",
    input: z.object({ settings: deskDigestSettings, expectedRevision, idempotencyKey }),
    output: deskDigestPreferences,
  }),
  deskDeliveryInbox: query({
    name: "deskDelivery.inbox",
    path: "/desk-notifications/inbox",
    summary: "Read your desk notification inbox",
    scope: "account",
    input: z.object({
      unreadOnly: queryBoolean.default(false),
      limit: z.coerce.number().int().min(1).max(100).default(50),
    }),
    output: z.array(deskInboxEntry),
  }),
  deskDeliveryReadInbox: mutation({
    name: "deskDelivery.readInbox",
    path: "/desk-notifications/inbox/:inboxId/read",
    summary: "Mark one desk notification read",
    scope: "owner",
    input: z.object({ inboxId: z.uuid(), expectedRevision, idempotencyKey }),
    output: deskInboxEntry,
  }),
  deskDeliveryDeliveries: query({
    name: "deskDelivery.deliveries",
    path: "/desk-notifications/channels/:channelId/deliveries",
    summary: "List your channel delivery attempts",
    scope: "owner",
    input: z.object({ channelId, limit: z.coerce.number().int().min(1).max(100).default(50) }),
    output: z.array(deskDeliveryRecord),
  }),
};
