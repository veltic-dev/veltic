import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { deskDeliveries, deskInbox, notificationChannels } from "../../../../packages/db/src/schema/desk-delivery.ts";
import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const deskDeliveryFixtures: Fixtures = async ({ db, ids }) => {
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, ids.ferryman));
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, project!.accountId));
  const accountId = account!.id,
    ownerUserId = account!.ownerUserId;
  const [channel] = await db
    .insert(notificationChannels)
    .values({
      accountId,
      ownerUserId,
      name: "Private webhook",
      kind: "webhook",
      config: { url: "https://example.com/desk" },
    })
    .returning();
  const deskId = randomUUID(),
    runId = randomUUID();
  const payload = {
    deskName: "Security desk",
    product: "Ferryman",
    title: "Dependency update",
    severity: "p1" as const,
    link: "/desks",
  };
  const [delivery] = await db
    .insert(deskDeliveries)
    .values({
      accountId,
      ownerUserId,
      channelId: channel!.id,
      deskId,
      runId,
      itemId: "privacy-item",
      projectId: ids.ferryman,
      payload,
    })
    .returning();
  const [inbox] = await db
    .insert(deskInbox)
    .values({ accountId, ownerUserId, deliveryId: delivery!.id, deskId, runId, projectId: ids.ferryman, payload })
    .returning();
  const definition = {
    kind: "webhook",
    name: "Private webhook",
    enabled: true,
    config: { url: "https://example.com/desk" },
  };
  return {
    // Push and chat channels.
    "deskDelivery.pushKey": {},
    "deskDelivery.subscribePush": {
      subscription: {
        endpoint: "https://fcm.googleapis.com/push",
        keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
      },
      label: "Test browser",
      idempotencyKey: key(),
    },
    "deskDelivery.unsubscribePush": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.saveChat": {
      kind: "telegram",
      name: "Telegram",
      credential: "123456789:abcdefghijklmnopqrstuvwxyz123456789",
      projectId: ids.ferryman,
      enabled: true,
      details: false,
      idempotencyKey: key(),
    },
    "deskDelivery.linkTelegram": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.retryChannel": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    // Morning brief and Notifications.
    "deskDelivery.replaceKey": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.testChannel": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.channels": {},
    "deskDelivery.createChannel": { definition, idempotencyKey: key() },
    "deskDelivery.updateChannel": { channelId: channel!.id, definition, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.deleteChannel": { channelId: channel!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.webhookKey": { channelId: channel!.id },
    "deskDelivery.preferences": {},
    "deskDelivery.updatePreferences": {
      settings: { timeZone: "UTC", digestTime: "07:00", quietHours: null },
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "deskDelivery.inbox": { unreadOnly: false, limit: 50 },
    "deskDelivery.readInbox": { inboxId: inbox!.id, expectedRevision: 0, idempotencyKey: key() },
    "deskDelivery.deliveries": { channelId: channel!.id, limit: 50 },
  };
};
