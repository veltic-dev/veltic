import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createECDH, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import webpush from "web-push";
import { enqueueNotification, notificationChoice, schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";
import {
  telegramChatId,
  chatPayload,
  escapeMarkdownV2,
  openChannel,
  providerUrl,
  sendExternal,
  shortNotification,
  vapidKeys,
} from "../src/domains/desk-delivery/providers.ts";
import { publicWebhookTarget } from "../src/domains/desk-delivery/webhook.ts";
import { processDeskDelivery } from "../src/domains/desk-delivery/outbox.ts";
import { pushSubscription, type WorkspaceBody, type DeskDeliveryPayload } from "@veltic/shared";

const require = createRequire(import.meta.url);
const ece = createRequire(require.resolve("web-push"))("http_ece") as {
  encrypt: (body: Buffer, options: object) => Buffer;
  decrypt: (body: Buffer, options: object) => Buffer;
};
const userKey = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const subscription = {
  endpoint: "https://fcm.googleapis.com/subscription-secret",
  keys: { p256dh: userKey, auth: "BTBZMqHH6r4Tts7J_aSIgg" },
};
const payload: DeskDeliveryPayload = {
  kind: "answers",
  product: "Private project",
  deskName: "Private desk",
  title: "Private question title",
  severity: "p1",
  link: "/agents/00000000-0000-4000-8000-000000000001?question=4#question-4",
};

it("allows only known browser push-service hosts, including bounded Apple and Windows subdomains", () => {
  for (const host of [
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "device.push.apple.com",
    "web.push.apple.com",
    "wns.notify.windows.com",
  ])
    expect(pushSubscription.safeParse({ ...subscription, endpoint: `https://${host}/test` }).success, host).toBe(true);
  for (const host of [
    "push.example.com",
    "fcm.googleapis.com.evil.test",
    "evilpush.apple.com",
    "push.apple.com.evil.test",
    "notify.windows.com.evil.test",
    "127.0.0.1",
  ])
    expect(pushSubscription.safeParse({ ...subscription, endpoint: `https://${host}/test` }).success, host).toBe(false);
});

it("matches RFC 8291 section 5 encryption and decrypts web-push output", () => {
  const sender = createECDH("prime256v1");
  sender.setPrivateKey(Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"));
  const plaintext = Buffer.from("When I grow up, I want to be a watermelon");
  const ciphertext = ece.encrypt(plaintext, {
    version: "aes128gcm",
    dh: userKey,
    privateKey: sender,
    authSecret: subscription.keys.auth,
    salt: "DGv6ra1nlYgDCS1FRnbzlw",
    rs: 4096,
  });
  expect(ciphertext.toString("base64url")).toBe(
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
  const receiver = createECDH("prime256v1");
  receiver.setPrivateKey(Buffer.from("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94", "base64url"));
  const result = webpush.encrypt(userKey, subscription.keys.auth, plaintext, "aes128gcm");
  expect(
    ece.decrypt(result.cipherText, { version: "aes128gcm", privateKey: receiver, authSecret: subscription.keys.auth }),
  ).toEqual(plaintext);
});

it("builds provider payloads with escaping, no mentions, short defaults and exact links", () => {
  expect(escapeMarkdownV2("_*[]()~`>#+-=|{}.!\\")).toBe("\\_\\*\\[\\]\\(\\)\\~\\`\\>\\#\\+\\-\\=\\|\\{\\}\\.\\!\\\\");
  const url = "https://veltic.dev/agents/one?question=4#question-4";
  for (const kind of ["telegram", "discord", "slack_dm"]) {
    const short = chatPayload(kind, payload, url, false, "123");
    expect(JSON.stringify(short)).toContain(url);
    expect(JSON.stringify(short)).not.toContain("Private");
    expect(JSON.stringify(chatPayload(kind, payload, url, true, "123"))).toContain("Private");
  }
  expect(chatPayload("discord", payload, url, false)).toMatchObject({ allowed_mentions: { parse: [] } });
  expect(shortNotification(payload)).toBe("An agent needs your answer");
  expect(notificationChoice(undefined, "answers", "web_push")).toBe(true);
  expect(notificationChoice(undefined, "reviews", "web_push")).toBe(true);
  expect(notificationChoice(undefined, "finding", "web_push")).toBe(false);
  expect(notificationChoice(undefined, "answers", "telegram")).toBe(false);
});

it("rejects provider lookalikes, other paths, redirects and private DNS", async () => {
  for (const [kind, value] of [
    ["discord", "http://discord.com/api/webhooks/123/token"],
    ["discord", "https://discord.com.evil.test/api/webhooks/123/token"],
    ["discord", "https://discord.com@evil.test/api/webhooks/123/token"],
    ["discord", "https://discord.com/api/webhooks/123/token?next=evil"],
    ["slack_dm", "https://hooks.slack.com.evil.test/services/T/B/token"],
    ["slack_dm", "https://hooks.slack.com/anything"],
    ["telegram", "bad/token"],
  ])
    expect(() => providerUrl(kind!, value!)).toThrow(/Use/);
  expect(providerUrl("discord", "https://discordapp.com/api/webhooks/123/token")).toContain("discordapp.com");
  const resolve = async () => [{ address: "127.0.0.1", family: 4 }];
  await expect(
    publicWebhookTarget(providerUrl("slack_dm", "https://hooks.slack.com/services/T/B/token"), resolve),
  ).rejects.toThrow("public internet");
});

it("service worker replaces per-item notifications and opens exact authorized app paths", async () => {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: unknown[] = [],
    opened: string[] = [],
    focused: string[] = [];
  const self = {
    location: { origin: "https://veltic.dev" },
    addEventListener: (kind: string, handler: (event: unknown) => void) => {
      handlers[kind] = handler;
    },
    registration: {
      showNotification: async (title: string, data: object) => {
        shown.push({ title, ...data });
      },
    },
    clients: {
      matchAll: async () => [
        {
          url: "https://veltic.dev/projects/one?task=two",
          focus: async () => {
            focused.push("review");
          },
        },
      ],
      openWindow: async (url: string) => {
        opened.push(url);
      },
    },
  };
  runInNewContext(await readFile(new URL("../../web/public/sw.js", import.meta.url), "utf8"), { self, URL });
  let pending = Promise.resolve();
  handlers.push!({
    data: { json: () => ({ title: "Veltic", body: shortNotification(payload), tag: "question:4", url: payload.link }) },
    waitUntil: (promise: Promise<void>) => {
      pending = promise;
    },
  });
  await pending;
  expect(shown).toEqual([
    {
      title: "Veltic",
      body: "An agent needs your answer",
      tag: "question:4",
      data: { url: `https://veltic.dev${payload.link}` },
      icon: "/icons/icon-192.png",
      badge: "/icons/badge-96.png",
    },
  ]);
  for (const url of [
    payload.link,
    "/projects/one?task=two",
    "/desks/one/briefs/two",
    "https://evil.test",
    "javascript:alert(1)",
  ]) {
    handlers.notificationclick!({
      notification: { data: { url }, close() {} },
      waitUntil: (promise: Promise<void>) => {
        pending = promise;
      },
    });
    await pending;
  }
  expect(focused).toEqual(["review"]);
  expect(opened).toEqual([
    `https://veltic.dev${payload.link}`,
    "https://veltic.dev/desks/one/briefs/two",
    "https://veltic.dev/",
    "https://veltic.dev/",
  ]);
});

let ctx: Awaited<ReturnType<typeof startApp>>, pawel: Session, sarah: Session;
let accountId: string, ownerUserId: string, projectId: string, workspaceId: string;
beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  sarah = await signIn(ctx.app, "sarah");
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerUserId = account!.ownerUserId;
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.ownerUserId, ownerUserId));
  projectId = workspace!.projectId;
  workspaceId = workspace!.id;
});
afterAll(() => ctx?.stop());
const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `deskDelivery.${name}`, { ...input, idempotencyKey: key() });
const read = (name: string, input = {}, session = pawel) =>
  trpc(ctx.app, session, "query", `deskDelivery.${name}`, input);

