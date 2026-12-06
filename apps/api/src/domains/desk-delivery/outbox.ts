import {
  notificationChoice,
  can,
  projectAccessCondition,
  schedule,
  schema,
  type Executor,
  type JobHandler,
} from "@veltic/db";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  deskDeliveries,
  deskDeliveryPreferences,
  deskInbox,
  notificationChannels,
} from "../../../../../packages/db/src/schema/desk-delivery.ts";
import { type WorkspaceBody, deskDeliveryPayload } from "@veltic/shared";
import { DEFAULT_DIGEST_SETTINGS, nextDeskDeliveryAt } from "./time.ts";
import {
  deskNotificationMessage,
  liveDeskWebhook,
  mockDeskWebhook,
  signDeskWebhook,
  type DeskWebhookClient,
} from "./webhook.ts";
import { sendExternal } from "./providers.ts";
import { authorizeDesk } from "../desks/access.ts";

export interface EnqueueDeskDeliveries {
  accountId: string;
  deskId: string;
  runId: string;
  deskName: string;
  ownerUserIds: string[];
  rules: { severities: ("p0" | "p1" | "p2" | "p3")[]; channelIds?: string[] };
  items: Array<{
    id: string;
    kind?: "finding" | "brief";
    projectId?: string;
    product: string;
    title: string;
    severity: "p0" | "p1" | "p2" | "p3";
    link: string;
  }>;
}

export async function enqueueDeskDeliveries(db: Executor, input: EnqueueDeskDeliveries) {
  if (!input.ownerUserIds.length) return { enqueued: 0 };
  const [sourceDesk] = await db
    .select()
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.id, input.deskId), eq(schema.productAgents.accountId, input.accountId)));
  const channels = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.accountId, input.accountId),
        inArray(notificationChannels.ownerUserId, input.ownerUserIds),
        // Morning brief: new versions use each recipient's personal channels. Legacy ids remain readable.
        ...(input.rules.channelIds?.length ? [inArray(notificationChannels.id, input.rules.channelIds)] : []),
        eq(notificationChannels.enabled, true),
        isNull(notificationChannels.deletedAt),
      ),
    );
  let enqueued = 0;
  for (const channel of channels) {
    if (sourceDesk?.scope === "personal" && sourceDesk.ownerUserId !== channel.ownerUserId) continue;
    const [preferences] = await db
      .select()
      .from(deskDeliveryPreferences)
      .where(
        and(
          eq(deskDeliveryPreferences.accountId, input.accountId),
          eq(deskDeliveryPreferences.ownerUserId, channel.ownerUserId),
        ),
      );
    const override = preferences?.settings.deskOverrides?.[input.deskId];
    const severities =
      override === "every"
        ? ["p0", "p1", "p2", "p3"]
        : override === "urgent"
          ? ["p0"]
          : override === "high"
            ? ["p0", "p1"]
            : override === "nothing"
              ? []
              : input.rules.severities;
    for (const item of input.items) {
      if (item.kind !== "brief" && !severities.includes(item.severity)) continue;
      if (channel.projectId && (sourceDesk?.scope === "personal" || channel.projectId !== item.projectId)) continue;
      if (!notificationChoice(preferences?.settings, item.kind ?? "finding", channel.kind)) continue;
      if (
        (channel.kind === "email" || channel.kind === "webhook") &&
        preferences?.settings.kinds?.[item.kind ?? "finding"]?.[channel.kind] === false
      )
        continue;
      if (!(await can(db, { accountId: input.accountId, userId: channel.ownerUserId }, "account.read"))) continue;
      if (
        item.projectId &&
        !(await can(db, { accountId: input.accountId, userId: channel.ownerUserId }, "project.read", {
          projectId: item.projectId,
        }))
      )
        continue;
      if (
        item.kind === "brief" &&
        preferences?.settings.skipEmpty !== false &&
        !input.items.some((candidate) => candidate.kind !== "brief")
      ) {
        const [run] = await db
          .select({ inputs: schema.productAgentRuns.inputs })
          .from(schema.productAgentRuns)
          .where(eq(schema.productAgentRuns.id, input.runId));
        const active = run?.inputs?.some(
          (entry) =>
            entry.kind === "private_activity" &&
            entry.data &&
            typeof entry.data === "object" &&
            "activities" in entry.data &&
            Array.isArray(entry.data.activities) &&
            entry.data.activities.length,
        );
        if (!active) continue;
      }
      const nextAttemptAt = nextDeskDeliveryAt(
        new Date(),
        preferences?.settings ?? DEFAULT_DIGEST_SETTINGS,
        item.severity,
      );
      const payload = deskDeliveryPayload.parse({
        ...(item.kind ? { kind: item.kind } : {}),
        deskName: input.deskName,
        product: item.product,
        title: item.title,
        severity: item.severity,
        link: item.link,
      });
      const [delivery] = await db
        .insert(deskDeliveries)
        .values({
          accountId: input.accountId,
          ownerUserId: channel.ownerUserId,
          channelId: channel.id,
          deskId: input.deskId,
          runId: input.runId,
          itemId: item.id,
          dedupeKey:
            item.kind === "brief"
              ? `brief:${new Intl.DateTimeFormat("en-CA", { timeZone: preferences?.settings.timeZone ?? "UTC" }).format(nextAttemptAt)}`
              : null,
          projectId: item.projectId,
          payload,
          nextAttemptAt,
        })
        .onConflictDoNothing()
        .returning();
      if (!delivery) continue;
      await schedule(db, {
        accountId: input.accountId,
        kind: "deskDelivery.send",
        payload: { deliveryId: delivery.id },
        runAt: nextAttemptAt,
      });
      enqueued++;
    }
  }
  return { enqueued };
}

