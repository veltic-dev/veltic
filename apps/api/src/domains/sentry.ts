import {
  can,
  decryptSecret,
  encryptSecret,
  requireProjectMember,
  requireProjectRole,
  schema,
  type Db,
  type Executor,
} from "@veltic/db";
import { contracts, staleRevision, type SentrySetup } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { traceTriggerDelivery } from "../telemetry.ts";
import { fireTrigger } from "./automation-scheduler.ts";

const { sentryConnections, sentryDeliveries, projects } = schema;
const instructions =
  "In Sentry: Settings → Developer Settings → Custom Integration (Internal) → Webhooks, paste this URL, enable Issue and Error alerts.";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const origin = () => (process.env.API_ORIGIN ?? process.env.WEB_ORIGIN ?? "http://localhost:5180").replace(/\/$/, "");
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value).slice(0, 8000) : "";
const first = (...values: unknown[]) => values.map(text).find(Boolean) ?? "";
class SentryWebhookRejected extends Error {}

async function connection(db: Executor, accountId: string, projectId: string) {
  const [row] = await db
    .select()
    .from(sentryConnections)
    .where(and(eq(sentryConnections.accountId, accountId), eq(sentryConnections.projectId, projectId)));
  return row;
}
async function setup(ctx: OpCtx, projectId: string): Promise<SentrySetup> {
  await requireProjectMember(ctx.db, ctx, projectId);
  const row = await connection(ctx.db, ctx.accountId, projectId);
  const canManage = await can(ctx.db, ctx, "project.admin", { projectId });
  return {
    projectId,
    connected: Boolean(row?.connected),
    revision: row?.revision ?? 0,
    webhookUrl: "",
    instructions,
    canManage,
  };
}

export const sentryOps = {
  get: op(contracts.getSentrySetup, (ctx, input) => setup(ctx, input.projectId)),
  connect: op(contracts.connectSentry, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${input.projectId}::text || ':sentry-setup', 0))`,
    );
    const row = await connection(ctx.db, ctx.accountId, input.projectId);
    if ((row?.revision ?? 0) !== input.expectedRevision) throw staleRevision("Sentry connection");
    const id = row?.id ?? randomUUID();
    const token = randomBytes(32).toString("hex");
    const values = {
      tokenHash: hash(token),
      encryptedSecret: encryptSecret(input.clientSecret, { id, accountId: ctx.accountId }),
      connected: true,
      revision: (row?.revision ?? 0) + 1,
      updatedAt: new Date(),
    };
    if (row) await ctx.db.update(sentryConnections).set(values).where(eq(sentryConnections.id, id));
    else
      await ctx.db.insert(sentryConnections).values({
        id,
        accountId: ctx.accountId,
        projectId: input.projectId,
        ...values,
      });
    return { ...(await setup(ctx, input.projectId)), webhookUrl: `${origin()}/integrations/sentry/${token}` };
  }),
  disconnect: op(contracts.disconnectSentry, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${input.projectId}::text || ':sentry-setup', 0))`,
    );
    const row = await connection(ctx.db, ctx.accountId, input.projectId);
    if ((row?.revision ?? 0) !== input.expectedRevision) throw staleRevision("Sentry connection");
    if (row)
      await ctx.db
        .update(sentryConnections)
        .set({
          connected: false,
          tokenHash: hash(randomBytes(32).toString("hex")),
          encryptedSecret: null,
          revision: row.revision + 1,
          updatedAt: new Date(),
        })
        .where(eq(sentryConnections.id, row.id));
    return setup(ctx, input.projectId);
  }),
};

// URL tokens are shown once and never written to the durable operation result.
sentryOps.connect.ledgerResult = (result) => ({ ...result, webhookUrl: "" });

export const sentryRouter = t.router({
  get: asQuery(sentryOps.get),
  connect: asMutation(sentryOps.connect),
  disconnect: asMutation(sentryOps.disconnect),
});

export function mapSentryEvent(resource: string, payload: unknown) {
  const body = object(payload),
    data = object(body.data),
    issue = object(data.issue);
  const event = object(data.event),
    alert = object(data.metric_alert ?? data.alert);
  const action = text(body.action);
  const regression = action === "regressed" || (action === "unresolved" && issue.substatus === "regressed");
  const kind =
    resource === "issue" && (action === "created" || regression)
      ? "sentry.issue"
      : ["event_alert", "metric_alert"].includes(resource)
        ? "sentry.alert"
        : null;
  if (!kind) return null;
  const tags = Array.isArray(event.tags) ? event.tags : [];
  const tag = (key: string) => {
    const value = tags.find((item) => (Array.isArray(item) ? item[0] === key : object(item).key === key));
    return Array.isArray(value) ? value[1] : object(value).value;
  };
  const variables = {
    title: first(issue.title, event.title, data.description_title, alert.title, alert.description, body.title),
    culprit: first(issue.culprit, event.culprit),
    level: first(issue.level, event.level, alert.level, body.action),
    count: first(issue.count, event.count, alert.count),
    usersAffected: first(issue.userCount, issue.users_affected, event.userCount, alert.users_affected),
    url: first(
      issue.web_url,
      issue.permalink,
      issue.url,
      data.issue_url,
      data.web_url,
      event.web_url,
      event.url,
      alert.web_url,
      alert.url,
    ),
    release: first(
      object(event.release).version,
      event.release,
      object(issue.release).version,
      issue.release,
      alert.release,
      tag("release"),
    ),
    environment: first(
      event.environment,
      issue.environment,
      alert.environment,
      object(alert.alert_rule).environment,
      tag("environment"),
    ),
  };
  return {
    kind,
    variables: {
      ...variables,
      users_affected: variables.usersAffected,
      "error.title": variables.title,
      "error.count": variables.count,
      "error.url": variables.url,
    },
  };
}

