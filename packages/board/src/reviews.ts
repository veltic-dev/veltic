import {
  projectAccessCondition,
  redactSecretData,
  requireProjectMember,
  requireProjectRole,
  resolveRedactionSecrets,
  schedule,
  schema,
  type Executor,
} from "@veltic/db";
import {
  notFound,
  staleRevision,
  isBinaryFile,
  type AuthContext,
  type Review,
  type ReviewChange,
  type ReviewWaiting,
  type SharedChange,
  type RubricCheck,
  type RubricScreenshot,
  type ReviewComment,
} from "@veltic/shared";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { appendTaskEvent, badRequest, sharedChanges, tasks, type Ctx, type TaskRow } from "./common.ts";
import { boardGit, baseRevision, type ReviewGitSnapshot } from "./git.ts";
import { applyCheckPolicy } from "./check-policy.ts";
import { candidateOf, reviewFileDiff } from "./diff.ts";

/* Review snapshots: explicitly published, immutable file selections with candidate-bound
   checks, shared discussion and a control-plane merge that checks each repository's exact
   head. Merges publish Git through the injected service; mock checks remain scripted jobs. */
const { repositories, agentWorkspaces, user } = schema;
export type ShareRow = typeof sharedChanges.$inferSelect;
const reviewSecrets = (db: Executor, row: ShareRow) =>
  resolveRedactionSecrets(db, {
    accountId: row.accountId,
    projectId: row.projectId,
    ownerUserId: row.authorUserId,
    workspaceId: row.sourceWorkspaceId ?? undefined,
  });
type CheckStatus = "passed" | "failed" | "neutral" | "pending" | "running";

export interface StoredCheck {
  github?: { updatedAt: string; completed: boolean };
  detailsUrl?: string;
  rubric?: RubricCheck;
  declarationMissing?: boolean;
  command?: string;
  repoId?: string;
  checkId?: string;
  required?: boolean;
  name: string;
  status: CheckStatus;
  output: string;
  candidate: string;
  /* The scripted outcome a run of this candidate produces. */
  result: "passed" | "failed";
  mode?: "live";
  snapshotShas?: Record<string, string>;
}
export interface StoredComment {
  id: string;
  authorUserId: string;
  text: string;
  file: string;
  request: boolean;
  resolved: boolean;
  addressed: boolean;
  response: string | null;
  external?: ReviewComment["external"];
}
export interface ReviewBody {
  rubricTask?: { title: string; description: string; criteria: string[] };
  previewScreenshots?: Array<RubricScreenshot & { candidate: string; snapshotShas: Record<string, string> }>;
  githubMirrorPending?: boolean;
  githubMirrorError?: string | null;
  githubMirrorBranch?: string;
  replaces?: string | null;
  checksRunId?: string;
  gitSnapshots?: Record<string, ReviewGitSnapshot>;
  version: number;
  candidate: string;
  changes: ReviewChange[];
  checkRuns: StoredCheck[];
  comments: StoredComment[];
  mergeResults: Record<string, { merged: boolean; sha?: string; error?: string }>;
  interruptMerge?: boolean;
  merge?: {
    expected: Record<string, string>;
    requestedBy: string;
    markTaskDone?: boolean;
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
  } | null;
  replacedBy?: string | null;
  reconcileRepo?: string | null;
}

export function compactReviewChanges(changes: ReviewChange[]): ReviewChange[] {
  let bytes = 0;
  const inline = (content: string) => {
    const size = Buffer.byteLength(content);
    if (!isBinaryFile(content) && size <= 256 * 1024 && bytes + size <= 2 * 1024 * 1024) {
      bytes += size;
      return { content };
    }
    return { content: "", hash: createHash("sha256").update(content).digest("hex") };
  };
  return changes.map((change) => {
    const current = inline(change.content);
    const base = inline(change.base);
    return {
      ...change,
      content: current.content,
      base: base.content,
      ...(current.hash ? { contentHash: current.hash } : {}),
      ...(base.hash ? { baseHash: base.hash } : {}),
    };
  });
}

