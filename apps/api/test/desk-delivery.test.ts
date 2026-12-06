import { runDueJobs, schema } from "@veltic/db";
import { productAgentSettings } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deskDeliveries, deskDeliveryPreferences, deskInbox } from "../../../packages/db/src/schema/desk-delivery.ts";
import { notificationChannelDefinition } from "../../../packages/shared/src/domain/desk-delivery.ts";
import { deskDeliveryJobs, enqueueDeskDeliveries, reconcileDeskDeliveries } from "../src/domains/desk-delivery.ts";
import { processDeskDelivery, type EnqueueDeskDeliveries } from "../src/domains/desk-delivery/outbox.ts";
import { nextDeskDeliveryAt } from "../src/domains/desk-delivery/time.ts";
import {
  deskWebhookKey,
  isPublicWebhookAddress,
  publicWebhookTarget,
  type DeskWebhookRequest,
} from "../src/domains/desk-delivery/webhook.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, ownerUserId: string, sarahId: string, projectId: string;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerUserId = account!.ownerUserId;
  const [person] = await ctx.db
    .select()
    .from(schema.user)
    .where(sql`${schema.user.email} like 'sarah%'`);
  sarahId = person!.id;
  const [project] = await ctx.db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.accountId, accountId), eq(schema.projects.key, "LUM")));
  projectId = project!.id;
});
afterAll(() => ctx?.stop());
const read = (name: string, input = {}, session = pawel) =>
  trpc(ctx.app, session, "query", `deskDelivery.${name}`, input);
const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `deskDelivery.${name}`, { ...input, idempotencyKey: key() });
async function channel(kind: "in_app" | "email" | "webhook" = "in_app", session = pawel) {
  const result = await call(
    "createChannel",
    {
      definition: {
        kind,
        name: `Test ${kind}`,
        enabled: true,
        config: kind === "webhook" ? { url: "https://example.com/notify" } : {},
      },
    },
    session,
  );
  expect(result.status, result.message).toBe(200);
  return result.data as { id: string; revision: number; kind: string };
}
async function enqueueInput(
  channelId: string,
  options: Partial<EnqueueDeskDeliveries> = {},
  scope: "personal" | "project" = "project",
): Promise<EnqueueDeskDeliveries> {
  const input: EnqueueDeskDeliveries = {
    accountId,
    deskId: randomUUID(),
    runId: randomUUID(),
    deskName: "Security desk",
    ownerUserIds: [ownerUserId],
    rules: { severities: ["p0", "p1", "p2", "p3"], channelIds: [channelId] },
    items: [
      {
        id: "advisory-one",
        projectId,
        product: "Lumen",
        title: "Update dependency",
        severity: "p1",
        link: "/desks/security",
      },
    ],
    ...options,
  };
  const serviceUserId = `desk-delivery-test-${randomUUID()}`;
  await ctx.db
    .insert(schema.user)
    .values({ id: serviceUserId, name: input.deskName, email: `${serviceUserId}@service.veltic.invalid` });
  await ctx.db.insert(schema.productAgents).values({
    id: input.deskId,
    accountId,
    projectId: scope === "personal" ? null : projectId,
    ownerUserId: scope === "personal" ? ownerUserId : null,
    serviceUserId,
    scope,
    kind: "market",
    name: input.deskName,
    settings: productAgentSettings.parse({}),
  });
  await deliveryRun(input, scope === "personal" ? null : projectId);
  return input;
}
async function deliveryRun(input: EnqueueDeskDeliveries, runProjectId: string | null = projectId) {
  await ctx.db.insert(schema.productAgentRuns).values({
    id: input.runId,
    accountId,
    projectId: runProjectId,
    agentId: input.deskId,
    scheduledFor: new Date(),
    status: "succeeded",
    settings: productAgentSettings.parse({}),
  });
}
async function deliveryFor(runId: string, channelId: string) {
  return (
    await ctx.db
      .select()
      .from(deskDeliveries)
      .where(and(eq(deskDeliveries.runId, runId), eq(deskDeliveries.channelId, channelId)))
  )[0]!;
}

