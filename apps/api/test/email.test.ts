import { runDueJobs, schema } from "@veltic/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import nodemailer from "nodemailer";
import { emailConfig, emailJob, reconcileEmail, sendSmtp, type SmtpSend } from "../src/email.ts";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
let accountId: string;
let now: Date;
const config = {
  key: "fake-resend-key",
  from: "Veltic <hello@example.com>",
  webOrigin: "https://app.veltic.dev",
  apiOrigin: "https://app.veltic.dev",
};
beforeAll(async () => {
  ctx = await cloneDatabase();
  accountId = (await ctx.db.select().from(schema.accounts).limit(1))[0]!.id;
});
afterAll(() => ctx?.drop());
beforeEach(async () => {
  now = new Date("2026-10-19T10:00:00.000Z");
  await ctx.db.delete(schema.emailOutbox);
  await ctx.db.delete(schema.jobs).where(eq(schema.jobs.kind, "hosting.email"));
});
const enqueue = async (recipientAccountId: string | null = accountId) =>
  (
    await ctx.db
      .insert(schema.emailOutbox)
      .values({
        accountId: recipientAccountId,
        to: "recipient@example.com",
        subject: "Invitation",
        text: "Open /join#token=test-only",
        // Postgres defaultNow() has microseconds; JS clocks truncate them and can see a new row as not due yet.
        nextAttemptAt: now,
      })
      .returning()
  )[0]!;
const row = async (id: string) =>
  (await ctx.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.id, id)))[0]!;
const reconcile = (at = now, send?: typeof fetch) => ctx.db.transaction((tx) => reconcileEmail(tx, config, at, send));

it("waits until the full database timestamp is due, including sub-millisecond precision", async () => {
  const email = await enqueue();
  await ctx.db
    .update(schema.emailOutbox)
    .set({ nextAttemptAt: sql`${now.toISOString()}::timestamptz + interval '500 microseconds'` })
    .where(eq(schema.emailOutbox.id, email.id));
  // Reading a timestamp as a Date loses the fractional millisecond, but the SQL due check retains it.
  expect((await row(email.id)).nextAttemptAt).toEqual(now);
  await reconcile();
  expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "hosting.email"))).toHaveLength(0);
  await reconcile(new Date(now.getTime() + 1));
  expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "hosting.email"))).toHaveLength(1);
});

it("leaves messages pending when email is not configured", async () => {
  expect(emailConfig({})).toBeNull();
  expect(emailConfig({ RESEND_API_KEY: "fake" })).toBeNull();
  const email = await enqueue();
  await ctx.db.transaction((tx) => reconcileEmail(tx, null));
  expect((await row(email.id)).status).toBe("pending");
  expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "hosting.email"))).toHaveLength(0);
});

it("delivers once through a durable job, with an absolute invitation link and stable idempotency key", async () => {
  const email = await enqueue();
  await reconcile();
  await reconcile();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ id: "provider-message" }), { status: 200 }));
  const handler = emailJob({ config, fetch: send, now: () => now });
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  await ctx.db.transaction((tx) => handler(tx, { accountId, payload: { emailId: email.id } }));
  expect(send).toHaveBeenCalledTimes(1);
  const [url, options] = send.mock.calls[0]!;
  expect(url).toBe("https://api.resend.com/emails");
  expect(options?.headers).toMatchObject({ "idempotency-key": `veltic-email/${email.id}` });
  expect(JSON.parse(String(options?.body))).toMatchObject({
    to: [email.to],
    text: "Open https://app.veltic.dev/join#token=test-only",
  });
  expect(await row(email.id)).toMatchObject({
    status: "sent",
    attempts: 1,
    deliveryError: null,
    providerId: "provider-message",
  });
});

it.each(["account", "pre-account"])(
  "backs off after provider failures, retaining the same key across retries (%s)",
  async (scope) => {
    const email = await enqueue(scope === "account" ? accountId : null);
    const send = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ name: "rate_limit_exceeded" }), { status: 429 }))
      .mockRejectedValueOnce(new Error("do not persist credentials from transport errors"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "retried-message" }), { status: 200 }));
    const handlers = { "hosting.email": emailJob({ config, fetch: send, now: () => now }) };
    await reconcile(now, send);
    const deliver = async () => {
      await reconcile(now, send);
      await runDueJobs(ctx.db, handlers, now);
    };
    await deliver();
    const first = await row(email.id);
    expect(first).toMatchObject({
      status: "pending",
      attempts: 1,
      deliveryError: "Resend HTTP 429 (rate_limit_exceeded)",
    });
    expect(first.nextAttemptAt.getTime() - now.getTime()).toBe(60_000);
    await deliver();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await runDueJobs(ctx.db, handlers, now)).toBe(0);
    now = first.nextAttemptAt;
    await deliver();
    const second = await row(email.id);
    expect(second.nextAttemptAt.getTime() - now.getTime()).toBe(120_000);
    expect(second.deliveryError).not.toContain("credentials");
    now = second.nextAttemptAt;
    await deliver();
    await deliver();
    expect(await row(email.id)).toMatchObject({
      status: "sent",
      attempts: 3,
      deliveryError: null,
      providerId: "retried-message",
      deliveryStartedAt: first.deliveryStartedAt,
    });
    expect(send.mock.calls.map((call) => (call[1]!.headers as Record<string, string>)["idempotency-key"])).toEqual(
      Array(3).fill(`veltic-email/${email.id}`),
    );
    expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "hosting.email"))).toHaveLength(
      scope === "account" ? 3 : 0,
    );
  },
);