export async function hydrateReviewChanges(body: ReviewBody): Promise<ReviewChange[]> {
  const stored = new Map(
    await Promise.all(
      Object.entries(body.gitSnapshots ?? {}).map(async ([repo, snapshot]) => {
        const paths = body.changes
          .filter((change) => change.repo === repo && (change.contentHash || change.baseHash))
          .map((change) => change.file);
        return [repo, paths.length && boardGit ? await boardGit.files(snapshot, paths) : null] as const;
      }),
    ),
  );
  return body.changes.map((change) => {
    const files = stored.get(change.repo);
    if ((change.contentHash || change.baseHash) && !files) throw notFound("Review Git content");
    return {
      ...change,
      content: change.contentHash ? (files?.files[change.file] ?? "") : change.content,
      base: change.baseHash ? (files?.base[change.file] ?? "") : change.base,
    };
  });
}

/* Bodies seeded from the mockups carry only their changes and a check summary. */
export function readBody(raw: unknown): ReviewBody {
  const b = (raw ?? {}) as Partial<ReviewBody> & { checks?: { passed: number; failed: number } | null };
  const changes = b.changes ?? [];
  const candidate = b.candidate ?? candidateOf(changes);
  const checkRuns = b.checkRuns?.flatMap((check): StoredCheck[] => {
    if (check.mode !== "live" || !check.output?.startsWith("No review checks are declared.")) return [check];
    const missing = Object.entries(b.gitSnapshots ?? {}).find(
      ([, snapshot]) => !b.checkRuns?.some((run) => run.repoId === snapshot.repoId),
    );
    if (!missing) return [check];
    return [
      {
        ...check,
        name: `${missing[0]}: No checks yet`,
        status: "pending",
        declarationMissing: true,
        repoId: missing[1].repoId,
      },
    ];
  });
  return {
    githubMirrorPending: b.githubMirrorPending,
    githubMirrorError: b.githubMirrorError,
    githubMirrorBranch: b.githubMirrorBranch,
    replaces: b.replaces,
    rubricTask: b.rubricTask,
    previewScreenshots: b.previewScreenshots,
    checksRunId: b.checksRunId,
    gitSnapshots: b.gitSnapshots,
    version: b.version ?? 1,
    candidate,
    changes,
    checkRuns:
      checkRuns ??
      (liveReviewChecks()
        ? []
        : [
            {
              name: "Typecheck",
              status: "passed",
              result: "passed",
              output: "pnpm typecheck\nNo type errors (recorded demo result).",
              candidate,
            },
            {
              name: "Browser flow",
              status: b.checks?.failed ? "failed" : b.checks ? "passed" : "pending",
              result: b.checks?.failed ? "failed" : "passed",
              output: b.checks
                ? "Recorded scripted checks for these published files. No live runner is connected."
                : "Run the checks for this candidate before merging.",
              candidate,
            },
          ]),
    comments: b.comments ?? [],
    mergeResults: b.mergeResults ?? {},
    interruptMerge: b.interruptMerge ?? false,
    merge: b.merge ?? null,
    replacedBy: b.replacedBy ?? null,
    reconcileRepo: b.reconcileRepo ?? null,
  };
}

export const changeRepos = (body: ReviewBody) => [...new Set(body.changes.map((c) => c.repo))];

