import type { Executor } from "@veltic/db";
import { createHash } from "node:crypto";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import {
  boardStatus,
  integrationExternalRefs,
  integrationInstalls,
  obj,
  recordOutbound,
  sampleAllowed,
  sharedChanges,
  taskEvents,
  tasks,
  toTarget,
  agentWorkspaces,
} from "./core.ts";
import { projectCredentialInstalls } from "./credential/deliver.ts";
import { providerById } from "./providers.ts";

/* The outbound projector: board events (task_events) and review events become
   provider calls through the outbox. It is idempotent (one dedupe key per board
   event) and only ever sends board-level state: task state, plan headlines the
   owner approved, and review or preview links. It runs as a self-rescheduling
   job seeded when an install connects and after every inbound event. Sample
   installs (mock mode only) record their calls on the simulated provider; credential
   connections queue real deliveries (credential/deliver.ts). */

const sha = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);

export const PROJECTOR_JOB = "integrations.projector";
export const PROJECTOR_INTERVAL_MS = 30_000;

export async function runProjector(db: Executor, accountId: string) {
  const installs = await db
    .select()
    .from(integrationInstalls)
    .where(
      and(
        eq(integrationInstalls.accountId, accountId),
        eq(integrationInstalls.status, "connected"),
        eq(integrationInstalls.sample, true),
      ),
    );
  let sent = await projectCredentialInstalls(db, accountId);
  for (const install of sampleAllowed() ? installs : []) {
    const provider = providerById(install.provider);
    if (!provider) continue;
    const refs = await db
      .select()
      .from(integrationExternalRefs)
      .where(and(eq(integrationExternalRefs.installId, install.id), isNotNull(integrationExternalRefs.taskId)));
    for (const ref of refs) {
      if (!ref.taskId) continue;
      const [task] = await db.select().from(tasks).where(eq(tasks.id, ref.taskId));
      if (!task) continue;
      const target = toTarget(ref);
      const ownerExternalUserId = typeof target.data.ownerExternalUserId === "string" ? target.data.ownerExternalUserId : "";
      const events = await db
        .select()
        .from(taskEvents)
        .where(eq(taskEvents.taskId, task.id))
        .orderBy(asc(taskEvents.seq));
      for (const event of events) {
        const data = obj(event.data);
        if (event.kind === "moved") {
          const status = await boardStatus(db, accountId, task);
          sent += await recordOutbound(
            db,
            install,
            provider.postStatus({ status, target, note: `${task.key} moved to ${String(data.to ?? task.status)}.` }),
            { taskId: task.id, dedupe: `task-event:${event.id}:status` },
          );
        } else if (event.kind === "shared") {
          const shareId = typeof data.shareId === "string" ? data.shareId : "";
          const [share] = shareId
            ? await db.select().from(sharedChanges).where(eq(sharedChanges.id, shareId))
            : [];
          const status = await boardStatus(db, accountId, task, share ? { id: share.id, revision: share.revision } : null);
          if (status.reviewUrl)
            sent += await recordOutbound(db, install, provider.postReview({ status, target, ownerUserId: ownerExternalUserId }), {
              taskId: task.id,
              dedupe: `task-event:${event.id}:review`,
            });
          /* The owner also gets a direct message where the provider has one. */
          if (ownerExternalUserId && (install.provider === "slack" || install.provider === "teams"))
            sent += await recordOutbound(
              db,
              install,
              [
                provider.sendDirectMessage({
                  externalUserId: ownerExternalUserId,
                  text: `${task.key} is ready for review in Veltic: ${status.reviewUrl ?? status.taskUrl}`,
                  taskKey: task.key,
                }),
              ],
              { taskId: task.id, dedupe: `task-event:${event.id}:owner-dm` },
            );
        } else if (event.kind === "merged") {
          const status = await boardStatus(db, accountId, task);
          sent += await recordOutbound(db, install, provider.postStatus({ status, target, note: `${task.key} was merged in Veltic.` }), {
            taskId: task.id,
            dedupe: `task-event:${event.id}:status`,
          });
        }
      }
      /* Plan headlines the owner approved (build started), once per plan version. */
      const status = await boardStatus(db, accountId, task);
      if (status.planHeadlines.length) {
        const [workspace] = await db
          .select({ id: agentWorkspaces.id })
          .from(agentWorkspaces)
          .where(and(eq(agentWorkspaces.accountId, accountId), eq(agentWorkspaces.taskId, task.id)))
          .limit(1);
        sent += await recordOutbound(
          db,
          install,
          provider.postStatus({ status, target, note: `Plan for ${task.key}:` }),
          { taskId: task.id, dedupe: `plan:${workspace?.id ?? task.id}:${sha(status.planHeadlines.join("\n"))}` },
        );
      }
    }
  }
  return sent;
}
