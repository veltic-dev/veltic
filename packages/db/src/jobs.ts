import { and, asc, eq, lte } from "drizzle-orm";
import type { Db, Executor } from "./client.ts";
import { jobs } from "./schema/ops.ts";

/* Scheduled work. In MODEL_MODE=mock this drives the simulated agents, workspaces and
   integrations; later the same table carries provider reconcilers. Areas export handlers
   keyed by kind; apps/api registers them and runs the worker. Tests call runDueJobs with
   an explicit clock instead of waiting. */
export type JobHandler = (
  db: Executor,
  job: { accountId: string; payload: Record<string, unknown> },
  resourcesDb?: Db,
) => Promise<void>;

export async function schedule(
  db: Executor,
  job: { accountId: string; kind: string; payload?: Record<string, unknown>; runAt?: Date; delayMs?: number },
) {
  const runAt = job.runAt ?? new Date(Date.now() + (job.delayMs ?? 0));
  await db.insert(jobs).values({ accountId: job.accountId, kind: job.kind, payload: job.payload ?? {}, runAt });
}

export async function runDueJobs(db: Db, handlers: Record<string, JobHandler>, now = new Date(), limit = 50) {
  let ran = 0;
  for (let i = 0; i < limit; i++) {
    const done = await db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.status, "pending"), lte(jobs.runAt, now)))
        .orderBy(asc(jobs.runAt))
        .limit(1)
        .for("update", { skipLocked: true });
      if (!job) return false;
      const handler = handlers[job.kind];
      try {
        if (!handler) throw new Error(`No handler for job kind ${job.kind}`);
        await handler(tx, { accountId: job.accountId, payload: job.payload as Record<string, unknown> }, db);
        await tx
          .update(jobs)
          .set({ status: "done", attempts: job.attempts + 1 })
          .where(eq(jobs.id, job.id));
      } catch (error) {
        await tx
          .update(jobs)
          .set({ status: "failed", attempts: job.attempts + 1, error: String(error) })
          .where(eq(jobs.id, job.id));
      }
      return true;
    });
    if (!done) break;
    ran++;
  }
  return ran;
}
