import { request } from "node:https";
import { Agent } from "node:https";
import webpush from "web-push";
import { createHash } from "node:crypto";
import { decryptSecret, encryptSecret, type Executor } from "@veltic/db";
import { eq } from "drizzle-orm";
import { webPushConfig, notificationChannels } from "../../../../../packages/db/src/schema/desk-delivery.ts";
import { pushSubscription, type DeskDeliveryPayload } from "@veltic/shared";
import { publicWebhookTarget } from "./webhook.ts";

const instanceBinding = { accountId: "instance", id: "web-push-vapid-v1" };
export async function vapidKeys(db: Executor) {
  const subject = process.env.WEB_PUSH_SUBJECT ?? process.env.WEB_ORIGIN ?? "http://localhost:5180";
  if (process.env.WEB_PUSH_PUBLIC_KEY || process.env.WEB_PUSH_PRIVATE_KEY) {
    if (!process.env.WEB_PUSH_PUBLIC_KEY || !process.env.WEB_PUSH_PRIVATE_KEY)
      throw new Error("Configure both Web Push keys.");
    return { publicKey: process.env.WEB_PUSH_PUBLIC_KEY, privateKey: process.env.WEB_PUSH_PRIVATE_KEY, subject };
  }
  let [row] = await db.select().from(webPushConfig).where(eq(webPushConfig.id, instanceBinding.id));
  if (!row) {
    await db
      .insert(webPushConfig)
      .values({
        id: instanceBinding.id,
        encryptedKeys: encryptSecret(JSON.stringify(webpush.generateVAPIDKeys()), instanceBinding),
      })
      .onConflictDoNothing();
    [row] = await db.select().from(webPushConfig).where(eq(webPushConfig.id, instanceBinding.id));
  }
  const keys = JSON.parse(decryptSecret({ ...row!.encryptedKeys, ...instanceBinding })) as {
    publicKey: string;
    privateKey: string;
  };
  return { ...keys, subject };
}
export type Channel = typeof notificationChannels.$inferSelect;
export type ChannelSecret = { credential?: string; chatId?: string; subscription?: webpush.PushSubscription };
export const sealChannel = (id: string, accountId: string, value: ChannelSecret) =>
  encryptSecret(JSON.stringify(value), { id, accountId });
export const openChannel = (channel: Channel): ChannelSecret =>
  channel.encryptedSecret
    ? JSON.parse(decryptSecret({ ...channel.encryptedSecret, id: channel.id, accountId: channel.accountId }))
    : {};