// Sandbox review checks
export const liveReviewChecks = () => process.env.MODEL_MODE === "live";
export function checksMatchSnapshots(body: ReviewBody) {
  const live = liveReviewChecks() || body.checkRuns.some((c) => c.mode === "live" && !c.github);
  if (!live && !body.checkRuns.some((check) => check.rubric || check.github)) return true;
  const snapshots = Object.entries(body.gitSnapshots ?? {});
  const repos = changeRepos(body);
  return (
    snapshots.length === repos.length &&
    snapshots.length > 0 &&
    repos.every((slug) => body.gitSnapshots?.[slug]) &&
    body.checkRuns.every(
      (check) =>
        (!live && !check.rubric && !check.github) ||
        ((check.mode === "live" || Boolean(check.rubric) || Boolean(check.github)) &&
          Object.keys(check.snapshotShas ?? {}).length === snapshots.length &&
          snapshots.every(([slug, snapshot]) => check.snapshotShas?.[slug] === snapshot.sha)),
    )
  );
}
export function checksBlockedReason(body: ReviewBody) {
  if (
    candidateOf(body.changes) !== body.candidate ||
    body.checkRuns.some((c) => c.candidate !== body.candidate) ||
    !checksMatchSnapshots(body)
  )
    return "Checks are outdated. Run checks for this candidate.";
  if (body.checkRuns.some((c) => c.required !== false && c.status === "running"))
    return "Checks are running for this candidate.";
  if (!body.checkRuns.length || body.checkRuns.some((c) => c.required !== false && c.status !== "passed"))
    return "Required checks must pass for this candidate before merge.";
  return "";
}

export async function repoHeads(db: Executor, accountId: string, slugs: string[]) {
  if (!slugs.length) return new Map<string, typeof repositories.$inferSelect>();
  const rows = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.accountId, accountId), inArray(repositories.slug, slugs)));
  const real = await Promise.all(rows.map((r) => (boardGit ? boardGit.hydrate(db, r) : r)));
  return new Map(real.map((r) => [r.slug, r]));
}

export function isStale(body: ReviewBody, heads: Map<string, typeof repositories.$inferSelect>) {
  return body.changes.some(
    (c) => !body.mergeResults[c.repo]?.merged && heads.get(c.repo)?.sha !== baseRevision(heads.get(c.repo), c.baseSha),
  );
}

/* Why a snapshot can't merge right now, or "" when it can. */
export function blockedReason(status: string, body: ReviewBody, heads: Map<string, typeof repositories.$inferSelect>) {
  if (status === "closed") return "This review is closed.";
  if (status === "superseded") return "A newer snapshot replaces this version.";
  if (status === "merged") return "";
  if (body.merge) return "Merging into project main…";
  if (isStale(body, heads))
    return "Project main changed since this snapshot. Update in a private workspace and publish a new version.";
  const open = body.comments.filter((c) => c.request && !c.resolved);
  if (open.length)
    return open.every((c) => c.addressed)
      ? "The revised snapshot is awaiting reviewer confirmation. Resolve the addressed threads before merging."
      : "Changes requested. Address the open review threads and publish a revised snapshot.";
  return checksBlockedReason(body);
}

/* The author's own private workspace for a snapshot, if they still have one. Never
   resolved for anyone else. */
export async function ownSource(db: Executor, ctx: AuthContext, row: ShareRow, body: ReviewBody) {
  if (row.authorUserId !== ctx.userId) return null;
  const owned = await db
    .select({ workspace: agentWorkspaces })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(agentWorkspaces.projectId, row.projectId),
      ),
    )
    .orderBy(asc(agentWorkspaces.id));
  const workspaces = owned.map((o) => o.workspace);
  const repos = changeRepos(body);
  return (
    workspaces.find((w) => w.id === row.sourceWorkspaceId) ??
    workspaces.find(
      (w) => w.taskId === row.taskId && repos.every((r) => ((w.body as { repos?: string[] }).repos ?? []).includes(r)),
    ) ??
    null
  );
}

async function materializeGit(db: Executor, row: ShareRow, body: ReviewBody) {
  if (!body.gitSnapshots && boardGit && body.changes.length)
    body.gitSnapshots = await boardGit.snapshot(
      db,
      { id: row.sourceWorkspaceId ?? `review-${row.id}`, projectId: row.projectId, accountId: row.accountId },
      body.changes,
      row.id,
      { retainLegacy: true },
    );
  return body;
}

