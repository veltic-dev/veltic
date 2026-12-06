import { advanceSourceBase } from "./workspace-base.ts";
import { schema, schedule, type Executor, type JobHandler } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { appendTaskEvent, setTaskStatus, sharedChanges, tasks } from "./common.ts";
import { applyCheckPolicy } from "./check-policy.ts";
import { boardGit, type ReviewGitSnapshot } from "./git.ts";
import {
  checksBlockedReason,
  changeRepos,
  liveReviewChecks,
  hydrateReviewChanges,
  readBody,
  saveShare,
  type StoredCheck,
} from "./reviews.ts";

/* Simulated control-plane work, run by the API worker. Deterministic: a candidate's
   scripted check outcome never changes, and a merge writes only when each repository's
   head is still the one the merge was approved against. */
const { repositories } = schema;
const HISTORY = 8;

async function lockedShare(db: Executor, accountId: string, shareId: unknown) {
  if (typeof shareId !== "string") return null;
  const [row] = await db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, accountId)))
    .for("update");
  return row ?? null;
}

// Sandbox review checks
export type ReviewChecksRunner = (
  db: Executor,
  input: {
    accountId: string;
    projectId: string;
    ownerUserId: string;
    candidate: string;
    snapshots: Record<string, ReviewGitSnapshot>;
  },
  resourcesDb?: Executor,
) => Promise<StoredCheck[]>;
const finishChecks =
  (runLive?: ReviewChecksRunner): JobHandler =>
  async (db, job, resourcesDb) => {
    const row = await lockedShare(db, job.accountId, job.payload.shareId);
    if (!row || row.status !== "review") return;
    const body = readBody(row.body);
    if (body.candidate !== job.payload.candidate || !body.checkRuns.some((c) => c.status === "running")) return;
    if (body.checksRunId && body.checksRunId !== job.payload.runId) return;
    if (liveReviewChecks() || body.checkRuns.some((c) => c.mode === "live" && !c.github)) {
      try {
        if (!liveReviewChecks()) throw new Error("Live review runner is disabled");
        if (!runLive) throw new Error("Live review runner is not configured");
        const rubricChecks = body.checkRuns.filter((check) => check.rubric || check.github);
        body.checkRuns = [
          ...rubricChecks,
          ...(await runLive(
            db,
            {
              accountId: job.accountId,
              projectId: row.projectId,
              ownerUserId: row.authorUserId,
              candidate: body.candidate,
              snapshots: body.gitSnapshots ?? {},
            },
            resourcesDb,
          )),
        ];
      } catch {
        body.checkRuns = [
          ...body.checkRuns.filter((check) => check.rubric || check.github),
          {
            name: "Review runner",
            status: "failed",
            result: "failed",
            candidate: body.candidate,
            mode: "live",
            output: "The live review check runner failed. Retry checks or inspect its configuration.",
          },
        ];
      }
      await saveShare(db, row, body);
      return;
    }
    body.checkRuns = body.checkRuns.map((c) =>
      c.rubric || c.github || c.status !== "running"
        ? c
        : c.result === "failed"
          ? { ...c, status: "failed" }
          : { ...c, status: "passed", output: `${c.name}: passed on ${body.candidate} (scripted demo).` },
    );
    await saveShare(db, row, body);
  };

/* Publishes the snapshot into each repository's main. A repository whose head moved, or
   an armed interruption after the first repository, leaves the rest unmerged with a
   reason; retrying merges only what remains. The Git service publishes each repository
   (gitsvc publishToMain); the board keeps the replaced revision's files so a workspace based
   on it can still be reconciled. */
export type PublishToMain = (
  db: Executor,
  accountId: string,
  repoId: string,
  changes: Record<string, string | null>,
  options?: {
    reconciled?: boolean;
    expectedHead?: string;
    snapshot?: ReviewGitSnapshot;
    metadata?: {
      reviewerUserId: string;
      authorUserId: string;
      taskKey: string;
      taskTitle: string;
      reviewId: string;
      frozenAuthor?: { name: string; email: string };
      frozenCommitter?: { name: string; email: string };
      committedAt?: string;
    };
  },
) => Promise<{ sha: string }>;

