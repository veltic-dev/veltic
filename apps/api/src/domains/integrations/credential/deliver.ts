import { schedule, type Executor } from "@veltic/db";
import type { IntegrationProviderId } from "@veltic/shared";
import { and, asc, eq, gt, gte, inArray } from "drizzle-orm";
import {
  assertBoardLevel,
  integrationCredentials,
  integrationInstalls,
  integrationOutboundCalls,
  obj,
  str,
  taskEvents,
  tasks,
} from "../core.ts";
import { linkBack, notify, ProviderError, type LinkBack, type Notice } from "./clients.ts";
import { providerHttp } from "./egress.ts";
import { DELIVER_JOB, markFailing, openCredential, taskLink, type Connection } from "./ops.ts";

/* The outbox for credential connections. Board events become Slack or Teams messages,
   and imports put a link back on the source issue. Each row is delivered by a job,
   retried with backoff on network or provider errors, and failed at once when the
   provider rejects the credential, which also marks the connection as failing. Only
   board-level fields (task key, title, state and a Veltic link) leave Veltic. */

const MAX_ATTEMPTS = 5;
const NOTIFY_BATCH = 100;

export async function deliverOutbound(db: Executor, accountId: string, outboundId: string) {
  const [row] = await db
    .select()
    .from(integrationOutboundCalls)
    .where(and(eq(integrationOutboundCalls.id, outboundId), eq(integrationOutboundCalls.accountId, accountId)))
    .for("update");
  if (!row || row.status !== "pending") return;
  const [found] = await db
    .select()
    .from(integrationInstalls)
    .innerJoin(integrationCredentials, eq(integrationCredentials.installId, integrationInstalls.id))
    .where(eq(integrationInstalls.id, row.installId));
  const current: Connection | null = found
    ? { install: found.integration_installs, credential: found.integration_credentials }
    : null;
  if (!current || current.install.status !== "connected" || !current.credential.encrypted) {
    await db
      .update(integrationOutboundCalls)
      .set({ status: "cancelled", lastError: "The connection is not active." })
      .where(eq(integrationOutboundCalls.id, row.id));
    return;
  }
  const payload = obj(row.payload);
  const attempts = row.attempts + 1;
  try {
    assertBoardLevel(payload);
    const credential = openCredential(current);
    const http = providerHttp();
    if (payload.kind === "link_back") await linkBack(http, credential, { ...(payload as unknown as LinkBack), taskId: row.taskId ?? "" });
    else await notify(http, credential, payload as unknown as Notice);
    await db
      .update(integrationOutboundCalls)
      .set({ status: "sent", attempts, lastError: "" })
      .where(eq(integrationOutboundCalls.id, row.id));
  } catch (error) {
    const message = (error instanceof Error ? error.message : "Delivery failed.").slice(0, 300);
    const auth = error instanceof ProviderError && error.auth;
    const retry = !auth && attempts < MAX_ATTEMPTS;
    await db
      .update(integrationOutboundCalls)
      .set({ status: retry ? "pending" : "failed", attempts, lastError: message })
      .where(eq(integrationOutboundCalls.id, row.id));
    if (auth) await markFailing(db, current, message);
    if (retry)
      await schedule(db, {
        accountId,
        kind: DELIVER_JOB,
        payload: { outboundId: row.id },
        delayMs: 60_000 * 2 ** (attempts - 1),
      });
  }
}

const notice = (kind: string, data: Record<string, unknown>, task: typeof tasks.$inferSelect): Notice | null => {
  const subject = `${task.key} ${task.title}`;
  const url = taskLink(task.projectId, task.id);
  if (kind === "shared") return { title: "Review ready", text: `${subject} is ready for review.`, url };
  if (kind === "merged") return { title: "Merged", text: `${subject} was merged.`, url };
  if (kind === "moved" && data.to === "done" && data.reason !== "merge")
    return { title: "Done", text: `${subject} moved to Done.`, url };
  return null;
};

/* Turns new board events in the connection's project into pending Slack or Teams
   messages. A cursor in the connection's settings keeps each event to one message. */
async function queueNotifications(db: Executor, { install, credential }: Connection) {
  const settings = obj(credential.settings);
  const since = new Date(str(settings.notifySince) || credential.updatedAt.toISOString());
  const cursor = typeof settings.notifySeq === "number" ? settings.notifySeq : -1;
  const events = await db
    .select()
    .from(taskEvents)
    .where(
      and(
        eq(taskEvents.accountId, install.accountId),
        eq(taskEvents.projectId, install.projectId!),
        gt(taskEvents.seq, cursor),
        gte(taskEvents.createdAt, since),
        inArray(taskEvents.kind, ["shared", "merged", "moved"]),
      ),
    )
    .orderBy(asc(taskEvents.seq))
    .limit(NOTIFY_BATCH);
  if (!events.length) return 0;
  let queued = 0;
  for (const event of events) {
    const [task] = await db.select().from(tasks).where(eq(tasks.id, event.taskId));
    const message = task ? notice(event.kind, obj(event.data), task) : null;
    if (!message) continue;
    const [row] = await db
      .insert(integrationOutboundCalls)
      .values({
        accountId: install.accountId,
        installId: install.id,
        provider: install.provider,
        method: install.provider === "slack" ? "incoming-webhook" : "workflow-webhook",
        taskId: event.taskId,
        dedupeKey: `notify:${event.id}`,
        payload: { kind: "notify", ...message },
        status: "pending",
      })
      .onConflictDoNothing()
      .returning({ id: integrationOutboundCalls.id });
    if (!row) continue;
    queued++;
    await schedule(db, { accountId: install.accountId, kind: DELIVER_JOB, payload: { outboundId: row.id } });
  }
  await db
    .update(integrationCredentials)
    .set({ settings: { ...settings, notifySeq: events.at(-1)!.seq } })
    .where(eq(integrationCredentials.installId, install.id));
  return queued;
}

export async function projectCredentialInstalls(db: Executor, accountId: string) {
  const rows = await db
    .select()
    .from(integrationInstalls)
    .innerJoin(integrationCredentials, eq(integrationCredentials.installId, integrationInstalls.id))
    .where(
      and(
        eq(integrationInstalls.accountId, accountId),
        eq(integrationInstalls.status, "connected"),
        eq(integrationCredentials.scope, "project"),
        inArray(integrationInstalls.provider, ["slack", "teams"] satisfies IntegrationProviderId[]),
      ),
    );
  let queued = 0;
  for (const row of rows)
    queued += await queueNotifications(db, { install: row.integration_installs, credential: row.integration_credentials });
  return queued;
}