export async function toReview(db: Executor, ctx: AuthContext, row: ShareRow, taskKey: string): Promise<Review> {
  const body = await materializeGit(db, row, readBody(row.body));
  const heads = await repoHeads(db, ctx.accountId, changeRepos(body));
  const source = await ownSource(db, ctx, row, body);
  const status = row.status as Review["status"];
  const policyBlocked = await applyCheckPolicy(db, ctx.accountId, body);
  const blocked = policyBlocked || blockedReason(status, body, heads);
  const stale = status === "review" && isStale(body, heads);
  const merged = status === "merged";
  const archived = status === "superseded" || status === "closed";
  const partial = Object.values(body.mergeResults).some((r) => r.merged) && !merged;
  const checksRunning = body.checkRuns.some((c) => c.status === "running");
  const requests = body.comments.some((c) => c.request && !c.resolved);
  const label = merged
    ? "Merged into main"
    : status === "closed"
      ? "Review closed"
      : archived
        ? "Replaced by a newer snapshot"
        : body.merge
          ? "Merging…"
          : partial
            ? "Partially merged"
            : stale
              ? "Base moved"
              : requests
                ? "Changes requested"
                : checksRunning
                  ? "Checks running"
                  : blocked
                    ? "Checks need attention"
                    : "Ready to merge";
  const gitFiles = new Map(
    await Promise.all(
      Object.entries(body.gitSnapshots ?? {}).map(
        async ([slug, snapshot]) =>
          [
            slug,
            boardGit
              ? await boardGit.files(
                  snapshot,
                  body.changes.filter((change) => change.repo === slug).map((change) => change.file),
                )
              : null,
          ] as const,
      ),
    ),
  );
  const current = candidateOf(body.changes);
  const review: Review = {
    id: row.id,
    projectId: row.projectId,
    taskId: row.taskId,
    taskKey,
    otherOpenReviews: (
      await db
        .select({ id: sharedChanges.id })
        .from(sharedChanges)
        .where(
          and(
            eq(sharedChanges.accountId, row.accountId),
            eq(sharedChanges.taskId, row.taskId),
            eq(sharedChanges.status, "review"),
            ne(sharedChanges.id, row.id),
          ),
        )
    ).length,
    authorUserId: row.authorUserId,
    status,
    version: body.version,
    candidate: body.candidate,
    createdAt: row.createdAt.toISOString(),
    files: body.changes.map((c) => {
      const stored = gitFiles.get(c.repo);
      return {
        repo: c.repo,
        file: c.file,
        ...reviewFileDiff(
          stored?.base[c.file] ?? c.base,
          c.deleted ? "" : (stored?.files[c.file] ?? c.content),
          c.file,
        ),
      };
    }),
    repos: changeRepos(body).map((slug) => {
      const result = body.mergeResults[slug];
      const baseSha = baseRevision(heads.get(slug), body.changes.find((c) => c.repo === slug)?.baseSha ?? "");
      const headSha = heads.get(slug)?.sha ?? "";
      return {
        slug,
        baseSha,
        headSha,
        stale: !result?.merged && headSha !== baseSha,
        merged: Boolean(result?.merged),
        mergedSha: result?.sha ?? null,
        error: result?.error ?? null,
      };
    }),
    githubMirrorPending: Boolean(body.githubMirrorPending),
    githubMirrorError: body.githubMirrorError ?? null,
    githubPullRequests: (
      await db
        .select()
        .from(schema.githubReviewMirrors)
        .where(
          and(
            eq(schema.githubReviewMirrors.accountId, row.accountId),
            eq(schema.githubReviewMirrors.projectId, row.projectId),
            eq(schema.githubReviewMirrors.shareId, row.id),
          ),
        )
    ).flatMap((m) =>
      m.prNumber && m.url
        ? [
            {
              repoId: m.repositoryId,
              number: m.prNumber,
              url: m.url,
              state: m.state as "draft" | "open" | "merged" | "closed",
              headSha: m.headSha,
            },
          ]
        : [],
    ),
    missingChecks: Object.entries(body.gitSnapshots ?? {}).flatMap(([slug, snapshot]) =>
      body.checkRuns.some((c) => c.declarationMissing && c.repoId === snapshot.repoId)
        ? [{ slug, repoId: snapshot.repoId }]
        : [],
    ),
    checks: body.checkRuns
      .filter((c) => !c.declarationMissing)
      .map((c) => ({
        ...(c.rubric ? { rubric: c.rubric } : {}),
        detailsUrl: c.detailsUrl ?? null,
        command: c.command ?? null,
        snapshotShas: c.snapshotShas ?? null,
        name: c.name,
        required: c.required !== false,
        status: c.status,
        output: c.output,
        candidate: c.candidate,
        outdated: c.candidate !== body.candidate || current !== body.candidate || !checksMatchSnapshots(body),
      })),
    checksRunning,
    comments: body.comments.map((c) => ({
      id: c.id,
      authorUserId: c.authorUserId,
      text: c.text,
      file: c.file,
      request: c.request,
      resolved: c.resolved,
      addressed: c.addressed,
      response: c.response,
      ...(c.external ? { external: c.external } : {}),
    })),
    merging: Boolean(body.merge),
    interruptArmed: Boolean(body.interruptMerge),
    partial,
    stale,
    blocked,
    label,
    tone: merged ? "done" : blocked || partial ? "waiting" : "running",
    source: source ? { workspaceId: source.id, name: source.name } : null,
    revision: row.revision,
  };
  return redactSecretData(review, await reviewSecrets(db, row));
}