it("caps browser subscriptions at ten per user and push test sends at five per minute", async () => {
  const responses = await Promise.all(
    Array.from({ length: 11 }, (_, index) =>
      call(
        "subscribePush",
        {
          subscription: { ...subscription, endpoint: `https://fcm.googleapis.com/limit-test-${index}` },
          label: `Browser ${index}`,
        },
        sarah,
      ),
    ),
  );
  expect(responses.filter((response) => response.status === 200)).toHaveLength(10);
  expect(responses.filter((response) => response.code === "BAD_REQUEST")).toHaveLength(1);
  const index = responses.findIndex((response) => response.status === 200);
  const channel = responses[index]!.data;
  expect(
    (
      await call(
        "subscribePush",
        {
          subscription: { ...subscription, endpoint: `https://fcm.googleapis.com/limit-test-${index}` },
          label: "Same browser",
        },
        sarah,
      )
    ).data.id,
  ).toBe(channel.id);
  for (let count = 0; count < 5; count++)
    expect(
      (await call("testChannel", { channelId: channel.id, expectedRevision: channel.revision }, sarah)).data.delivered,
    ).toBe(true);
  expect((await call("testChannel", { channelId: channel.id, expectedRevision: channel.revision }, sarah)).code).toBe(
    "BAD_REQUEST",
  );
});