it("records terminal errors, enforces tenant scope, and stops retries before provider deduplication expires", async () => {
  const email = await enqueue();
  await reconcile();
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ name: "validation_error" }), { status: 422 }));
  const handler = emailJob({ config, fetch: send, now: () => now });
  await ctx.db.transaction((tx) =>
    handler(tx, { accountId: "00000000-0000-0000-0000-000000000000", payload: { emailId: email.id } }),
  );
  expect(send).not.toHaveBeenCalled();
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect(await row(email.id)).toMatchObject({ status: "failed", deliveryError: "Resend HTTP 422 (validation_error)" });
  const stale = await enqueue();
  await ctx.db
    .update(schema.emailOutbox)
    .set({ deliveryStartedAt: new Date(now.getTime() - 24 * 60 * 60_000) })
    .where(eq(schema.emailOutbox.id, stale.id));
  await reconcile();
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect(send).toHaveBeenCalledTimes(1);
  expect((await row(stale.id)).deliveryError).toContain("retry window expired");
});

it.each(["account", "pre-account"])("bounds transient delivery failures to six attempts (%s)", async (scope) => {
  const email = await enqueue(scope === "account" ? accountId : null);
  const send = vi.fn<typeof fetch>().mockImplementation(async () => new Response("{}", { status: 503 }));
  const handlers = { "hosting.email": emailJob({ config, fetch: send, now: () => now }) };
  await reconcile(now, send);
  for (let attempt = 1; attempt <= 6; attempt++) {
    await reconcile(now, send);
    await runDueJobs(ctx.db, handlers, now);
    const message = await row(email.id);
    expect(message).toMatchObject({ attempts: attempt, status: attempt === 6 ? "failed" : "pending" });
    now = message.nextAttemptAt;
  }
  await reconcile(now, send);
  await runDueJobs(ctx.db, handlers, now);
  expect(send).toHaveBeenCalledTimes(6);
});

it("stops pre-account delivery on terminal errors and before provider deduplication expires", async () => {
  const email = await enqueue(null);
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 422 }));
  await reconcile(now, send);
  await reconcile(now, send);
  expect(await row(email.id)).toMatchObject({ status: "failed", attempts: 1, deliveryError: "Resend HTTP 422" });
  const stale = await enqueue(null);
  await ctx.db
    .update(schema.emailOutbox)
    .set({ deliveryStartedAt: new Date(now.getTime() - 23 * 60 * 60_000) })
    .where(eq(schema.emailOutbox.id, stale.id));
  await reconcile(now, send);
  expect((await row(stale.id)).deliveryError).toContain("retry window expired");
  expect(send).toHaveBeenCalledTimes(1);
});

it("keeps the delivery key when a pre-account recipient gains an account during backoff", async () => {
  const email = await enqueue(null);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response("{}", { status: 429 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ id: "claimed-message" }), { status: 200 }));
  await reconcile(now, send);
  await reconcile(now, send);
  now = (await row(email.id)).nextAttemptAt;
  await ctx.db.update(schema.emailOutbox).set({ accountId }).where(eq(schema.emailOutbox.id, email.id));
  await reconcile(now, send);
  expect(send).toHaveBeenCalledTimes(1);
  await runDueJobs(ctx.db, { "hosting.email": emailJob({ config, fetch: send, now: () => now }) }, now);
  expect(await row(email.id)).toMatchObject({ status: "sent", attempts: 2 });
  expect(send.mock.calls.map((call) => (call[1]!.headers as Record<string, string>)["idempotency-key"])).toEqual(
    Array(2).fill(`veltic-email/${email.id}`),
  );
});