/* A task's snapshots, the current ones first and replaced versions last. */
export async function reviewsForTask(db: Executor, ctx: AuthContext, task: TaskRow) {
  const rows = await db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.taskId, task.id), eq(sharedChanges.accountId, ctx.accountId)))
    .orderBy(asc(sharedChanges.createdAt), asc(sharedChanges.id));
  const views = await Promise.all(rows.map((r) => toReview(db, ctx, r, task.key)));
  return views.sort((a, b) => Number(a.status === "superseded") - Number(b.status === "superseded"));
}

export async function listSharedChanges({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<SharedChange[]> {
  await requireProjectMember(db, ctx, input.projectId);
  const rows = await db
    .select({ change: sharedChanges, taskKey: tasks.key })
    .from(sharedChanges)
    .innerJoin(tasks, eq(tasks.id, sharedChanges.taskId))
    .where(and(eq(sharedChanges.projectId, input.projectId), eq(sharedChanges.accountId, ctx.accountId)))
    .orderBy(asc(sharedChanges.createdAt), asc(sharedChanges.id));
  return rows.map(({ change: c, taskKey }) => {
    const body = readBody(c.body);
    return {
      id: c.id,
      projectId: c.projectId,
      taskId: c.taskId,
      taskKey,
      authorUserId: c.authorUserId,
      status: c.status as SharedChange["status"],
      files: body.changes.length,
      version: body.version,
      revision: c.revision,
      updatedAt: c.updatedAt.toISOString(),
    };
  });
}

/* Snapshots other members published in your projects that still wait for review. */
export async function reviewsWaiting(
  { db, ...ctx }: Ctx,
  input: { projectId?: string | undefined },
): Promise<ReviewWaiting[]> {
  const rows = await db
    .select({ change: sharedChanges, task: tasks, authorName: user.name })
    .from(sharedChanges)
    .innerJoin(tasks, eq(tasks.id, sharedChanges.taskId))
    .innerJoin(user, eq(user.id, sharedChanges.authorUserId))
    .where(
      and(
        eq(sharedChanges.accountId, ctx.accountId),
        projectAccessCondition(ctx, sharedChanges.projectId),
        eq(sharedChanges.status, "review"),
        ne(sharedChanges.authorUserId, ctx.userId),
        input.projectId ? eq(sharedChanges.projectId, input.projectId) : undefined,
      ),
    )
    .orderBy(asc(sharedChanges.createdAt));
  return rows.map(({ change, task, authorName }) => {
    const body = readBody(change.body);
    const rubric = body.checkRuns.find((check) => check.rubric && check.candidate === body.candidate);
    return {
      id: change.id,
      projectId: change.projectId,
      taskId: task.id,
      taskKey: task.key,
      taskTitle: task.title,
      authorUserId: change.authorUserId,
      authorName,
      files: body.changes.length,
      ...(rubric ? { rubricSummary: rubric.name } : {}),
    };
  });
}

/* A snapshot the caller can see, with its task; NOT_FOUND otherwise. */
export async function memberShare(db: Executor, ctx: AuthContext, shareId: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, ctx.accountId)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("Snapshot");
  await requireProjectMember(db, ctx, row.projectId);
  const [task] = await db.select().from(tasks).where(eq(tasks.id, row.taskId));
  if (!task) throw notFound("Snapshot");
  return { row, task, body: await materializeGit(db, row, readBody(row.body)) };
}

export async function saveShare(db: Executor, row: ShareRow, body: ReviewBody, status = row.status) {
  const safe = redactSecretData(body, await reviewSecrets(db, row));
  const [saved] = await db
    .update(sharedChanges)
    .set({ body: safe, status, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(sharedChanges.id, row.id))
    .returning();
  if (!saved) throw notFound("Snapshot");
  return saved;
}

export async function getSharedChange({ db, ...ctx }: Ctx, input: { shareId: string }) {
  const { row, task } = await memberShare(db, ctx, input.shareId);
  return toReview(db, ctx, row, task.key);
}

const openForReview = (row: ShareRow) => {
  if (row.status === "closed") throw badRequest("This review is closed.");
  if (row.status === "merged") throw badRequest("This snapshot is already merged.");
  if (row.status === "superseded") throw badRequest("A newer snapshot replaces this version.");
};

export async function commentOnReview(
  { db, ...ctx }: Ctx,
  input: { shareId: string; text: string; file: string; request: boolean },
) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  openForReview(row);
  const file = body.changes.some((c) => `${c.repo} / ${c.file}` === input.file) ? input.file : "";
  body.comments.push({
    id: randomUUID(),
    authorUserId: ctx.userId,
    text: input.text,
    file,
    request: input.request,
    resolved: false,
    addressed: false,
    response: null,
  });
  const saved = await saveShare(db, row, body);
  await appendTaskEvent(db, ctx, row.projectId, row.taskId, "review-comment", {
    shareId: row.id,
    request: input.request,
  });
  return toReview(db, ctx, saved, task.key);
}

export async function resolveReviewThread({ db, ...ctx }: Ctx, input: { shareId: string; commentId: string }) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  openForReview(row);
  const comment = body.comments.find((c) => c.id === input.commentId);
  if (!comment) throw notFound("Review thread");
  if (comment.authorUserId !== ctx.userId)
    throw badRequest("The reviewer can resolve their thread, or the author can address it in a revised snapshot.");
  comment.resolved = true;
  const saved = await saveShare(db, row, body);
  return toReview(db, ctx, saved, task.key);
}