describe("durable private push and chats", () => {
  it("generates one encrypted VAPID identity and keeps private keys out of responses", async () => {
    const [first, second] = await Promise.all([vapidKeys(ctx.db), vapidKeys(ctx.db)]);
    expect(first).toEqual(second);
    const response = await read("pushKey");
    expect(response.data).toEqual({ publicKey: first.publicKey });
    const rows = await ctx.db.select().from(schema.webPushConfig);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(first.privateKey);
  });
  it("creates one subscription per user/device, supports send test, and revision-checks remove", async () => {
    const input = { subscription, label: "This browser" };
    const response = await call("subscribePush", input);
    expect(response.status, response.message).toBe(200);
    expect((await call("subscribePush", input)).data.id).toBe(response.data.id);
    expect(JSON.stringify(response.data)).not.toMatch(/subscription-secret|p256dh|ciphertext|BTBZM/);
    expect((await call("testChannel", { channelId: response.data.id, expectedRevision: 0 })).data.delivered).toBe(true);
    expect((await call("deleteChannel", { channelId: response.data.id, expectedRevision: 0 }, sarah)).code).toBe(
      "NOT_FOUND",
    );
    expect((await call("deleteChannel", { channelId: response.data.id, expectedRevision: 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect((await call("deleteChannel", { channelId: response.data.id, expectedRevision: 0 })).data.deleted).toBe(true);
  });
  /* oxlint-disable vitest/no-conditional-expect */
  it("encrypts chat secrets, replaces them without returning credentials, and requires a Telegram chat", async () => {
    for (const [kind, credential] of [
      ["telegram", "12345:abcdefghijklmnopqrstuvwxyz123456"],
      ["discord", "https://discord.com/api/webhooks/123/secretToken"],
      ["slack_dm", "https://hooks.slack.com/services/T/B/secretToken"],
    ] as const) {
      const response = await call("saveChat", { kind, name: kind, credential });
      expect(response.status, response.message).toBe(200);
      expect(response.data.secretSaved).toBe(true);
      expect(JSON.stringify(response.data)).not.toContain(credential);
      const [row] = await ctx.db
        .select()
        .from(schema.notificationChannels)
        .where(eq(schema.notificationChannels.id, response.data.id));
      expect(JSON.stringify(row)).not.toContain(credential);
      expect(openChannel(row!).credential).toBe(credential);
      expect((await call("saveChat", { kind, name: kind, channelId: row!.id, expectedRevision: 0 }, sarah)).code).toBe(
        "NOT_FOUND",
      );
      // oxlint-disable-next-line vitest/no-conditional-expect -- Provider setup differs; each branch verifies the same test action.
      if (kind === "telegram") {
        expect(response.data.botName).toBe("veltic_test_bot");
        expect((await call("linkTelegram", { channelId: row!.id, expectedRevision: 0 })).status).toBe(400);
        const linked = await call("saveChat", {
          kind,
          name: kind,
          channelId: row!.id,
          expectedRevision: 0,
          chatId: "123456",
        });
        expect(linked.data.linked).toBe(true);
        expect((await call("testChannel", { channelId: row!.id, expectedRevision: 1 })).data.delivered).toBe(true);
      } else expect((await call("testChannel", { channelId: row!.id, expectedRevision: 0 })).data.delivered).toBe(true);
    }
    expect(JSON.stringify((await read("channels")).data)).not.toMatch(/secretToken|ciphertext|credential/);
    const ledger = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.name, "deskDelivery.saveChat"));
    expect(JSON.stringify(ledger)).not.toMatch(/secretToken|credential/);
  });
  /* oxlint-enable vitest/no-conditional-expect */
  it("cleans up 410 subscriptions and sends generic lock-screen text with TTL/urgency", async () => {
    const response = await call("subscribePush", { subscription, label: "Expired browser" });
    const [row] = await ctx.db
      .select()
      .from(schema.notificationChannels)
      .where(eq(schema.notificationChannels.id, response.data.id));
    let sent = "";
    await sendExternal(ctx.db, row!, payload, "question:4", true, {
      resolve: async () => [{ address: "1.1.1.1", family: 4 }],
      push: async (_subscription, body, options) => {
        sent = String(body);
        expect(options).toMatchObject({ TTL: 3600, urgency: "normal", contentEncoding: "aes128gcm" });
        throw Object.assign(new Error("secret response"), { statusCode: 410 });
      },
    });
    expect(sent).toContain("An agent needs your answer");
    expect(sent).not.toContain("Private");
    const [expired] = await ctx.db
      .select()
      .from(schema.notificationChannels)
      .where(eq(schema.notificationChannels.id, row!.id));
    expect(expired).toMatchObject({ enabled: false, encryptedSecret: null });
    expect(expired!.deletedAt).not.toBeNull();
  });
  it("coalesces question updates, holds quiet hours, retries and isolates project channels", async () => {
    const push = await call("subscribePush", { subscription, label: "Question browser" });
    const project = await call("saveChat", {
      kind: "discord",
      name: "Project Discord",
      credential: "https://discord.com/api/webhooks/123/secretToken",
      projectId,
    });
    expect(project.status, project.message).toBe(200);
    const kinds = {
      answers: { email: false, webhook: false, web_push: true, discord: true },
      reviews: { email: false, webhook: false, discord: true },
    };
    const preferences = await read("preferences");
    const quiet = { timeZone: "UTC", digestTime: null, quietHours: { start: "22:00", end: "08:00" }, kinds };
    await call("updatePreferences", { settings: quiet, expectedRevision: preferences.data.revision });
    const item = {
      accountId,
      ownerUserId,
      projectId,
      itemId: `question:${randomUUID()}`,
      payload: { ...payload, workspaceId, questionSeq: 10001 },
    };
    await ctx.db.insert(schema.agentEvents).values({
      accountId,
      ownerUserId,
      workspaceId,
      seq: 10001,
      kind: "question",
      text: "Question text must never be delivered",
      data: {},
    });
    await enqueueNotification(ctx.db, item);
    await enqueueNotification(ctx.db, item);
    const rows = await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.itemId, item.itemId));
    expect(rows.filter((row) => row.channelId === push.data.id)).toHaveLength(1);
    expect(rows.some((row) => row.channelId === project.data.id)).toBe(false);
    const row = rows.find((candidate) => candidate.channelId === push.data.id)!;
    expect(row.channelId).toBe(push.data.id);
    expect(row.nextAttemptAt.getTime() - row.createdAt.getTime()).toBeGreaterThanOrEqual(29_000);
    const midnight = new Date(row.createdAt);
    midnight.setUTCDate(midnight.getUTCDate() + 1);
    midnight.setUTCHours(0, 0, 0, 0);
    await ctx.db
      .update(schema.deskDeliveries)
      .set({ createdAt: midnight, nextAttemptAt: midnight })
      .where(eq(schema.deskDeliveries.id, row.id));
    let sends = 0;
    const external: typeof sendExternal = async () => {
      sends++;
      return { status: sends === 1 ? 503 : 201 };
    };
    await processDeskDelivery(ctx.db, accountId, row.id, { now: midnight, external });
    expect(sends).toBe(0);
    let [current] = await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.id, row.id));
    expect(current!.nextAttemptAt.getUTCHours()).toBe(8);
    await processDeskDelivery(ctx.db, accountId, row.id, { now: current!.nextAttemptAt, external });
    [current] = await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.id, row.id));
    expect(current).toMatchObject({ status: "pending", attempts: 1 });
    await processDeskDelivery(ctx.db, accountId, row.id, { now: current!.nextAttemptAt, external });
    [current] = await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.id, row.id));
    expect(current).toMatchObject({ status: "succeeded", attempts: 2 });
    // A forged shared marker cannot make an agent source deliver to a project channel.
    const [forged] = await ctx.db
      .insert(schema.deskDeliveries)
      .values({
        accountId,
        ownerUserId,
        projectId,
        channelId: project.data.id,
        itemId: key(),
        payload: { ...payload, workspaceId, shared: true },
      })
      .returning();
    await processDeskDelivery(ctx.db, accountId, forged!.id, { external });
    expect(
      (await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.id, forged!.id)))[0]!.status,
    ).toBe("cancelled");
    await ctx.db.update(schema.deskDeliveries).set({ status: "failed" }).where(eq(schema.deskDeliveries.id, row.id));
    expect((await call("retryChannel", { channelId: push.data.id, expectedRevision: 0 }, sarah)).code).toBe(
      "NOT_FOUND",
    );
    expect((await call("retryChannel", { channelId: push.data.id, expectedRevision: 0 })).data.retried).toBe(1);
  });
});

