import { schema, schedule, type Executor, type JobHandler } from "@veltic/db";
import { and, asc, eq, lte, notExists, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import { loadEmailConfig } from "./instance-email.ts";
import { smtpUrl } from "@veltic/shared";

type EmailOrigins = { from: string; webOrigin: string; apiOrigin: string };
export type EmailConfig = EmailOrigins & ({ provider?: "resend"; key: string } | { provider: "smtp"; url: string });
export type SmtpSend = (
  config: Extract<EmailConfig, { provider: "smtp" }>,
  message: {
    to: string;
    subject: string;
    text: string;
    messageId: string;
  },
) => Promise<{ messageId: string }>;

export function emailConfig(env = process.env): EmailConfig | null {
  if ((!env.SMTP_URL && !env.RESEND_API_KEY) || !env.EMAIL_FROM) return null;
  return {
    ...(env.SMTP_URL ? { provider: "smtp" as const, url: smtpUrl.parse(env.SMTP_URL) } : { key: env.RESEND_API_KEY! }),
    from: env.EMAIL_FROM,
    webOrigin: env.WEB_ORIGIN ?? "http://localhost:5180",
    apiOrigin: env.API_ORIGIN ?? env.WEB_ORIGIN ?? "http://localhost:5180",
  };
}

export const sendSmtp: SmtpSend = async (config, message) => {
  const url = new URL(smtpUrl.parse(config.url));
  const transport = nodemailer.createTransport({
    host: url.hostname,
    port: Number(url.port || (url.protocol === "smtps:" ? 465 : 587)),
    secure: url.protocol === "smtps:",
    requireTLS: url.protocol !== "smtps:",
    ...(url.username
      ? { auth: { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } }
      : {}),
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 15_000,
    disableFileAccess: true,
    disableUrlAccess: true,
    logger: false,
    debug: false,
  });
  try {
    const result = await transport.sendMail({ from: config.from, ...message });
    if (!result.accepted.length || result.rejected.length) {
      throw Object.assign(new Error("SMTP recipient rejected"), { responseCode: 550 });
    }
    return { messageId: result.messageId };
  } finally {
    transport.close();
  }
};

export async function reconcileEmail(
  db: Executor,
  config?: EmailConfig | null,
  now = new Date(),
  send = fetch,
  smtp = sendSmtp,
) {
  if (config === undefined) config = await loadEmailConfig(db);
  if (!config) return;
  const outbox = schema.emailOutbox;
  const rows = await db
    .select()
    .from(outbox)
    .where(
      and(
        eq(outbox.status, "pending"),
        lte(outbox.nextAttemptAt, now),
        notExists(
          db
            .select({ id: schema.jobs.id })
            .from(schema.jobs)
            .where(
              and(
                eq(schema.jobs.kind, "hosting.email"),
                eq(schema.jobs.status, "pending"),
                sql`${schema.jobs.payload}->>'emailId' = ${outbox.id}::text`,
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(outbox.createdAt))
    .limit(25)
    .for("update", { skipLocked: true });
  for (const row of rows) {
    if (!row.deliveryStartedAt) await db.update(outbox).set({ deliveryStartedAt: now }).where(eq(outbox.id, row.id));
    if (row.accountId)
      await schedule(db, { accountId: row.accountId, kind: "hosting.email", payload: { emailId: row.id }, runAt: now });
    // Persist the retry window before a later sweep sends mail without an account-scoped job.
    else if (row.deliveryStartedAt) await deliverEmail(db, row, config, now, send, smtp);
  }
}

// Resend keeps idempotency keys for 24 hours. Never replay an ambiguous send beyond that window.
// https://resend.com/docs/dashboard/emails/idempotency-keys
async function deliverEmail(
  db: Executor,
  row: typeof schema.emailOutbox.$inferSelect,
  config: EmailConfig,
  now: Date,
  send: typeof fetch,
  smtp: SmtpSend,
) {
  if (row.status !== "pending" || row.nextAttemptAt > now) return;
  const outbox = schema.emailOutbox;
  if (row.deliveryStartedAt && now.getTime() - row.deliveryStartedAt.getTime() >= 23 * 60 * 60_000) {
    await db
      .update(outbox)
      .set({ status: "failed", deliveryError: "Delivery retry window expired; check provider before resending." })
      .where(eq(outbox.id, row.id));
    return;
  }
  const attempts = row.attempts + 1;
  let reason = config.provider === "smtp" ? "SMTP network error or timeout" : "Resend network error or timeout";
  let retry = true;
  try {
    const text = row.text
      .replaceAll("Open /join", `Open ${config.webOrigin}/join`)
      .replaceAll("Open /api/", `Open ${config.apiOrigin}/api/`);
    if (config.provider === "smtp") {
      const result = await smtp(config, {
        to: row.to,
        subject: row.subject,
        text,
        messageId: `<veltic-email.${row.id}@${new URL(config.webOrigin).hostname}>`,
      });
      await db
        .update(outbox)
        .set({ status: "sent", attempts, sentAt: now, deliveryError: null, providerId: result.messageId })
        .where(eq(outbox.id, row.id));
      return;
    }
    const response = await send("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${config.key}`,
        "content-type": "application/json",
        "idempotency-key": `veltic-email/${row.id}`,
      },
      body: JSON.stringify({
        from: config.from,
        to: [row.to],
        subject: row.subject,
        text,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as { id?: string; name?: string };
    if (response.ok && typeof body.id === "string") {
      await db
        .update(outbox)
        .set({ status: "sent", attempts, sentAt: now, deliveryError: null, providerId: body.id })
        .where(eq(outbox.id, row.id));
      return;
    }
    const name = typeof body.name === "string" && /^[a-z_]+$/.test(body.name) ? ` (${body.name})` : "";
    reason = `Resend HTTP ${response.status}${name}`;
    retry =
      response.ok ||
      response.status === 408 ||
      response.status === 409 ||
      response.status === 429 ||
      response.status >= 500;
  } catch (error) {
    // SMTP responses may contain credentials. Keep only the numeric response class.
    const code = error && typeof error === "object" && "responseCode" in error ? Number(error.responseCode) : 0;
    if (config.provider === "smtp" && Number.isInteger(code) && code >= 400 && code <= 599) {
      reason = `SMTP ${code}`;
      retry = code < 500;
    }
  }
  const failed = !retry || attempts >= 6;
  const nextAttemptAt = new Date(now.getTime() + 60_000 * 2 ** (attempts - 1));
  await db
    .update(outbox)
    .set({ status: failed ? "failed" : "pending", attempts, deliveryError: reason, nextAttemptAt })
    .where(eq(outbox.id, row.id));
  if (!failed && row.accountId)
    await schedule(db, {
      accountId: row.accountId,
      kind: "hosting.email",
      payload: { emailId: row.id },
      runAt: nextAttemptAt,
    });
}

export function emailJob(
  options: { config?: EmailConfig | null; fetch?: typeof fetch; smtp?: SmtpSend; now?: () => Date } = {},
): JobHandler {
  return async (db, job) => {
    const config = options.config === undefined ? await loadEmailConfig(db) : options.config;
    if (!config) return;
    const outbox = schema.emailOutbox;
    const [row] = await db
      .select()
      .from(outbox)
      .where(and(eq(outbox.id, String(job.payload.emailId)), eq(outbox.accountId, job.accountId)))
      .for("update");
    if (row)
      await deliverEmail(
        db,
        row,
        config,
        options.now?.() ?? new Date(),
        options.fetch ?? fetch,
        options.smtp ?? sendSmtp,
      );
  };
}

export const emailJobs = { "hosting.email": emailJob() };