/* Checks run against the snapshot's exact candidate; a job reports the result. */
export async function runReviewChecks({ db, ...ctx }: Ctx, input: { shareId: string; expectedRevision: number }) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  if (row.revision !== input.expectedRevision) throw staleRevision("This snapshot");
  openForReview(row);
  if (candidateOf(body.changes) !== body.candidate)
    throw badRequest("Snapshot content changed unexpectedly. Publish a new immutable snapshot.");
  body.checksRunId = randomUUID();
  const rubricChecks = body.checkRuns.filter((c) => c.rubric || c.github);
  body.checkRuns = liveReviewChecks()
    ? [
        {
          name: "Review checks",
          candidate: body.candidate,
          status: "running",
          result: "passed",
          mode: "live",
          snapshotShas: Object.fromEntries(Object.entries(body.gitSnapshots ?? {}).map(([slug, s]) => [slug, s.sha])),
          output: "Queued checks for the immutable review snapshot.",
        },
      ]
    : body.checkRuns
        .filter((c) => !c.rubric && !c.github)
        .map((c) => ({ ...c, candidate: body.candidate, status: "running" }));
  body.checkRuns.push(...rubricChecks);
  const saved = await saveShare(db, row, body);
  await schedule(db, {
    accountId: ctx.accountId,
    kind: "board.checks",
    payload: { shareId: row.id, candidate: body.candidate, runId: body.checksRunId },
    delayMs: 1200,
  });
  return toReview(db, ctx, saved, task.key);
}