const RETRY_SECONDS = [60, 300, 1800, 7200];

export async function processDeskDelivery(
  db: Executor,
  accountId: string,
  deliveryId: string,
  options: { webhook?: DeskWebhookClient; now?: Date; external?: typeof sendExternal } = {},
) {
  const now = options.now ?? new Date();
  const [delivery] = await db
    .select()
    .from(deskDeliveries)
    .where(and(eq(deskDeliveries.id, deliveryId), eq(deskDeliveries.accountId, accountId)))
    .for("update");
  if (!delivery || delivery.status !== "pending" || delivery.nextAttemptAt > now) return;
  const parsed = deskDeliveryPayload.safeParse(delivery.payload);
  let deskVisible = false;
  let sourceShared = false;
  if (delivery.deskId && delivery.runId) {
    const [desk] = await db
      .select()
      .from(schema.productAgents)
      .where(and(eq(schema.productAgents.id, delivery.deskId), eq(schema.productAgents.accountId, accountId)));
    const [run] = await db
      .select()
      .from(schema.productAgentRuns)
      .where(
        and(
          eq(schema.productAgentRuns.id, delivery.runId),
          eq(schema.productAgentRuns.agentId, delivery.deskId),
          eq(schema.productAgentRuns.accountId, accountId),
        ),
      );
    deskVisible = Boolean(desk && !desk.deletedAt && run && !run.draft);
    sourceShared = desk?.scope !== "personal";
    if (deskVisible) {
      try {
        await authorizeDesk({ db, accountId, userId: delivery.ownerUserId }, desk!);
      } catch {
        deskVisible = false;
      }
    }
  } else if (delivery.payload.workspaceId) {
    const [workspace] = await db
      .select()
      .from(schema.agentWorkspaces)
      .where(
        and(
          eq(schema.agentWorkspaces.id, delivery.payload.workspaceId),
          eq(schema.agentWorkspaces.accountId, accountId),
          eq(schema.agentWorkspaces.ownerUserId, delivery.ownerUserId),
        ),
      );
    deskVisible = Boolean(workspace && workspace.projectId === delivery.projectId);
    const body = workspace?.body as WorkspaceBody | undefined;
    if (body?.projectDeletion) deskVisible = false;
    if (delivery.payload.kind === "answers") {
      const [question] = delivery.payload.questionSeq
        ? await db
            .select()
            .from(schema.agentEvents)
            .where(
              and(
                eq(schema.agentEvents.workspaceId, delivery.payload.workspaceId),
                eq(schema.agentEvents.seq, delivery.payload.questionSeq),
                eq(schema.agentEvents.kind, "question"),
              ),
            )
        : [];
      deskVisible = Boolean(
        deskVisible &&
        question &&
        !(String(question.seq) in (body?.answered ?? {})) &&
        !(question.data as Record<string, unknown>).answered,
      );
    }
    if (delivery.payload.kind === "blockers")
      deskVisible = Boolean(
        deskVisible &&
        (workspace?.status === "failed" ||
          body?.automationBudget?.stopped ||
          body?.live?.error ||
          (body?.pauseReason === "limit" && ["paused", "done"].includes(workspace?.status ?? ""))),
      );
  } else if (delivery.payload.taskId && delivery.projectId && delivery.payload.kind === "reviews") {
    const [task] = await db
      .select()
      .from(schema.tasks)
      .where(
        and(
          eq(schema.tasks.id, delivery.payload.taskId),
          eq(schema.tasks.accountId, accountId),
          eq(schema.tasks.projectId, delivery.projectId),
        ),
      );
    deskVisible = Boolean(task && task.status === "review");
    sourceShared = true;
  }
  if (!parsed.success || !deskVisible) {
    await db
      .update(deskDeliveries)
      .set({
        status: "cancelled",
        completedAt: now,
        updatedAt: now,
        lastError: parsed.success ? "Notification resolved or access revoked." : "Notification payload is invalid.",
      })
      .where(eq(deskDeliveries.id, delivery.id));
    return;
  }
  const [channel] = await db
    .select()
    .from(notificationChannels)
    .where(
      and(
        eq(notificationChannels.id, delivery.channelId),
        eq(notificationChannels.accountId, accountId),
        eq(notificationChannels.ownerUserId, delivery.ownerUserId),
        eq(notificationChannels.enabled, true),
        isNull(notificationChannels.deletedAt),
      ),
    );
  const auth = { accountId, userId: delivery.ownerUserId };
  if (
    !channel ||
    (channel.projectId && (!sourceShared || channel.projectId !== delivery.projectId)) ||
    !(await can(db, auth, "account.read")) ||
    (delivery.projectId && !(await can(db, auth, "project.read", { projectId: delivery.projectId })))
  ) {
    await db
      .update(deskDeliveries)
      .set({ status: "cancelled", completedAt: now, updatedAt: now, lastError: "Channel disabled or access revoked." })
      .where(eq(deskDeliveries.id, delivery.id));
    return;
  }
  const [preferences] = await db
    .select()
    .from(deskDeliveryPreferences)
    .where(
      and(
        eq(deskDeliveryPreferences.accountId, accountId),
        eq(deskDeliveryPreferences.ownerUserId, delivery.ownerUserId),
      ),
    );
  if (!notificationChoice(preferences?.settings, delivery.payload.kind ?? "finding", channel.kind)) {
    await db
      .update(deskDeliveries)
      .set({ status: "cancelled", completedAt: now, updatedAt: now })
      .where(eq(deskDeliveries.id, delivery.id));
    return;
  }
  // The retry window starts at the first scheduled send, after a digest or quiet-hours hold.
  const scheduledAt = nextDeskDeliveryAt(
    delivery.createdAt,
    {
      ...(preferences?.settings ?? DEFAULT_DIGEST_SETTINGS),
      ...(delivery.payload.kind && delivery.payload.kind !== "brief" ? { digestTime: null } : {}),
    },
    delivery.payload.severity,
  );
  const expiresAt = new Date(scheduledAt.getTime() + 24 * 3600_000);
  if (now >= expiresAt) {
    await db
      .update(deskDeliveries)
      .set({ status: "failed", completedAt: now, updatedAt: now, lastError: "Delivery failed after 24 hours." })
      .where(eq(deskDeliveries.id, delivery.id));
    return;
  }
  // A changed quiet-hours preference applies to queued notifications too. The digest was
  // already applied when enqueuing; applying it twice would postpone every delayed job.
  const allowedAt = nextDeskDeliveryAt(
    now,
    { ...(preferences?.settings ?? DEFAULT_DIGEST_SETTINGS), digestTime: null },
    delivery.payload.severity,
  );
  if (allowedAt > now) {
    await db
      .update(deskDeliveries)
      .set({ nextAttemptAt: allowedAt, updatedAt: now })
      .where(eq(deskDeliveries.id, delivery.id));
    await schedule(db, { accountId, kind: "deskDelivery.send", payload: { deliveryId }, runAt: allowedAt });
    return;
  }
  const attempts = delivery.attempts + 1;
  try {
    if (channel.kind === "in_app") {
      await db
        .insert(deskInbox)
        .values({
          accountId,
          ownerUserId: delivery.ownerUserId,
          deliveryId,
          deskId: delivery.deskId!,
          runId: delivery.runId!,
          projectId: delivery.projectId,
          payload: delivery.payload,
        })
        .onConflictDoNothing();
    } else if (channel.kind === "email") {
      const [recipient] = await db.select().from(schema.user).where(eq(schema.user.id, delivery.ownerUserId));
      if (!recipient?.emailVerified) throw new Error("Recipient has no verified email.");
      const value = deskNotificationMessage(delivery.payload, delivery.createdAt);
      await db
        .insert(schema.emailOutbox)
        .values({
          id: delivery.id,
          accountId,
          ownerUserId: delivery.ownerUserId,
          to: recipient.email,
          subject: [
            `${value.severity[0]!.toUpperCase()}${value.severity.slice(1)}`,
            value.product,
            value.title,
            value.desk,
          ]
            .filter(Boolean)
            .join(" · "),
          text: `${value.desk}\n${value.product}\n${value.title}\n${value.severity}\n${value.url}`,
        })
        .onConflictDoNothing();
    } else if (channel.kind === "webhook") {
      if (!channel.config.url) throw new Error("Webhook URL is missing.");
      const body = JSON.stringify(deskNotificationMessage(delivery.payload, delivery.createdAt));
      const webhook = options.webhook ?? (process.env.MODEL_MODE === "live" ? liveDeskWebhook : mockDeskWebhook);
      const result = await webhook({
        url: channel.config.url,
        body,
        headers: {
          "x-veltic-signature": signDeskWebhook(channel.id, body),
          "x-veltic-delivery-id": delivery.id,
          "idempotency-key": delivery.id,
        },
      });
      if (result.status < 200 || result.status >= 300) throw new Error(`Webhook returned HTTP ${result.status}.`);
    } else {
      const result = await (options.external ?? sendExternal)(
        db,
        channel,
        delivery.payload,
        delivery.itemId,
        preferences?.settings.privatePreview ?? true,
      );
      if (channel.kind === "web_push" && (result.status === 404 || result.status === 410)) {
        await db
          .update(deskDeliveries)
          .set({ status: "cancelled", completedAt: now, lastError: "Browser subscription expired." })
          .where(eq(deskDeliveries.id, delivery.id));
        return;
      }
      if (result.status < 200 || result.status >= 300) throw new Error("Provider delivery failed.");
    }
    await db
      .update(deskDeliveries)
      .set({ status: "succeeded", attempts, completedAt: now, updatedAt: now, lastError: null })
      .where(eq(deskDeliveries.id, delivery.id));
  } catch {
    const delay = RETRY_SECONDS[Math.min(attempts - 1, RETRY_SECONDS.length - 1)]!;
    const nextAttemptAt = new Date(Math.min(now.getTime() + delay * 1000, expiresAt.getTime()));
    // Provider errors can include credentials or response data; persist only a safe message.
    await db
      .update(deskDeliveries)
      .set({
        status: "pending",
        attempts,
        nextAttemptAt,
        updatedAt: now,
        completedAt: null,
        lastError: "Delivery failed. A retry is scheduled.",
      })
      .where(eq(deskDeliveries.id, delivery.id));
    if (delay)
      await schedule(db, { accountId, kind: "deskDelivery.send", payload: { deliveryId }, runAt: nextAttemptAt });
  }
}