const finishMerge =
  (publish: PublishToMain): JobHandler =>
  async (db, job) => {
    const row = await lockedShare(db, job.accountId, job.payload.shareId);
    if (!row) return;
    const body = readBody(row.body);
    if (!body.merge) return;
    // An approval never authorizes results for another candidate or immutable Git commit.
    const blocked = (await applyCheckPolicy(db, job.accountId, body)) || checksBlockedReason(body);
    if (blocked) {
      body.merge = null;
      for (const slug of changeRepos(body))
        if (!body.mergeResults[slug]?.merged) body.mergeResults[slug] = { merged: false, error: blocked };
      await saveShare(db, row, body);
      return;
    }
    const actor = { userId: body.merge.requestedBy, accountId: job.accountId };
    const markTaskDone = body.merge.markTaskDone ?? true;
    const repos = changeRepos(body);
    let mergedNow = 0;
    for (const slug of repos) {
      if (body.mergeResults[slug]?.merged) continue;
      if (body.interruptMerge && mergedNow > 0) {
        body.mergeResults[slug] = {
          merged: false,
          error: "Connection interrupted before this repository was updated.",
        };
        continue;
      }
      const [found] = await db
        .select()
        .from(repositories)
        .where(and(eq(repositories.accountId, job.accountId), eq(repositories.slug, slug)))
        .for("update");
      const repo = found && boardGit ? await boardGit.hydrate(db, found) : found;
      if (!repo || (!body.gitSnapshots?.[slug] && repo.sha !== body.merge.expected[slug])) {
        body.mergeResults[slug] = { merged: false, error: "Project main changed before this repository was updated." };
        continue;
      }
      const history = {
        ...(((repo.settings as { mainHistory?: Record<string, unknown> }).mainHistory ?? {}) as Record<
          string,
          unknown
        >),
        [repo.sha]: repo.files,
      };
      await db
        .update(repositories)
        .set({
          settings: {
            ...(repo.settings as Record<string, unknown>),
            mainHistory: Object.fromEntries(Object.entries(history).slice(-HISTORY)),
          },
        })
        .where(eq(repositories.id, repo.id));
      const changes = Object.fromEntries(
        (await hydrateReviewChanges(body))
          .filter((c) => c.repo === slug)
          .map((c) => [c.file, c.deleted ? null : c.content]),
      );
      const [mergeTask] = await db.select().from(tasks).where(eq(tasks.id, row.taskId));
      if (!mergeTask) continue;
      let sha: string;
      try {
        ({ sha } = await publish(db, job.accountId, repo.id, changes, {
          reconciled: body.reconcileRepo === slug,
          expectedHead: body.merge.expected[slug],
          snapshot: body.gitSnapshots?.[slug],
          metadata: body.merge.metadata ?? {
            reviewerUserId: actor.userId,
            authorUserId: row.authorUserId,
            taskKey: mergeTask.key,
            taskTitle: mergeTask.title,
            reviewId: row.id,
          },
        }));
      } catch {
        body.mergeResults[slug] = { merged: false, error: "Project main changed before this repository was updated." };
        continue;
      }
      // Desks: each successful published repository emits even on a partial merge.
      await schedule(db, {
        accountId: job.accountId,
        kind: "desks.mainChanged",
        payload: { projectId: row.projectId, repoId: repo.id, sha, paths: Object.keys(changes) },
      });
      await advanceSourceBase(db, row, slug, sha, changes);
      body.mergeResults[slug] = { merged: true, sha };
      mergedNow++;
    }
    body.interruptMerge = false;
    body.merge = null;
    const complete = repos.every((slug) => body.mergeResults[slug]?.merged);
    await saveShare(db, row, body, complete ? "merged" : "review");
    const [task] = await db.select().from(tasks).where(eq(tasks.id, row.taskId)).for("update");
    if (!task) return;
    await appendTaskEvent(db, actor, row.projectId, row.taskId, complete ? "merged" : "merge-partial", {
      shareId: row.id,
      repositories: mergedNow,
    });
    await setTaskStatus(db, actor, task, complete && markTaskDone ? "done" : "review", "merge");
    if (complete)
      await schedule(db, { accountId: job.accountId, kind: "repos.finishReviewMirror", payload: { shareId: row.id } });
    // Product loop
    if (complete)
      await schedule(db, { accountId: job.accountId, kind: "product.merged", payload: { shareId: row.id } });
  };

export const boardJobs = (publish: PublishToMain, runLive?: ReviewChecksRunner): Record<string, JobHandler> => ({
  "board.checks": finishChecks(runLive),
  "board.merge": finishMerge(publish),
});