/* Merge is user-authorized and checked by the control plane: every unmerged repository's
   head must still be the snapshot's base, threads resolved and candidate checks passed.
   The job re-checks each head before it writes. */
export async function mergeReview(
  { db, ...ctx }: Ctx,
  input: { shareId: string; expectedRevision: number; markTaskDone?: boolean },
) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  if (row.revision !== input.expectedRevision) throw staleRevision("This snapshot");
  if (row.status === "merged" || body.merge) return toReview(db, ctx, row, task.key);
  const heads = await repoHeads(db, ctx.accountId, changeRepos(body));
  const blocked = (await applyCheckPolicy(db, ctx.accountId, body)) || blockedReason(row.status, body, heads);
  if (blocked) throw badRequest(blocked);
  const people = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(inArray(user.id, [ctx.userId, row.authorUserId]));
  const author = people.find((p) => p.id === row.authorUserId);
  const committer = people.find((p) => p.id === ctx.userId);
  if (!author || !committer) throw notFound("Review participant");
  body.merge = {
    requestedBy: ctx.userId,
    metadata: {
      reviewerUserId: ctx.userId,
      authorUserId: row.authorUserId,
      taskKey: task.key,
      taskTitle: task.title,
      reviewId: row.id,
      frozenAuthor: { name: author.name, email: author.email },
      frozenCommitter: { name: committer.name, email: committer.email },
      committedAt: new Date().toISOString(),
    },
    markTaskDone:
      input.markTaskDone ??
      (
        await db
          .select({ id: sharedChanges.id })
          .from(sharedChanges)
          .where(
            and(
              eq(sharedChanges.accountId, row.accountId),
              eq(sharedChanges.taskId, row.taskId),
              eq(sharedChanges.status, "review"),
              ne(sharedChanges.id, row.id),
            ),
          )
      ).length === 0,
    expected: Object.fromEntries(
      changeRepos(body)
        .filter((slug) => !body.mergeResults[slug]?.merged)
        .map((slug) => [slug, heads.get(slug)?.sha ?? ""]),
    ),
  };
  const saved = await saveShare(db, row, body);
  await schedule(db, { accountId: ctx.accountId, kind: "board.merge", payload: { shareId: row.id }, delayMs: 700 });
  return toReview(db, ctx, saved, task.key);
}

export async function interruptReviewMerge({ db, ...ctx }: Ctx, input: { shareId: string }) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  openForReview(row);
  body.interruptMerge = true;
  const saved = await saveShare(db, row, body);
  return toReview(db, ctx, saved, task.key);
}

// Closing a shared review never discards its source workspace.
export async function closeReview({ db, ...ctx }: Ctx, input: { shareId: string; expectedRevision: number }) {
  const { row, task, body } = await memberShare(db, ctx, input.shareId, { lock: true });
  if (row.authorUserId !== ctx.userId) await requireProjectRole(db, ctx, row.projectId, "admin");
  if (row.revision !== input.expectedRevision) throw staleRevision("This snapshot");
  if (row.status === "closed") return toReview(db, ctx, row, task.key);
  openForReview(row);
  if (body.merge) throw badRequest("Wait for the current merge to finish before closing this review.");
  const saved = await saveShare(db, row, body, "closed");
  await schedule(db, { accountId: row.accountId, kind: "repos.finishReviewMirror", payload: { shareId: row.id } });
  await appendTaskEvent(db, ctx, row.projectId, task.id, "review-closed", { shareId: row.id });
  return toReview(db, ctx, saved, task.key);
}