it("persists the pre-account retry window before sending, even if the delivery transaction rolls back", async () => {
  const email = await enqueue(null);
  const send = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(JSON.stringify({ id: "ambiguous-message" }), { status: 200 }));
  await reconcile(now, send);
  expect(send).not.toHaveBeenCalled();
  expect((await row(email.id)).deliveryStartedAt).toEqual(now);
  await expect(
    ctx.db.transaction(async (tx) => {
      await reconcileEmail(tx, config, now, send);
      throw new Error("interrupted before commit");
    }),
  ).rejects.toThrow("interrupted before commit");
  expect(send).toHaveBeenCalledTimes(1);
  expect(await row(email.id)).toMatchObject({ status: "pending", attempts: 0, deliveryStartedAt: now });
  now = new Date(now.getTime() + 23 * 60 * 60_000);
  await reconcile(now, send);
  expect((await row(email.id)).deliveryError).toContain("retry window expired");
  expect(send).toHaveBeenCalledTimes(1);
});

it("delivers SMTP with a stable message ID through the same outbox and retry jobs", async () => {
  const smtpConfig = {
    provider: "smtp" as const,
    url: "smtps://user:fake-password@smtp.example.com:465",
    from: config.from,
    webOrigin: config.webOrigin,
    apiOrigin: config.apiOrigin,
  };
  expect(emailConfig({ SMTP_URL: smtpConfig.url, EMAIL_FROM: config.from })).toMatchObject({
    provider: "smtp",
    url: smtpConfig.url,
  });
  const email = await enqueue();
  const smtp = vi
    .fn<SmtpSend>()
    .mockRejectedValueOnce(Object.assign(new Error("SMTP secret details must not be persisted"), { responseCode: 450 }))
    .mockResolvedValue({ messageId: "<delivered@example.com>" });
  const handler = emailJob({ config: smtpConfig, smtp, now: () => now });
  await ctx.db.transaction((tx) => reconcileEmail(tx, smtpConfig, now));
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect(await row(email.id)).toMatchObject({ status: "pending", attempts: 1, deliveryError: "SMTP 450" });
  now = (await row(email.id)).nextAttemptAt;
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect(await row(email.id)).toMatchObject({ status: "sent", attempts: 2, providerId: "<delivered@example.com>" });
  expect(smtp.mock.calls.map((call) => call[1].messageId)).toEqual(
    Array(2).fill(`<veltic-email.${email.id}@app.veltic.dev>`),
  );
  expect(smtp.mock.calls[0]![1].text).toBe("Open https://app.veltic.dev/join#token=test-only");
});

it("keeps SMTP credentials out of transient failure records and stops permanent rejections", async () => {
  const smtpConfig = {
    provider: "smtp" as const,
    url: "smtps://secret@smtp.example.com",
    from: config.from,
    webOrigin: config.webOrigin,
    apiOrigin: config.apiOrigin,
  };
  const email = await enqueue();
  const smtp = vi
    .fn<SmtpSend>()
    .mockRejectedValueOnce(new Error("connection to secret failed"))
    .mockRejectedValue(Object.assign(new Error("rejected for secret reasons"), { responseCode: 550 }));
  const handler = emailJob({ config: smtpConfig, smtp, now: () => now });
  await ctx.db.transaction((tx) => reconcileEmail(tx, smtpConfig, now));
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect((await row(email.id)).deliveryError).toBe("SMTP network error or timeout");
  now = (await row(email.id)).nextAttemptAt;
  await runDueJobs(ctx.db, { "hosting.email": handler }, now);
  expect(await row(email.id)).toMatchObject({ status: "failed", attempts: 2, deliveryError: "SMTP 550" });
});

it("requires TLS for SMTP and creates a bounded transport without debug logging or URL options", async () => {
  const sendMail = vi
    .fn<() => Promise<{ messageId: string; accepted: string[]; rejected: string[] }>>()
    .mockResolvedValue({ messageId: "<safe@example.com>", accepted: ["to@example.com"], rejected: [] });
  const close = vi.fn<() => void>();
  const create = vi
    .spyOn(nodemailer, "createTransport")
    .mockReturnValue({ sendMail, close } as unknown as ReturnType<typeof nodemailer.createTransport>);
  try {
    await sendSmtp(
      { provider: "smtp", url: "smtp://user:encoded%40password@smtp.example.com:587", ...config },
      { to: "to@example.com", subject: "Hello", text: "Message", messageId: "<safe@example.com>" },
    );
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.example.com",
        port: 587,
        secure: false,
        requireTLS: true,
        auth: { user: "user", pass: "encoded@password" },
        connectionTimeout: 15_000,
        debug: false,
        logger: false,
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
    expect(close).toHaveBeenCalledOnce();
    expect(() =>
      emailConfig({ SMTP_URL: "smtps://smtp.example.com?tls.rejectUnauthorized=false", EMAIL_FROM: config.from }),
    ).toThrow("Enter an smtp:// or smtps:// server URL without query options.");
  } finally {
    create.mockRestore();
  }
});