describe("desk notifications", () => {
  it("keeps channels private, including against an org owner, and revision checks edits and deletes", async () => {
    const mine = await channel("webhook");
    const hers = await channel("in_app", sarah);
    expect((await read("channels", {}, sarah)).data.map((row: { id: string }) => row.id)).not.toContain(mine.id);
    expect((await read("channels", {}, olga)).data).toEqual([]);
    for (const session of [sarah, olga]) {
      expect((await read("webhookKey", { channelId: mine.id }, session)).code).toBe("NOT_FOUND");
      expect((await read("deliveries", { channelId: mine.id }, session)).code).toBe("NOT_FOUND");
    }
    expect((await read("deliveries", { channelId: hers.id }, pawel)).code).toBe("NOT_FOUND");
    const definition = {
      kind: "webhook",
      name: "Renamed",
      enabled: true,
      config: { url: "https://example.com/notify" },
    };
    expect((await call("updateChannel", { channelId: mine.id, definition, expectedRevision: 0 })).data.revision).toBe(
      1,
    );
    expect((await call("updateChannel", { channelId: mine.id, definition, expectedRevision: 0 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect((await call("deleteChannel", { channelId: mine.id, expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    const idempotencyKey = key();
    const input = { channelId: mine.id, expectedRevision: 1, idempotencyKey };
    const first = await trpc(ctx.app, pawel, "mutation", "deskDelivery.deleteChannel", input);
    expect(first.data).toEqual({ deleted: true });
    expect((await trpc(ctx.app, pawel, "mutation", "deskDelivery.deleteChannel", input)).data).toEqual(first.data);
    expect((await read("channels")).data.map((row: { id: string }) => row.id)).not.toContain(mine.id);
  });

  it("supports provider adapters and rejects credentials and internal webhook URLs", async () => {
    for (const kind of ["web_push", "slack_dm", "telegram", "discord"]) {
      expect(notificationChannelDefinition.safeParse({ kind, name: kind, enabled: false, config: {} }).success).toBe(
        true,
      );
      expect(notificationChannelDefinition.safeParse({ kind, name: kind, enabled: true, config: {} }).success).toBe(
        true,
      );
    }
    for (const url of [
      "http://example.com",
      "https://name:secret@example.com",
      "https://127.0.0.1",
      "https://localhost",
      "https://[::1]",
    ]) {
      expect(
        (
          await call("createChannel", {
            definition: { kind: "webhook", name: "Blocked", enabled: true, config: { url } },
          })
        ).status,
      ).toBe(400);
    }
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "fe80::1",
      "2001:db8::1",
    ])
      expect(isPublicWebhookAddress(address), address).toBe(false);
    expect(isPublicWebhookAddress("1.1.1.1")).toBe(true);
    await expect(publicWebhookTarget("https://127.0.0.1")).rejects.toThrow("public address");
    await expect(
      publicWebhookTarget("https://example.com", async () => [
        { address: "1.1.1.1", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]),
    ).rejects.toThrow("public internet");
    const target = await publicWebhookTarget("https://example.com", async () => [{ address: "1.1.1.1", family: 4 }]);
    expect(target.target.address).toBe("1.1.1.1");
  });

  it("stores idempotent outbox rows, creates one inbox entry, and keeps reads private", async () => {
    const ch = await channel();
    const input = await enqueueInput(ch.id);
    expect(await enqueueDeskDeliveries(ctx.db, input)).toEqual({ enqueued: 1 });
    expect(await enqueueDeskDeliveries(ctx.db, input)).toEqual({ enqueued: 0 });
    await runDueJobs(ctx.db, deskDeliveryJobs);
    const row = await deliveryFor(input.runId, ch.id);
    expect(row).toMatchObject({ status: "succeeded", attempts: 1 });
    await processDeskDelivery(ctx.db, accountId, row.id);
    const inbox = (await read("inbox")).data.find((entry: { deliveryId: string }) => entry.deliveryId === row.id);
    expect(inbox.payload).toEqual({
      deskName: "Security desk",
      product: "Lumen",
      title: "Update dependency",
      severity: "p1",
      link: "/desks/security",
    });
    expect(await ctx.db.select().from(deskInbox).where(eq(deskInbox.deliveryId, row.id))).toHaveLength(1);
    expect((await read("inbox", {}, sarah)).data).toEqual([]);
    expect((await call("readInbox", { inboxId: inbox.id, expectedRevision: 0 }, sarah)).code).toBe("NOT_FOUND");
    expect((await call("readInbox", { inboxId: inbox.id, expectedRevision: 0 })).data).toMatchObject({ revision: 1 });
    expect((await call("readInbox", { inboxId: inbox.id, expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    expect(
      (await read("inbox", { unreadOnly: true })).data.some((entry: { id: string }) => entry.id === inbox.id),
    ).toBe(false);
    expect((await read("deliveries", { channelId: ch.id })).data).toHaveLength(1);
  });

  it("writes only minimal email content to the existing private dev outbox", async () => {
    const ch = await channel("email");
    const input = await enqueueInput(ch.id);
    await enqueueDeskDeliveries(ctx.db, input);
    const row = await deliveryFor(input.runId, ch.id);
    await processDeskDelivery(ctx.db, accountId, row.id);
    await processDeskDelivery(ctx.db, accountId, row.id);
    const emails = await ctx.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.id, row.id));
    expect(emails).toHaveLength(1);
    expect(emails[0]).toMatchObject({ ownerUserId, subject: "High · Lumen · Update dependency · Security desk" });
    expect(emails[0]!.text).toContain("/desks/security");
  });

  it("retries webhooks with a stable idempotency key and exact HMAC, then records success", async () => {
    const ch = await channel("webhook");
    const input = await enqueueInput(ch.id);
    await enqueueDeskDeliveries(ctx.db, input);
    const row = await deliveryFor(input.runId, ch.id);
    const requests: DeskWebhookRequest[] = [];
    const webhook = async (request: DeskWebhookRequest) => {
      requests.push(request);
      return { status: requests.length === 1 ? 503 : 204 };
    };
    await processDeskDelivery(ctx.db, accountId, row.id, { webhook });
    const retry = await deliveryFor(input.runId, ch.id);
    expect(retry).toMatchObject({ status: "pending", attempts: 1 });
    expect(retry.nextAttemptAt.getTime()).toBeGreaterThan(row.nextAttemptAt.getTime());
    await processDeskDelivery(ctx.db, accountId, row.id, { webhook, now: retry.nextAttemptAt });
    expect(await deliveryFor(input.runId, ch.id)).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(requests).toHaveLength(2);
    expect(requests[0]!.headers["idempotency-key"]).toBe(row.id);
    expect(requests[1]!.headers).toEqual(requests[0]!.headers);
    const verification = (await read("webhookKey", { channelId: ch.id })).data.key;
    expect(verification).toBe(deskWebhookKey(ch.id));
    expect(requests[0]!.headers["x-veltic-signature"]).toBe(
      `sha256=${createHmac("sha256", verification).update(requests[0]!.body).digest("hex")}`,
    );
    expect(Object.keys(JSON.parse(requests[0]!.body)).sort()).toEqual(
      ["type", "desk", "product", "title", "severity", "url", "sentAt"].sort(),
    );
  });

  it("retries for 24 hours and never persists provider response secrets", async () => {
    const ch = await channel("webhook");
    const input = await enqueueInput(ch.id);
    await enqueueDeskDeliveries(ctx.db, input);
    const row = await deliveryFor(input.runId, ch.id);
    const webhook = async () => {
      throw new Error("secret-provider-payload");
    };
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = await deliveryFor(input.runId, ch.id);
      await processDeskDelivery(ctx.db, accountId, row.id, {
        webhook,
        now: new Date(Math.max(Date.now(), current.nextAttemptAt.getTime())),
      });
    }
    expect(await deliveryFor(input.runId, ch.id)).toMatchObject({
      status: "pending",
      attempts: 5,
      lastError: "Delivery failed. A retry is scheduled.",
    });
    await processDeskDelivery(ctx.db, accountId, row.id, {
      webhook,
      now: new Date(row.createdAt.getTime() + 24 * 3600_000),
    });
    expect(await deliveryFor(input.runId, ch.id)).toMatchObject({
      status: "failed",
      attempts: 5,
      lastError: "Delivery failed after 24 hours.",
    });
  });

  it("checks project membership again before delivery and when reading old inbox entries", async () => {
    const ch = await channel("in_app", sarah);
    const [privateProject] = await ctx.db
      .insert(schema.projects)
      .values({ accountId, name: "Revocation", slug: `revocation-${randomUUID()}`, key: "RVC" })
      .returning();
    await ctx.db
      .insert(schema.projectMembers)
      .values({ accountId, projectId: privateProject!.id, userId: sarahId, role: "member" });
    const input = await enqueueInput(ch.id, {
      ownerUserIds: [sarahId],
      items: [
        {
          id: "revoke",
          projectId: privateProject!.id,
          product: "Private",
          title: "Member-only",
          severity: "p1",
          link: "/desks",
        },
      ],
    });
    await enqueueDeskDeliveries(ctx.db, input);
    const first = await deliveryFor(input.runId, ch.id);
    await processDeskDelivery(ctx.db, accountId, first.id);
    const oldInbox = (await read("inbox", {}, sarah)).data.find(
      (entry: { deliveryId: string }) => entry.deliveryId === first.id,
    );
    expect(oldInbox).toBeDefined();
    const pendingInput = { ...input, runId: randomUUID() };
    await deliveryRun(pendingInput);
    await enqueueDeskDeliveries(ctx.db, pendingInput);
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, privateProject!.id), eq(schema.projectMembers.userId, sarahId)));
    const row = await deliveryFor(pendingInput.runId, ch.id);
    await processDeskDelivery(ctx.db, accountId, row.id);
    expect(await deliveryFor(pendingInput.runId, ch.id)).toMatchObject({ status: "cancelled", attempts: 0 });
    expect(await ctx.db.select().from(deskInbox).where(eq(deskInbox.deliveryId, row.id))).toEqual([]);
    expect((await read("inbox", {}, sarah)).data.some((entry: { id: string }) => entry.id === oldInbox.id)).toBe(false);
    expect((await call("readInbox", { inboxId: oldInbox.id, expectedRevision: 0 }, sarah)).code).toBe("NOT_FOUND");
    expect((await read("deliveries", { channelId: ch.id }, sarah)).data).toEqual([]);
    expect(await enqueueDeskDeliveries(ctx.db, { ...input, runId: randomUUID() })).toEqual({ enqueued: 0 });
  });

  it("saves private digest preferences under a revision and respects quiet hours across DST", async () => {
    expect((await read("preferences")).data).toEqual({
      timeZone: "UTC",
      digestTime: null,
      quietHours: null,
      revision: 0,
    });
    const settings = { timeZone: "Europe/Warsaw", digestTime: "07:00", quietHours: { start: "22:00", end: "08:00" } };
    expect((await call("updatePreferences", { settings, expectedRevision: 0 })).data).toEqual({
      ...settings,
      revision: 1,
    });
    expect((await call("updatePreferences", { settings, expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
    expect((await read("preferences", {}, sarah)).data.revision).toBe(0);
    expect(nextDeskDeliveryAt(new Date("2026-10-24T21:00:00Z"), settings, "p0").toISOString()).toBe(
      "2026-10-25T07:00:00.000Z",
    );
    expect(nextDeskDeliveryAt(new Date("2026-10-25T05:00:00Z"), settings, "p2").toISOString()).toBe(
      "2026-10-25T07:00:00.000Z",
    );
    expect(nextDeskDeliveryAt(new Date("2026-10-25T10:00:00Z"), settings, "p2").toISOString()).toBe(
      "2026-10-26T07:00:00.000Z",
    );
    expect(nextDeskDeliveryAt(new Date("2026-10-25T10:00:00Z"), settings, "p0").toISOString()).toBe(
      "2026-10-25T10:00:00.000Z",
    );
    const ch = await channel();
    const input = await enqueueInput(ch.id, {
      items: [{ id: "digest", product: "External", title: "Daily summary", severity: "p2", link: "/desks" }],
    });
    await enqueueDeskDeliveries(ctx.db, input);
    expect((await deliveryFor(input.runId, ch.id)).nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    await ctx.db.delete(deskDeliveryPreferences).where(eq(deskDeliveryPreferences.accountId, accountId));
  });

  it("cancels dispatch after desk deletion, personal ownership changes, drafts or malformed payloads", async () => {
    const ch = await channel("webhook");
    let sent = 0;
    const webhook = async () => {
      sent++;
      return { status: 204 };
    };
    for (const scenario of ["deleted", "owner", "draft", "payload"]) {
      const input = await enqueueInput(ch.id, {}, scenario === "owner" ? "personal" : "project");
      await enqueueDeskDeliveries(ctx.db, input);
      const row = await deliveryFor(input.runId, ch.id);
      if (scenario === "deleted")
        await ctx.db
          .update(schema.productAgents)
          .set({ deletedAt: new Date() })
          .where(eq(schema.productAgents.id, input.deskId));
      if (scenario === "owner")
        await ctx.db
          .update(schema.productAgents)
          .set({ ownerUserId: sarahId })
          .where(eq(schema.productAgents.id, input.deskId));
      if (scenario === "draft")
        await ctx.db
          .update(schema.productAgentRuns)
          .set({ draft: ownerUserId })
          .where(eq(schema.productAgentRuns.id, input.runId));
      if (scenario === "payload")
        await ctx.db.execute(
          sql`update ${deskDeliveries} set payload = payload || '{"evidence":"private material"}'::jsonb where id = ${row.id}`,
        );
      await processDeskDelivery(ctx.db, accountId, row.id, { webhook });
      expect(await deliveryFor(input.runId, ch.id), scenario).toMatchObject({ status: "cancelled", attempts: 0 });
    }
    expect(sent).toBe(0);
  });

  it("applies changed quiet hours to an already queued notification", async () => {
    const ch = await channel();
    const input = await enqueueInput(ch.id);
    await enqueueDeskDeliveries(ctx.db, input);
    const row = await deliveryFor(input.runId, ch.id);
    await ctx.db.insert(deskDeliveryPreferences).values({
      accountId,
      ownerUserId,
      settings: { timeZone: "UTC", digestTime: null, quietHours: { start: "22:00", end: "08:00" } },
    });
    const now = new Date(Date.now() + 3 * 86400_000);
    now.setUTCHours(23, 0, 0, 0);
    // Keep this virtual delivery inside its retry window while advancing the test clock.
    await ctx.db
      .update(deskDeliveries)
      .set({ createdAt: new Date(now.getTime() - 3600_000) })
      .where(eq(deskDeliveries.id, row.id));
    await processDeskDelivery(ctx.db, accountId, row.id, { now });
    const delayed = await deliveryFor(input.runId, ch.id);
    expect(delayed).toMatchObject({ status: "pending", attempts: 0 });
    expect(delayed.nextAttemptAt.getUTCHours()).toBe(8);
    expect(delayed.nextAttemptAt.getTime()).toBeGreaterThan(now.getTime());
    await processDeskDelivery(ctx.db, accountId, row.id, { now: delayed.nextAttemptAt });
    expect(await deliveryFor(input.runId, ch.id)).toMatchObject({ status: "succeeded", attempts: 1 });
    await ctx.db.delete(deskDeliveryPreferences).where(eq(deskDeliveryPreferences.accountId, accountId));
  });

  it("recovers pending notifications that lost a job or have a failed job without duplicating scheduled work", async () => {
    await ctx.db.update(deskDeliveries).set({ status: "cancelled" }).where(eq(deskDeliveries.status, "pending"));
    await ctx.db
      .update(schema.jobs)
      .set({ status: "done" })
      .where(and(eq(schema.jobs.accountId, accountId), eq(schema.jobs.kind, "deskDelivery.send")));
    const ch = await channel();
    for (const state of ["missing", "failed"]) {
      const input = await enqueueInput(ch.id);
      await enqueueDeskDeliveries(ctx.db, input);
      const delivery = await deliveryFor(input.runId, ch.id);
      const condition = and(
        eq(schema.jobs.kind, "deskDelivery.send"),
        eq(schema.jobs.accountId, accountId),
        sql`${schema.jobs.payload}->>'deliveryId' = ${delivery.id}`,
      );
      if (state === "missing") await ctx.db.delete(schema.jobs).where(condition);
      else await ctx.db.update(schema.jobs).set({ status: "failed" }).where(condition);
      expect(await reconcileDeskDeliveries(ctx.db), state).toEqual({ scheduled: 1 });
      expect(await reconcileDeskDeliveries(ctx.db), state).toEqual({ scheduled: 0 });
      expect(
        await ctx.db
          .select()
          .from(schema.jobs)
          .where(and(condition, eq(schema.jobs.status, "pending"))),
      ).toHaveLength(1);
      await runDueJobs(ctx.db, deskDeliveryJobs, new Date(), 1000);
      expect(await deliveryFor(input.runId, ch.id)).toMatchObject({ status: "succeeded", attempts: 1 });
      expect(await ctx.db.select().from(deskInbox).where(eq(deskInbox.deliveryId, delivery.id))).toHaveLength(1);
    }
  });
  it("uses each recipient's channels and desk override instead of channels from a version", async () => {
    const mine = await channel("email");
    const hers = await channel("in_app", sarah);
    const input = await enqueueInput(mine.id, {
      ownerUserIds: [ownerUserId, sarahId],
      rules: { severities: ["p0", "p1"] },
    });
    await ctx.db
      .insert(deskDeliveryPreferences)
      .values({
        accountId,
        ownerUserId,
        settings: { timeZone: "UTC", digestTime: null, quietHours: null, deskOverrides: { [input.deskId]: "nothing" } },
      })
      .onConflictDoUpdate({
        target: [deskDeliveryPreferences.accountId, deskDeliveryPreferences.ownerUserId],
        set: {
          settings: {
            timeZone: "UTC",
            digestTime: null,
            quietHours: null,
            deskOverrides: { [input.deskId]: "nothing" },
          },
        },
      });
    await enqueueDeskDeliveries(ctx.db, input);
    const deliveries = await ctx.db.select().from(deskDeliveries).where(eq(deskDeliveries.runId, input.runId));
    expect(deliveries.some((delivery) => delivery.ownerUserId === ownerUserId)).toBe(false);
    expect(deliveries.some((delivery) => delivery.channelId === hers.id && delivery.ownerUserId === sarahId)).toBe(
      true,
    );
    expect((await read("preferences", {}, sarah)).data.deskOverrides).toBeUndefined();
  });
});

// Morning brief and Notifications channel actions.
describe("personal notification controls", () => {
  it("tests a saved channel with owner authorization and expected revision", async () => {
    const ch = await channel("webhook");
    expect((await call("testChannel", { channelId: ch.id, expectedRevision: 0 }, sarah)).code).toBe("NOT_FOUND");
    expect((await call("testChannel", { channelId: ch.id, expectedRevision: 2 })).code).toBe("PRECONDITION_FAILED");
    const input = { channelId: ch.id, expectedRevision: 0, idempotencyKey: key() };
    const first = await trpc(ctx.app, pawel, "mutation", "deskDelivery.testChannel", input);
    expect(first.data).toEqual({ delivered: true, status: 204, elapsedMs: 0 });
    expect((await trpc(ctx.app, pawel, "mutation", "deskDelivery.testChannel", input)).data).toEqual(first.data);
    const email = await channel("email");
    expect((await call("testChannel", { channelId: email.id, expectedRevision: 0 })).data.delivered).toBe(true);
    const messages = await ctx.db
      .select()
      .from(schema.emailOutbox)
      .where(eq(schema.emailOutbox.subject, "Veltic test notification"));
    expect(messages).toHaveLength(1);
    expect(messages[0]!.ownerUserId).toBe(ownerUserId);
  });
  it("replaces a webhook identity and signing key while disabling the previous channel", async () => {
    const ch = await channel("webhook");
    const queued = await enqueueInput(ch.id);
    await enqueueDeskDeliveries(ctx.db, queued);
    const before = (await read("webhookKey", { channelId: ch.id })).data.key;
    expect((await call("replaceKey", { channelId: ch.id, expectedRevision: 0 }, sarah)).code).toBe("NOT_FOUND");
    const replacement = await call("replaceKey", { channelId: ch.id, expectedRevision: 0 });
    expect(replacement.data.id).not.toBe(ch.id);
    expect((await deliveryFor(queued.runId, replacement.data.id)).channelId).toBe(replacement.data.id);
    expect((await read("webhookKey", { channelId: replacement.data.id })).data.key).not.toBe(before);
    expect((await call("testChannel", { channelId: ch.id, expectedRevision: 0 })).code).toBe("NOT_FOUND");
    expect((await read("channels")).data.some((row: { id: string }) => row.id === ch.id)).toBe(false);
  });
  it("keeps each person's desk overrides private and applies their severity and channel choices", async () => {
    const ch = await channel("webhook");
    const input = await enqueueInput(ch.id, {
      items: [{ id: "high", projectId, product: "Lumen", title: "High", severity: "p1", link: "/" }],
    });
    const settings = {
      timeZone: "Europe/Warsaw",
      digestTime: "07:30",
      digestDays: "weekdays" as const,
      skipEmpty: true,
      quietHours: { start: "22:00", end: "08:00" },
      urgentDuringQuiet: true,
      privatePreview: true,
      deskOverrides: { [input.deskId]: "urgent" as const },
      kinds: { finding: { email: true, webhook: true } },
    };
    const current = (await read("preferences")).data;
    expect(
      (await call("updatePreferences", { settings, expectedRevision: current.revision })).data.deskOverrides,
    ).toEqual(settings.deskOverrides);
    expect((await read("preferences", {}, sarah)).data.deskOverrides).toBeUndefined();
    expect(await enqueueDeskDeliveries(ctx.db, input)).toEqual({ enqueued: 0 });
    expect(nextDeskDeliveryAt(new Date("2026-10-23T21:00:00Z"), settings, "p0").toISOString()).toBe(
      "2026-10-23T21:00:00.000Z",
    );
    expect(nextDeskDeliveryAt(new Date("2026-10-24T10:00:00Z"), settings, "p2").toISOString()).toBe(
      "2026-10-26T07:00:00.000Z",
    );
    await ctx.db.delete(deskDeliveryPreferences).where(eq(deskDeliveryPreferences.accountId, accountId));
  });
});