export const deskDeliveryJobs: Record<string, JobHandler> = {
  "deskDelivery.send": async (db, job) => {
    if (typeof job.payload.deliveryId !== "string") return;
    await processDeskDelivery(db, job.accountId, job.payload.deliveryId);
  },
};

/* Live runs persist notifications outside the job transaction. Recover the narrow crash
   window between writing an outbox row and scheduling its send, including failed jobs. */
export async function reconcileDeskDeliveries(db: Executor) {
  const pending = await db
    .select({ id: deskDeliveries.id, accountId: deskDeliveries.accountId })
    .from(deskDeliveries)
    .where(eq(deskDeliveries.status, "pending"));
  let scheduled = 0;
  for (const candidate of pending) {
    const recovered = await db.transaction(async (tx) => {
      const [delivery] = await tx
        .select()
        .from(deskDeliveries)
        .where(
          and(
            eq(deskDeliveries.id, candidate.id),
            eq(deskDeliveries.accountId, candidate.accountId),
            eq(deskDeliveries.status, "pending"),
          ),
        )
        .for("update");
      if (!delivery) return false;
      const [job] = await tx
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.accountId, delivery.accountId),
            eq(schema.jobs.kind, "deskDelivery.send"),
            eq(schema.jobs.status, "pending"),
            sql`${schema.jobs.payload}->>'deliveryId' = ${delivery.id}`,
          ),
        )
        .limit(1);
      if (job) return false;
      await schedule(tx, {
        accountId: delivery.accountId,
        kind: "deskDelivery.send",
        payload: { deliveryId: delivery.id },
        runAt: delivery.nextAttemptAt,
      });
      return true;
    });
    if (recovered) scheduled++;
  }
  return { scheduled };
}

export async function visibleDeskInbox(
  db: Executor,
  accountId: string,
  ownerUserId: string,
  unreadOnly: boolean,
  limit: number,
) {
  const rows = await db
    .select()
    .from(deskInbox)
    .where(
      and(
        eq(deskInbox.accountId, accountId),
        eq(deskInbox.ownerUserId, ownerUserId),
        or(
          isNull(deskInbox.projectId),
          projectAccessCondition({ accountId, userId: ownerUserId }, deskInbox.projectId),
        ),
        ...(unreadOnly ? [isNull(deskInbox.readAt)] : []),
      ),
    )
    .orderBy(desc(deskInbox.createdAt))
    .limit(limit);
  return rows;
}