it("cancels an answered question and enqueues working secret questions and failed runs", async () => {
  const { forEngine } = await import("../../../packages/agents/src/store.ts");
  const response = await call("subscribePush", {
    subscription: { ...subscription, endpoint: `https://fcm.googleapis.com/${randomUUID()}` },
    label: "Lifecycle browser",
  });
  await ctx.db.insert(schema.agentEvents).values({
    accountId,
    ownerUserId,
    workspaceId,
    seq: 20001,
    kind: "question",
    text: "Never send this question text",
    data: {},
  });
  const itemId = `answered:${randomUUID()}`;
  await enqueueNotification(ctx.db, {
    accountId,
    ownerUserId,
    projectId,
    itemId,
    payload: { ...payload, workspaceId, questionSeq: 20001 },
  });
  const rows = await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.itemId, itemId));
  const row = rows.find((candidate) => candidate.channelId === response.data.id)!;
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, workspaceId));
  const answered = Object.fromEntries(
    (await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, workspaceId)))
      .filter((event) => event.kind === "question")
      .map((event) => [String(event.seq), "Resolved"]),
  );
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(workspace!.body as WorkspaceBody), answered } })
    .where(eq(schema.agentWorkspaces.id, workspaceId));
  let sends = 0;
  await processDeskDelivery(ctx.db, accountId, row.id, {
    now: row.nextAttemptAt,
    external: async () => {
      sends++;
      return { status: 201 };
    },
  });
  expect(sends).toBe(0);
  expect(
    (await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.id, row.id)))[0]!.status,
  ).toBe("cancelled");
  let seq = 0;
  await ctx.db.transaction(async (tx) => {
    const draft = await forEngine(tx, accountId, workspaceId);
    draft!.status = "running";
    seq = draft!.event("Private API token needed", "question", { kind: "secret" });
    await draft!.commit(tx);
  });
  const pending = await ctx.db
    .select()
    .from(schema.deskDeliveries)
    .where(eq(schema.deskDeliveries.channelId, response.data.id));
  expect(pending.some((delivery) => delivery.payload.questionSeq === seq && delivery.payload.kind === "answers")).toBe(
    true,
  );
  expect(JSON.stringify(pending)).not.toContain("Private API token needed");
  await ctx.db.transaction(async (tx) => {
    const draft = await forEngine(tx, accountId, workspaceId);
    draft!.body.answered = { ...draft!.body.answered, [String(seq)]: "Resolved" };
    draft!.body.live = { ...draft!.body.live, error: "Sensitive provider exception" } as WorkspaceBody["live"];
    draft!.status = "done";
    await draft!.commit(tx);
  });
  const failures = await ctx.db
    .select()
    .from(schema.deskDeliveries)
    .where(eq(schema.deskDeliveries.channelId, response.data.id));
  expect(failures.some((delivery) => delivery.payload.kind === "blockers")).toBe(true);
  expect(JSON.stringify(failures)).not.toContain("Sensitive provider exception");
});

it("links Telegram from one getUpdates request and refuses ambiguous chats", async () => {
  let requests = 0;
  const credential = "12345:abcdefghijklmnopqrstuvwxyz123456";
  const chat = await telegramChatId(credential, async (url, body) => {
    requests++;
    expect(url).toBe(`https://api.telegram.org/bot${credential}/getUpdates`);
    expect(body).toMatchObject({ timeout: 0, allowed_updates: ["message"] });
    return {
      status: 200,
      data: {
        ok: true,
        result: [
          { message: { text: "/start", chat: { id: -123456 } } },
          { message: { text: "/start", chat: { id: -123456 } } },
        ],
      },
    };
  });
  expect(requests).toBe(1);
  expect(chat).toBe("-123456");
  await expect(
    telegramChatId(credential, async () => ({
      status: 200,
      data: {
        ok: true,
        result: [{ message: { text: "/start", chat: { id: 1 } } }, { message: { text: "/start", chat: { id: 2 } } }],
      },
    })),
  ).rejects.toThrow("explicit chat id");
});