export async function receiveSentryWebhook(
  db: Executor,
  input: {
    token: string;
    body: Buffer;
    signature: string;
    resource: string;
    deliveryId: string;
  },
) {
  const [target] = await db
    .select({ projectId: sentryConnections.projectId })
    .from(sentryConnections)
    .where(and(eq(sentryConnections.tokenHash, hash(input.token)), eq(sentryConnections.connected, true)));
  if (!target) throw new SentryWebhookRejected();
  await db.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${target.projectId}::text || ':project-deletion', 0))`,
  );
  const [row] = await db
    .select()
    .from(sentryConnections)
    .where(and(eq(sentryConnections.tokenHash, hash(input.token)), eq(sentryConnections.connected, true)))
    .for("share");
  if (!row?.encryptedSecret) throw new SentryWebhookRejected();
  const expected = createHmac("sha256", decryptSecret({ ...row.encryptedSecret, id: row.id, accountId: row.accountId }))
    .update(input.body)
    .digest();
  if (!/^[a-f0-9]{64}$/i.test(input.signature) || !timingSafeEqual(Buffer.from(input.signature, "hex"), expected))
    throw new SentryWebhookRejected();
  if (!input.resource || input.resource.length > 100 || !input.deliveryId || input.deliveryId.length > 200)
    throw new SentryWebhookRejected();
  let payload: unknown;
  try {
    payload = JSON.parse(input.body.toString("utf8"));
  } catch {
    throw new SentryWebhookRejected();
  }
  const [project] = await db
    .select({ settings: projects.settings })
    .from(projects)
    .where(and(eq(projects.id, row.projectId), eq(projects.accountId, row.accountId)));
  if (!project || object(project.settings).deletion) throw new SentryWebhookRejected();
  const event = mapSentryEvent(input.resource, payload);
  const body = object(payload),
    data = object(body.data);
  const entity = object(data.issue ?? data.event ?? data.metric_alert ?? data.alert);
  const identity = entity.id ?? entity.event_id ?? data.event_id ?? data.issue_id;
  const dedupeKey = hash(JSON.stringify([identity ?? payload, body.action]));
  return traceTriggerDelivery(
    { accountId: row.accountId, projectId: row.projectId, provider: "sentry", kind: event?.kind ?? "ignored" },
    async () => {
      const [receipt] = await db
        .insert(sentryDeliveries)
        .values({
          accountId: row.accountId,
          projectId: row.projectId,
          connectionId: row.id,
          deliveryId: input.deliveryId,
          dedupeKey,
          kind: event?.kind ?? "ignored",
        })
        .onConflictDoNothing()
        .returning({ id: sentryDeliveries.id });
      if (!receipt) return { accepted: true, duplicate: true };
      if (event)
        await fireTrigger(db, {
          accountId: row.accountId,
          projectId: row.projectId,
          sourceEventId: `sentry:${receipt.id}`,
          ...event,
        });
      return { accepted: true, duplicate: false };
    },
  );
}

export function registerSentryRoutes(app: FastifyInstance, db: Db) {
  void app.register(async (hooks) => {
    hooks.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) => done(null, body));
    hooks.post<{ Params: { token: string } }>(
      "/integrations/sentry/:token",
      { bodyLimit: 2 * 1024 * 1024 },
      async (request, reply) => {
        const header = (name: string) =>
          typeof request.headers[name] === "string" ? (request.headers[name] as string) : "";
        reply.header("cache-control", "no-store");
        if (!Buffer.isBuffer(request.body)) return reply.code(401).send({ ok: false });
        try {
          return await db.transaction((tx) =>
            receiveSentryWebhook(tx, {
              token: request.params.token,
              body: request.body as Buffer,
              signature: header("sentry-hook-signature"),
              resource: header("sentry-hook-resource"),
              deliveryId: header("request-id"),
            }),
          );
        } catch (error) {
          return reply.code(error instanceof SentryWebhookRejected ? 401 : 503).send({ ok: false });
        }
      },
    );
  });
}