export function providerUrl(kind: string, credential: string, method = "sendMessage") {
  const url = new URL(kind === "telegram" ? `https://api.telegram.org/bot${credential}/${method}` : credential);
  const hosts =
    kind === "telegram"
      ? ["api.telegram.org"]
      : kind === "discord"
        ? ["discord.com", "discordapp.com"]
        : kind === "slack_dm"
          ? ["hooks.slack.com"]
          : [];
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    !hosts.includes(url.hostname)
  )
    throw new Error("Use the provider's HTTPS address.");
  if (kind === "telegram" && !/^\d+:[A-Za-z0-9_-]{20,}$/.test(credential))
    throw new Error("Use a bot token from BotFather.");
  if (kind === "discord" && !/^\/api(?:\/v\d+)?\/webhooks\/\d+\/[A-Za-z0-9._-]+$/.test(url.pathname))
    throw new Error("Use a Discord incoming webhook URL.");
  if (kind === "slack_dm" && !/^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9]+$/.test(url.pathname))
    throw new Error("Use a Slack incoming webhook URL.");
  return url.href;
}
export function shortNotification(payload: DeskDeliveryPayload) {
  switch (payload.kind ?? "finding") {
    case "answers":
      return "An agent needs your answer";
    case "blockers":
      return "An agent needs your attention";
    case "reviews":
      return "A review is ready";
    case "brief":
      return "Your Morning brief is ready";
    case "completion":
      return "An agent finished work";
    default:
      return "A desk needs your attention";
  }
}
export const escapeMarkdownV2 = (value: string) => value.replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, "\\$1");
export function chatPayload(
  kind: string,
  payload: DeskDeliveryPayload,
  url: string,
  details: boolean,
  chatId?: string,
  test = false,
) {
  const title = test ? "Veltic test notification" : shortNotification(payload);
  const body = details ? [payload.product, payload.deskName, payload.title].filter(Boolean).join(" · ") : title;
  if (kind === "telegram")
    return {
      chat_id: chatId,
      text: escapeMarkdownV2(body.slice(0, 3000)),
      parse_mode: "MarkdownV2",
      reply_markup: { inline_keyboard: [[{ text: "Open in Veltic", url }]] },
    };
  if (kind === "discord")
    return { allowed_mentions: { parse: [] }, embeds: [{ title, description: body.slice(0, 3500), url }] };
  return {
    text: title,
    blocks: [
      { type: "section", text: { type: "plain_text", text: body.slice(0, 2500) } },
      { type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Open in Veltic" }, url }] },
    ],
  };
}
export async function providerRequest(
  url: string,
  body: object,
): Promise<{ status: number; data: Record<string, unknown> }> {
  const target = await publicWebhookTarget(url);
  return new Promise((resolve, reject) => {
    const encoded = JSON.stringify(body);
    const req = request(
      target.url,
      {
        method: "POST",
        timeout: 10_000,
        lookup: (_h, _o, done) => done(null, target.target.address, target.target.family),
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(encoded) },
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 256_000) response.destroy(new Error("Provider response too large."));
          else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => {
          let data = {};
          try {
            data = JSON.parse(Buffer.concat(chunks).toString());
          } catch {
            /* Slack returns plain text. */
          }
          resolve({ status: response.statusCode ?? 0, data });
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Provider timed out.")));
    req.on("error", reject);
    req.end(encoded);
  });
}
export type ProviderRequest = typeof providerRequest;
export const chatRequest: ProviderRequest = async (url, body) => {
  if (process.env.MODEL_MODE !== "live")
    return {
      status: 200,
      data: url.endsWith("/getMe")
        ? { ok: true, result: { username: "veltic_test_bot" } }
        : url.endsWith("/getUpdates")
          ? { ok: true, result: [] }
          : { ok: true },
    };
  return providerRequest(url, body);
};
export async function sendExternal(
  db: Executor,
  channel: Channel,
  payload: DeskDeliveryPayload,
  itemId: string,
  hideDetails: boolean,
  options: {
    request?: ProviderRequest;
    push?: typeof webpush.sendNotification;
    resolve?: Parameters<typeof publicWebhookTarget>[1];
    test?: boolean;
  } = {},
) {
  const secret = openChannel(channel);
  const url = new URL(payload.link, process.env.WEB_ORIGIN ?? "http://localhost:5180").href;
  if (channel.kind === "web_push") {
    if (!secret.subscription) throw new Error("Browser subscription unavailable.");
    pushSubscription.parse(secret.subscription);
    if (process.env.MODEL_MODE !== "live" && !options.push) return { status: 201 };
    const { target } = await publicWebhookTarget(secret.subscription.endpoint, options.resolve);
    const agent = new Agent({ lookup: (_h, _o, done) => done(null, target.address, target.family) });
    try {
      const result = await (options.push ?? webpush.sendNotification)(
        secret.subscription,
        JSON.stringify({
          title: options.test ? "Veltic test notification" : hideDetails ? "Veltic" : shortNotification(payload),
          body: options.test
            ? "Your notifications are connected."
            : hideDetails
              ? shortNotification(payload)
              : [payload.product, payload.title].filter(Boolean).join(" · "),
          tag: itemId,
          url,
        }),
        {
          vapidDetails: await vapidKeys(db),
          TTL: 3600,
          urgency: payload.severity === "p0" ? "high" : "normal",
          topic: createHash("sha256").update(itemId).digest("base64url").slice(0, 32),
          contentEncoding: "aes128gcm",
          timeout: 10_000,
          agent,
        },
      );
      return { status: result.statusCode };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // oxlint-disable-next-line preserve-caught-error -- Provider exceptions may contain credentials and response bodies.
      if (status !== 404 && status !== 410) throw new Error("Web Push delivery failed.");
      await db
        .update(notificationChannels)
        .set({ enabled: false, deletedAt: new Date(), encryptedSecret: null, revision: channel.revision + 1 })
        .where(eq(notificationChannels.id, channel.id));
      return { status };
    } finally {
      agent.destroy();
    }
  }
  if (!secret.credential || (channel.kind === "telegram" && !secret.chatId)) throw new Error("Chat is not linked.");
  const response = await (options.request ?? chatRequest)(
    providerUrl(channel.kind, secret.credential),
    chatPayload(channel.kind, payload, url, channel.details, secret.chatId, options.test),
  );
  if (response.data.ok === false) return { status: 400 };
  return response;
}

export async function telegramChatId(credential: string, send: ProviderRequest = chatRequest) {
  const response = await send(providerUrl("telegram", credential, "getUpdates"), {
    limit: 100,
    timeout: 0,
    allowed_updates: ["message"],
  });
  const updates = response.data.result as Array<{ message?: { text?: string; chat?: { id?: number } } }> | undefined;
  const chats = [
    ...new Set(
      (updates ?? [])
        .filter((update) => update.message?.text === "/start")
        .map((update) => update.message?.chat?.id)
        .filter((id): id is number => Number.isSafeInteger(id)),
    ),
  ];
  if (response.status !== 200 || !response.data.ok || chats.length !== 1)
    throw new Error("Send /start or provide an explicit chat id.");
  return String(chats[0]);
}
