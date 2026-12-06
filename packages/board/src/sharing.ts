import { admitWorkspaceStart, effectiveProjectMembers, enqueueNotification, schedule } from "@veltic/db";
import {
  projectAccessCondition,
  redactSecretData,
  requireOwnWorkspace,
  requireProjectMember,
  resolveRedactionSecrets,
  schema,
  type Executor,
} from "@veltic/db";
import {
  MANAGED_TARGET,
  isBinaryFile,
  notFound,
  staleRevision,
  type ApplyFeedbackResult,
  type AuthContext,
  type ReconcilePlan,
  type Resolution,
  type ReviewChange,
  type ShareableChanges,
  type TaskAgent,
  type WorkspaceFileManifest,
} from "@veltic/shared";
import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { appendTaskEvent, badRequest, clone, setTaskStatus, sharedChanges, tasks, type Ctx } from "./common.ts";
import { boardGit, boardWorkspaceStorage, baseRevision } from "./git.ts";
import { candidateOf, reviewFileDiff } from "./diff.ts";
import {
  changeRepos,
  memberShare,
  ownSource,
  readBody,
  repoHeads,
  saveShare,
  toReview,
  hydrateReviewChanges,
  compactReviewChanges,
  type ReviewBody,
  type ShareRow,
  type StoredCheck,
} from "./reviews.ts";
import { insertTask } from "./tasks.ts";
import { assertSecretFreeReview } from "./secrets.ts";
import { queueRubricGrade } from "./rubrics.ts";

/* The bridge between a developer's private workspace and the shared review: publishing
   selected files, sending selected feedback back to the author's own agent, and private
   reconciliation when project main or GitHub moved. Everything here reads or writes only
   the caller's own workspaces; published main never changes outside a merge. */
const { agentWorkspaces, agentEvents, repositories, user } = schema;
type WorkspaceRow = typeof agentWorkspaces.$inferSelect;
type Files = Record<string, string>;
type Heads = Awaited<ReturnType<typeof repoHeads>>;
interface FileRef {
  repo: string;
  file: string;
}
export interface WorkspaceBody {
  repos?: string[];
  files?: Record<string, Files>;
  fileManifest?: WorkspaceFileManifest;
  baseSha?: Record<string, string>;
  gitBaseSha?: Record<string, string>;
  fileWarnings?: Array<{ repo: string; file: string; size: number; limit: number; reason: string }>;
  deletedFiles?: Record<string, string[]>;
  product?: { phase?: string; check?: string; failure?: string };
  checkpoints?: unknown[];
  rvFeedback?: { shareId: string; comments: string[]; checks: string[] };
  rvReplaces?: string;
  rvAddressed?: string[];
  rvShareSelection?: FileRef[];
  rvManualFeedback?: { shareId: string; repo: string; file: string; original: string };
  rvReconcileRepo?: string;
  [key: string]: unknown;
}
const bodyOf = (w: WorkspaceRow) => clone((w.body ?? {}) as WorkspaceBody);
const filesOf = (repo: { files: unknown } | undefined) => (repo?.files ?? {}) as Files;

export async function workingOverlay(w: WorkspaceRow, body: WorkspaceBody, repo: string, heads: Heads) {
  const files = { ...body.files?.[repo] };
  const row = heads.get(repo);
  for (const [file, metadata] of Object.entries(body.fileManifest?.[repo] ?? {})) {
    if (!metadata.changed || file in files || body.deletedFiles?.[repo]?.includes(file)) continue;
    const content =
      row && metadata.storage === "git" && metadata.gitSha
        ? await boardGit?.workingFile?.(row, w.id, file, metadata.gitSha)
        : null;
    if (content === null || content === undefined)
      throw badRequest(
        `The working copy of ${repo}/${file} is unavailable. Wait for its private Git checkpoint before reconciling.`,
      );
    files[file] = content;
  }
  return files;
}

async function lockOwn(db: Executor, ctx: AuthContext, workspaceId: string) {
  return requireOwnWorkspace(db, ctx, workspaceId, { lock: true });
}
async function saveWorkspace(db: Executor, w: WorkspaceRow, body: WorkspaceBody, taskId = w.taskId) {
  const compact = boardWorkspaceStorage ? await boardWorkspaceStorage(db, w, body) : body;
  const safe = redactSecretData(compact, await resolveRedactionSecrets(db, { ...w, workspaceId: w.id }));
  const [saved] = await db
    .update(agentWorkspaces)
    .set({ body: safe, taskId, revision: w.revision + 1, updatedAt: new Date() })
    .where(eq(agentWorkspaces.id, w.id))
    .returning();
  if (!saved) throw notFound("Workspace");
  return saved;
}
async function agentEvent(db: Executor, w: WorkspaceRow, kind: string, text: string) {
  const [last] = await db
    .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, w.id));
  await db.insert(agentEvents).values({
    accountId: w.accountId,
    workspaceId: w.id,
    ownerUserId: w.ownerUserId,
    seq: Number(last?.seq ?? 0) + 1,
    kind,
    text,
  });
}
function checkpoint(body: WorkspaceBody, label: string) {
  const list = [...(body.checkpoints ?? [])];
  list.push({
    id: `checkpoint-${randomUUID().slice(0, 8)}`,
    label,
    time: new Date().toISOString(),
    files: clone(body.files ?? {}),
    fileManifest: clone(body.fileManifest ?? {}),
    baseSha: clone(body.baseSha ?? {}),
  });
  body.checkpoints = list.slice(-16);
}

/* Files in the workspace that differ from the published revision it is based on, edits to
   existing files before new ones. A file that only changed on main since then is not the
   developer's change. */
async function workspaceChanges(db: Executor, w: WorkspaceRow, body: WorkspaceBody) {
  const heads = await repoHeads(db, w.accountId, body.repos ?? []);
  const changes = (
    await Promise.all(
      (body.repos ?? [])
        .filter((slug) => heads.get(slug)?.projectId === w.projectId)
        .map(async (repo) => {
          const row = heads.get(repo)!;
          const manifest = body.fileManifest?.[repo] ?? {};
          const files = { ...body.files?.[repo] };
          const selected = [
            ...new Set([
              ...Object.keys(files),
              ...Object.keys(manifest).filter((file) => manifest[file]?.changed),
              ...(body.deletedFiles?.[repo] ?? []),
            ]),
          ].filter((file) => {
            const metadata = manifest[file];
            return (
              file in files ||
              body.deletedFiles?.[repo]?.includes(file) ||
              !metadata?.changed ||
              (metadata.storage === "git" && Boolean(metadata.gitSha))
            );
          });
          const base =
            (boardGit
              ? await boardGit.baseFiles(row, body.baseSha?.[repo] ?? row.sha, selected).catch(() => null)
              : null) ??
            cachedBaseFiles(body, repo, heads) ??
            filesOf(row);
          for (const file of selected) {
            if (file in files || body.deletedFiles?.[repo]?.includes(file) || !manifest[file]?.changed) continue;
            const content = await boardGit?.workingFile?.(row, w.id, file, manifest[file]?.gitSha);
            if (content === null || content === undefined)
              throw badRequest(
                `The working copy of ${repo}/${file} is unavailable. Restore its private Git checkpoint before sharing.`,
              );
            files[file] = content;
          }
          return selected
            .sort((a, b) => Number(!(a in base)) - Number(!(b in base)) || a.localeCompare(b))
            .filter(
              (file) =>
                base[file] !== files[file] &&
                (!body.fileWarnings?.some((warning) => warning.repo === repo && warning.file === file) ||
                  manifest[file]?.storage === "git"),
            )
            .map((file) => ({
              repo,
              file,
              content: files[file] ?? "",
              base: base[file] ?? "",
              ...(file in files ? {} : { deleted: true }),
            }));
        }),
    )
  ).flat();
  return { heads, changes };
}

/* The card line for each of your own agents on a project's tasks (mockups-mvp/app.js
   taskAgentLine). Only ever the caller's workspaces. */
export async function myTaskAgents({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<TaskAgent[]> {
  await requireProjectMember(db, ctx, input.projectId);
  const rows = await db
    .select({
      ...getTableColumns(agentWorkspaces),
      body: sql<WorkspaceBody>`case when ${agentWorkspaces.body}->'fileManifest' is not null then ${agentWorkspaces.body} - 'files' - 'checkpoints' - 'publishedBaseFiles' else ${agentWorkspaces.body} end`,
    })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(agentWorkspaces.projectId, input.projectId),
      ),
    )
    .orderBy(asc(agentWorkspaces.id));
  const lines: TaskAgent[] = [];
  for (const w of rows) {
    if (!w.taskId) continue;
    const body = bodyOf(w) as WorkspaceBody & { pauseReason?: string };
    const changes = body.fileManifest
      ? Object.values(body.fileManifest).flatMap((files) => Object.values(files).filter((file) => file.changed))
          .length + Object.values(body.deletedFiles ?? {}).flat().length
      : (await workspaceChanges(db, w, body)).changes.length;
    lines.push({
      workspaceId: w.id,
      taskId: w.taskId,
      name: w.name,
      status: w.status,
      attention:
        w.status === "waiting"
          ? "waiting"
          : w.status === "paused" && body.pauseReason === "limit"
            ? "limit"
            : body.product?.phase === "failed"
              ? "failed"
              : null,
      changes,
    });
  }
  return lines;
}

export async function shareableChanges({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<ShareableChanges> {
  const w = await requireOwnWorkspace(db, ctx, input.workspaceId);
  const body = bodyOf(w);
  const { heads, changes } = await workspaceChanges(db, w, body);
  const selection = body.rvShareSelection;
  const warnings = [
    ...(body.fileWarnings ?? []),
    ...[...heads.values()]
      .filter((repo) => repo.projectId === w.projectId)
      .flatMap((repo) =>
        (
          (repo.settings as { gitFileWarnings?: Array<{ file: string; size: number; limit: number; reason: string }> })
            .gitFileWarnings ?? []
        ).map((warning) => ({ repo: repo.slug, ...warning })),
      ),
  ];
  return {
    workspaceId: w.id,
    workspaceName: w.name,
    projectId: w.projectId,
    taskId: w.taskId,
    files: changes.map((c) => ({
      repo: c.repo,
      file: c.file,
      selected: selection ? selection.some((s) => s.repo === c.repo && s.file === c.file) : true,
      ...reviewFileDiff(c.base, c.content, c.file),
    })),
    warnings: warnings.filter(
      (warning, index) =>
        warnings.findIndex((other) => other.repo === warning.repo && other.file === warning.file) === index,
    ),
  };
}

function workspaceChecks(body: WorkspaceBody, candidate: string): StoredCheck[] {
  const failed = body.product?.phase === "failed";
  return [
    {
      name: "Typecheck",
      command: "tsc --noEmit (simulated)",
      status: "passed",
      result: "passed",
      output: "tsc --noEmit: 0 errors (simulated).",
      candidate,
    },
    {
      name: body.product?.check ?? "App smoke test",
      status: failed ? "failed" : "passed",
      result: failed ? "failed" : "passed",
      output: failed
        ? (body.product?.failure ?? "The scripted check failed for this candidate.")
        : "Expected interaction and resulting app state match (simulated).",
      candidate,
    },
  ];
}

/* Publishes an immutable snapshot of the selected files. A revision prepared from review
   feedback replaces its predecessor on the same task and carries the threads forward,
   marking the ones it addressed; the reviewer still resolves them. */
export async function shareChanges(
  { db, ...ctx }: Ctx,
  input: {
    workspaceId: string;
    taskId: string;
    files: FileRef[];
    expectedRevision?: number | undefined;
    expectedUpdatedAt?: string | undefined;
  },
) {
  const w = await lockOwn(db, ctx, input.workspaceId);
  if (
    (input.expectedRevision !== undefined && w.revision !== input.expectedRevision) ||
    (input.expectedUpdatedAt !== undefined && w.updatedAt.toISOString() !== input.expectedUpdatedAt)
  )
    throw staleRevision("Workspace");
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, input.taskId), eq(tasks.accountId, ctx.accountId), eq(tasks.projectId, w.projectId)))
    .for("update");
  if (!task) throw notFound("Task");
  const body = bodyOf(w);
  const unavailable = input.files.find(({ repo, file }) => {
    const metadata = body.fileManifest?.[repo]?.[file];
    return (
      metadata?.changed &&
      body.files?.[repo]?.[file] === undefined &&
      !body.deletedFiles?.[repo]?.includes(file) &&
      !(metadata.storage === "git" && metadata.gitSha)
    );
  });
  if (unavailable)
    throw badRequest(
      `The working copy of ${unavailable.repo}/${unavailable.file} is still in the sandbox. Wait for its private Git checkpoint before sharing.`,
    );
  const { heads, changes } = await workspaceChanges(db, w, body);
  const selected = changes.filter((c) => input.files.some((f) => f.repo === c.repo && f.file === c.file));
  if (!selected.length) throw badRequest("Choose at least one file to share.");
  if (input.expectedUpdatedAt && selected.length !== input.files.length) throw staleRevision("Selected files");
  const secrets = await resolveRedactionSecrets(db, { ...w, workspaceId: w.id });
  assertSecretFreeReview(selected, secrets);
  const published: ReviewChange[] = selected.map((c) => ({
    repo: c.repo,
    file: c.file,
    base: c.base,
    baseSha: baseRevision(heads.get(c.repo), body.baseSha?.[c.repo] ?? heads.get(c.repo)?.sha ?? ""),
    content: c.content,
    ...(c.deleted ? { deleted: true } : {}),
  }));
  const snapshotId = randomUUID();
  const gitSnapshots = boardGit ? await boardGit.snapshot(db, w, published, snapshotId) : undefined;
  const retained = gitSnapshots ? compactReviewChanges(published) : published;
  const candidate = candidateOf(retained);
  const predecessor = body.rvReplaces ? await replaceable(db, ctx, body.rvReplaces, task.id) : null;
  const addressed = body.rvAddressed ?? [];
  const previous = predecessor ? readBody(predecessor.body) : null;
  const existingSnapshots = await db
    .select({ body: sharedChanges.body })
    .from(sharedChanges)
    .where(and(eq(sharedChanges.taskId, task.id), eq(sharedChanges.accountId, ctx.accountId)));
  const reviewNumber = existingSnapshots.filter((s) => readBody(s.body).version === 1).length + 1;
  const mirrorEnabled = published.some((change) => {
    const repo = heads.get(change.repo);
    return repo?.github && (repo.settings as { reviewMirror?: boolean }).reviewMirror === true;
  });
  const shareBody: ReviewBody = {
    githubMirrorPending: mirrorEnabled,
    githubMirrorBranch: previous?.githubMirrorBranch ?? `veltic/review/${task.key}-${reviewNumber}`,
    replaces: predecessor?.id ?? null,
    ...(task.rubric?.length
      ? { rubricTask: { title: task.title, description: task.description, criteria: task.rubric } }
      : {}),
    gitSnapshots,
    version: previous ? previous.version + 1 : 1,
    candidate,
    changes: retained,
    checkRuns: body.engine === "live" ? [] : workspaceChecks(body, candidate),
    comments: (previous?.comments ?? [])
      .filter((c) => !c.external)
      .map((c) => ({
        ...c,
        addressed: c.addressed || addressed.includes(c.id),
        response: addressed.includes(c.id)
          ? "Updated in this snapshot; please review the revised diff and resolve this thread if addressed."
          : c.response,
      })),
    mergeResults: {},
    interruptMerge: false,
    merge: null,
    replacedBy: null,
    reconcileRepo: body.rvReconcileRepo ?? null,
  };
  const [row] = await db
    .insert(sharedChanges)
    .values({
      id: snapshotId,
      accountId: ctx.accountId,
      projectId: w.projectId,
      taskId: task.id,
      authorUserId: ctx.userId,
      sourceWorkspaceId: w.id,
      status: "review",
      body: redactSecretData(shareBody, secrets),
    })
    .returning();
  if (!row) throw notFound("Snapshot");
  if (shareBody.rubricTask) {
    await queueRubricGrade(db, row, shareBody);
    await db
      .update(sharedChanges)
      .set({ body: redactSecretData(shareBody, secrets) })
      .where(eq(sharedChanges.id, row.id));
    row.body = shareBody;
  }
  if (predecessor && previous) await saveShare(db, predecessor, { ...previous, replacedBy: row.id }, "superseded");
  if (mirrorEnabled)
    await schedule(db, { accountId: ctx.accountId, kind: "repos.mirrorReview", payload: { shareId: row.id } });
  await appendTaskEvent(db, ctx, task.projectId, task.id, "shared", {
    shareId: row.id,
    files: published.length,
    version: shareBody.version,
  });
  await setTaskStatus(db, ctx, task, "review", "shared");
  const recipients = await effectiveProjectMembers(db, ctx.accountId, [task.projectId]);
  for (const recipient of recipients) {
    if (recipient.userId === ctx.userId) continue;
    await enqueueNotification(db, {
      accountId: ctx.accountId,
      ownerUserId: recipient.userId,
      projectId: task.projectId,
      itemId: `review:${row.id}`,
      payload: {
        kind: "reviews",
        shared: true,
        taskId: task.id,
        deskName: "",
        product: task.key,
        title: task.title,
        severity: "p1",
        link: `/projects/${task.projectId}?task=${task.id}`,
      },
    });
  }
  delete body.rvReplaces;
  delete body.rvAddressed;
  delete body.rvReconcileRepo;
  delete body.rvShareSelection;
  body.changesShared = true;
  const saved = await saveWorkspace(db, w, body);
  await agentEvent(
    db,
    saved,
    "system",
    `Shared snapshot ${candidate} on ${task.key}. Only selected files and review replies are project-visible.`,
  );
  return toReview(db, ctx, row, task.key);
}

async function replaceable(db: Executor, ctx: AuthContext, shareId: string, taskId: string) {
  const [row] = await db
    .select()
    .from(sharedChanges)
    .where(
      and(
        eq(sharedChanges.id, shareId),
        eq(sharedChanges.accountId, ctx.accountId),
        projectAccessCondition(ctx, sharedChanges.projectId),
        eq(sharedChanges.authorUserId, ctx.userId),
        eq(sharedChanges.taskId, taskId),
        eq(sharedChanges.status, "review"),
      ),
    )
    .for("update");
  return row ?? null;
}

/* Only the author's own agent can receive feedback, and only what the author selects. */
async function authorShare(db: Executor, ctx: AuthContext, shareId: string) {
  const share = await memberShare(db, ctx, shareId, { lock: true });
  if (share.row.authorUserId !== ctx.userId) throw notFound("Workspace");
  return share;
}

export async function sendReviewFeedback(
  { db, ...ctx }: Ctx,
  input: { shareId: string; commentIds: string[]; checks: string[] },
) {
  const { row, body } = await authorShare(db, ctx, input.shareId);
  if (row.status !== "review") throw badRequest("This snapshot is no longer open for review.");
  const source = await ownSource(db, ctx, row, body);
  if (!source) throw badRequest("Prepare a review workspace first.");
  const comments = body.comments.filter((c) => input.commentIds.includes(c.id) && !c.resolved);
  const checks = body.checkRuns.filter((c) => input.checks.includes(c.name));
  if (!comments.length && !checks.length) throw badRequest("Select review threads or check output first.");
  const w = await lockOwn(db, ctx, source.id);
  const wBody = bodyOf(w);
  wBody.rvFeedback = { shareId: row.id, comments: comments.map((c) => c.id), checks: checks.map((c) => c.name) };
  const saved = await saveWorkspace(db, w, wBody);
  const lines = [...comments.map((c) => c.text), ...checks.map((c) => `${c.name}: ${c.output}`)];
  await agentEvent(db, saved, "user", `Selected feedback from snapshot ${body.candidate}:\n${lines.join("\n")}`);
  return { workspaceId: w.id, workspaceName: w.name, comments: comments.length, checks: checks.length };
}

const PAUSED = ["paused", "stopped", "starting", "failed"];

/* A scripted correction for the demo snapshots; anything else asks the author to write
   the change themselves. */
function scriptedCorrection(content: string) {
  if (content.includes("return saved ? JSON.parse(saved)") && !content.includes("try {"))
    return content.replace(
      "return saved ? JSON.parse(saved) : { period: '7d', event: 'all' };",
      "try {\n      return saved ? JSON.parse(saved) : { period: '7d', event: 'all' };\n    } catch {\n      return { period: '7d', event: 'all' };\n    }",
    );
  if (content.includes("requestSignInLink(email)"))
    return content.replace("requestSignInLink(email)", "requestSignInLink(email.trim())");
  if (content.includes("const { email } = request.body;"))
    return content.replace(
      "const { email } = request.body;",
      "const email = String(request.body.email || '').trim();\n    if (!email.includes('@')) return reply.code(400).send({ error: 'Enter a valid email' });",
    );
  return content;
}

async function feedbackReady(
  db: Executor,
  w: WorkspaceRow,
  body: WorkspaceBody,
  share: { id: string; changes: ReviewChange[] },
) {
  body.rvReplaces = share.id;
  body.rvShareSelection = share.changes.map((c) => ({ repo: c.repo, file: c.file }));
  body.rvAddressed = body.rvFeedback?.comments ?? [];
  delete body.rvFeedback;
  delete body.rvManualFeedback;
  const saved = await saveWorkspace(db, w, body);
  await agentEvent(
    db,
    saved,
    "agent",
    "Prepared a review correction privately. Inspect Changes, then share the revised snapshot. The reviewer still confirms whether their feedback is addressed.",
  );
}

async function pendingFeedback(db: Executor, ctx: AuthContext, w: WorkspaceRow, body: WorkspaceBody) {
  const shareId = body.rvFeedback?.shareId;
  if (!shareId) throw badRequest("No review feedback is waiting in this workspace.");
  const [row] = await db
    .select()
    .from(sharedChanges)
    .where(
      and(
        eq(sharedChanges.id, shareId),
        eq(sharedChanges.accountId, ctx.accountId),
        projectAccessCondition(ctx, sharedChanges.projectId),
        eq(sharedChanges.authorUserId, ctx.userId),
        eq(sharedChanges.projectId, w.projectId),
      ),
    );
  if (!row) throw notFound("Snapshot");
  const share = readBody(row.body);
  share.changes = await hydrateReviewChanges(share);
  return { row, share };
}

export async function feedbackWorkingChanges(
  changes: ReviewChange[],
  read: (repo: string, file: string) => Promise<string | null>,
): Promise<ReviewChange[]> {
  return Promise.all(
    changes.map(async (change) => {
      const content = await read(change.repo, change.file);
      return { ...change, content: content ?? "", contentHash: undefined, deleted: content === null };
    }),
  );
}

export async function applyReviewFeedback(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; confirm?: string | undefined },
): Promise<ApplyFeedbackResult> {
  const w = await lockOwn(db, ctx, input.workspaceId);
  const body = bodyOf(w);
  const { row, share } = await pendingFeedback(db, ctx, w, body);
  if (PAUSED.includes(w.status))
    return {
      outcome: "blocked",
      message: "Start or resume this workspace before applying feedback. Your selected feedback is retained.",
    };
  const files = (body.files ??= {});
  const heads = await repoHeads(db, w.accountId, [...new Set(share.changes.map((change) => change.repo))]);
  const working = await feedbackWorkingChanges(share.changes, async (repo, file) => {
    if (body.deletedFiles?.[repo]?.includes(file)) return null;
    if (files[repo]?.[file] !== undefined) return files[repo]![file]!;
    const metadata = body.fileManifest?.[repo]?.[file];
    const head = heads.get(repo);
    if (!head || head.projectId !== w.projectId) throw notFound("Repository");
    if (!metadata?.changed) {
      const base = boardGit ? await boardGit.baseFiles(head, body.baseSha?.[repo] ?? head.sha, [file]) : filesOf(head);
      return base[file] ?? null;
    }
    if (metadata.storage === "git" && metadata.gitSha) {
      const content = await boardGit?.workingFile?.(head, w.id, file, metadata.gitSha);
      if (content !== null && content !== undefined) return content;
    }
    throw badRequest(
      `The working copy of ${repo}/${file} is unavailable. Wait for its private Git checkpoint before applying feedback.`,
    );
  });
  const worktree = candidateOf(working);
  const divergent = working.filter(
    (c, i) => c.content !== share.changes[i]?.content || Boolean(c.deleted) !== Boolean(share.changes[i]?.deleted),
  );
  if (divergent.length && input.confirm !== worktree)
    return { outcome: "divergent", worktree, files: divergent.map((c) => `${c.repo} / ${c.file}`) };
  checkpoint(body, "Before applying review feedback");
  for (const c of share.changes) {
    const repoFiles = (files[c.repo] ??= {});
    if (c.deleted) {
      delete repoFiles[c.file];
      (body.deletedFiles ??= {})[c.repo] = [...new Set([...(body.deletedFiles?.[c.repo] ?? []), c.file])];
    } else {
      repoFiles[c.file] = c.content;
      if (body.deletedFiles?.[c.repo])
        body.deletedFiles[c.repo] = body.deletedFiles[c.repo]!.filter((file) => file !== c.file);
    }
  }
  const editable = share.changes.filter(
    (change) => !change.deleted && !isBinaryFile(change.content) && Buffer.byteLength(change.content) <= 256 * 1024,
  );
  const target =
    editable.find((c) => /dashboard/.test(c.file)) ??
    editable.find((c) => /login/.test(c.file)) ??
    editable.find((c) => /auth/.test(c.file)) ??
    editable[0];
  if (target) files[target.repo]![target.file] = scriptedCorrection(files[target.repo]![target.file] ?? "");
  if (!target || share.changes.every((c) => files[c.repo]?.[c.file] === c.content)) {
    const first = target;
    if (!first)
      throw badRequest(
        "This snapshot has no text files available for a correction. Make the change in the workspace and share a new snapshot.",
      );
    body.rvManualFeedback = { shareId: row.id, repo: first.repo, file: first.file, original: first.content };
    await saveWorkspace(db, w, body);
    return { outcome: "manual", repo: first.repo, file: first.file, content: first.content };
  }
  await feedbackReady(db, w, body, { id: row.id, changes: share.changes });
  return { outcome: "applied" };
}

export async function saveReviewCorrection({ db, ...ctx }: Ctx, input: { workspaceId: string; content: string }) {
  const w = await lockOwn(db, ctx, input.workspaceId);
  const body = bodyOf(w);
  const pending = body.rvManualFeedback;
  if (!pending || body.rvFeedback?.shareId !== pending.shareId) throw badRequest("Reopen the review feedback first.");
  const { row, share } = await pendingFeedback(db, ctx, w, body);
  if (PAUSED.includes(w.status)) throw badRequest("Start or resume this workspace before saving the correction.");
  const files = (body.files ??= {});
  let original = files[pending.repo]?.[pending.file];
  const metadata = body.fileManifest?.[pending.repo]?.[pending.file];
  if (original === undefined && metadata?.storage === "git" && metadata.gitSha) {
    const head = (await repoHeads(db, w.accountId, [pending.repo])).get(pending.repo);
    if (head?.projectId === w.projectId)
      original = (await boardGit?.workingFile?.(head, w.id, pending.file, metadata.gitSha)) ?? undefined;
  }
  if (body.deletedFiles?.[pending.repo]?.includes(pending.file) || original !== pending.original)
    throw badRequest("This file changed while editing. Reopen the correction to keep the newer work.");
  if (!input.content.trim() || input.content === pending.original)
    throw badRequest("Make a change to the file before saving a correction.");
  checkpoint(body, "Before manual review correction");
  files[pending.repo]![pending.file] = input.content;
  await feedbackReady(db, w, body, { id: row.id, changes: share.changes });
  return { ok: true as const };
}

/* A fresh private workspace for the author, starting from current published main. */
async function newPrivateWorkspace(
  db: Executor,
  ctx: AuthContext,
  values: { projectId: string; repos: string[]; heads: Heads; taskId: string | null; name: string },
) {
  await admitWorkspaceStart(db, { accountId: ctx.accountId, ownerUserId: ctx.userId }, true);
  const [owner] = await db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
  const slug = `${values.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}`;
  const body: WorkspaceBody = {
    /* cleanup area */
    computeTarget: MANAGED_TARGET,
    repos: values.repos,
    branch: `${(owner?.name ?? "you").toLowerCase()}/${slug}`,
    collaborators: [],
    progress: "Review the proposed reconciliation",
    updated: "Just now",
    usage: { model: 0, compute: 0, limit: 10 },
    files: {},
    baseSha: Object.fromEntries(values.repos.map((r) => [r, values.heads.get(r)?.sha ?? ""])),
    terminals: [
      {
        id: "agent",
        name: "Agent",
        repo: values.repos[0] ?? "",
        command: "agent run",
        status: "running",
        lines: ["Private reconciliation workspace ready (demo)."],
      },
    ],
    shares: [],
    changesShared: false,
  };
  const [row] = await db
    .insert(agentWorkspaces)
    .values({
      accountId: ctx.accountId,
      projectId: values.projectId,
      ownerUserId: ctx.userId,
      taskId: values.taskId,
      slug,
      name: values.name,
      status: "running",
      model: "GPT-6 Astra",
      body,
    })
    .returning();
  if (!row) throw notFound("Workspace");
  await agentEvent(
    db,
    row,
    "system",
    "Private reconciliation workspace created from the current published repositories.",
  );
  return row;
}

export async function prepareReviewWorkspace({ db, ...ctx }: Ctx, input: { shareId: string }) {
  const { row, task, body } = await authorShare(db, ctx, input.shareId);
  if (row.status !== "review") throw badRequest("This snapshot is no longer open for review.");
  const repos = changeRepos(body);
  const heads = await repoHeads(db, ctx.accountId, repos);
  const existing = await ownSource(db, ctx, row, body);
  const w = existing
    ? await lockOwn(db, ctx, existing.id)
    : await newPrivateWorkspace(db, ctx, {
        projectId: row.projectId,
        repos,
        heads,
        taskId: row.taskId,
        name: "Revise shared changes",
      });
  const wBody = bodyOf(w);
  const files = (wBody.files ??= {});
  const baseSha = (wBody.baseSha ??= {});
  for (const c of await hydrateReviewChanges(body)) {
    const repoFiles = (files[c.repo] ??= {});
    if (c.deleted) {
      delete repoFiles[c.file];
      const deleted = (wBody.deletedFiles ??= {});
      deleted[c.repo] = [...new Set([...(deleted[c.repo] ?? []), c.file])];
    } else repoFiles[c.file] = c.content;
    baseSha[c.repo] = c.baseSha;
  }
  await saveWorkspace(db, w, wBody);
  const [saved] = await db
    .update(sharedChanges)
    .set({ sourceWorkspaceId: w.id, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(sharedChanges.id, row.id))
    .returning();
  return toReview(db, ctx, saved ?? row, task.key);
}

/* What the workspace's base revision of a repository looked like, when known. */
function cachedBaseFiles(body: WorkspaceBody | null, slug: string, heads: Heads) {
  const head = heads.get(slug);
  if (!head) return null;
  const sha = body?.baseSha?.[slug] ?? head.sha;
  if (baseRevision(head, sha) === head.sha) return filesOf(head);
  const history = (head.settings as { mainHistory?: Record<string, Files> }).mainHistory ?? {};
  return history[sha] ?? history[baseRevision(head, sha)] ?? null;
}

async function baseFiles(body: WorkspaceBody | null, slug: string, heads: Heads) {
  const head = heads.get(slug);
  if (head && boardGit) return boardGit.baseFiles(head, body?.baseSha?.[slug] ?? head.sha).catch(() => null);
  const history = cachedBaseFiles(body, slug, heads);
  return history ?? null;
}

interface Plan extends ReconcilePlan {
  source: WorkspaceRow | null;
  share: (ShareRow & { taskKey: string }) | null;
  repo: { id: string; slug: string; projectId: string } | null;
  selection: FileRef[];
  projectId: string;
  repoIds: string[];
  heads: Heads;
  mains: Map<string, Files>;
}

async function buildPlan(
  db: Executor,
  ctx: AuthContext,
  input: { shareId?: string | undefined; repoId?: string | undefined },
): Promise<Plan> {
  if (Boolean(input.shareId) === Boolean(input.repoId))
    throw badRequest("Choose a snapshot or a repository to reconcile.");
  const [me] = await db.select({ name: user.name }).from(user).where(eq(user.id, ctx.userId));
  if (input.shareId) {
    const { row, task, body } = await memberShare(db, ctx, input.shareId);
    if (row.authorUserId !== ctx.userId) throw badRequest("Only the snapshot's author can update it.");
    if (row.status !== "review") throw badRequest("This snapshot is no longer open for review.");
    const source = await ownSource(db, ctx, row, body);
    const pending = (await hydrateReviewChanges(body)).filter((c) => !body.mergeResults[c.repo]?.merged);
    const repoIds = [...new Set(pending.map((c) => c.repo))];
    const heads = await repoHeads(db, ctx.accountId, repoIds);
    const items = pending.map((c) => ({
      repo: c.repo,
      file: c.file,
      headSha: heads.get(c.repo)?.sha ?? "",
      kind: "selected" as const,
      unknownBase: false,
      incoming: c.content,
      ...(c.deleted ? { deleted: true } : {}),
      main: filesOf(heads.get(c.repo))[c.file],
    }));
    return finishPlan({
      source,
      share: { ...row, taskKey: task.key },
      repo: null,
      projectId: row.projectId,
      repoIds,
      heads,
      items,
      name: source?.name ?? "Update review",
      ownerName: me?.name ?? "you",
    });
  }
  const [repo] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, input.repoId!), eq(repositories.accountId, ctx.accountId)));
  if (!repo) throw notFound("Repository");
  await requireProjectMember(db, ctx, repo.projectId);
  if (repo.sync !== "conflict") throw badRequest("This repository has no incoming GitHub changes to reconcile.");
  const heads = await repoHeads(db, ctx.accountId, [repo.slug]);
  const owned = await db
    .select({ workspace: agentWorkspaces })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(agentWorkspaces.projectId, repo.projectId),
      ),
    )
    .orderBy(asc(agentWorkspaces.id));
  const source =
    owned.map((o) => o.workspace).find((w) => ((w.body as WorkspaceBody).repos ?? []).includes(repo.slug)) ?? null;
  /* The diverged GitHub head the repositories area recorded (gitsvc settings.remote). */
  const remote = (repo.settings as { remote?: { sha: string; files: Files } }).remote;
  if (!remote || !Object.keys(remote.files).length)
    throw badRequest("This repository has no incoming GitHub changes to reconcile.");
  return finishPlan({
    source,
    share: null,
    repo: { id: repo.id, slug: repo.slug, projectId: repo.projectId },
    projectId: repo.projectId,
    repoIds: [repo.slug],
    heads,
    items: Object.entries(remote.files).map(([file, incoming]) => ({
      repo: repo.slug,
      file,
      headSha: repo.sha,
      kind: "github" as const,
      unknownBase: false,
      incoming,
      main: filesOf(repo)[file],
    })),
    name: source?.name ?? `Reconcile ${repo.name}`,
    ownerName: me?.name ?? "you",
  });
}

/* Adds your unshared private edits that also conflict with the new main, so nothing is
   overwritten silently. Unchanged files simply follow main. */
async function finishPlan(p: {
  source: WorkspaceRow | null;
  share: Plan["share"];
  repo: Plan["repo"];
  projectId: string;
  repoIds: string[];
  heads: Heads;
  items: Array<Omit<ReconcilePlan["items"][number], "rows"> & { main: string | undefined }>;
  name: string;
  ownerName: string;
}): Promise<Plan> {
  const selection = p.items.map((i) => ({ repo: i.repo, file: i.file }));
  const body = p.source ? bodyOf(p.source) : null;
  const mains = new Map(
    await Promise.all(
      p.repoIds.map(async (slug) => {
        const row = p.heads.get(slug);
        return [slug, row && boardGit ? await boardGit.baseFiles(row, row.sha) : filesOf(row)] as const;
      }),
    ),
  );
  const items = p.items
    .map((item) => ({ ...item, main: mains.get(item.repo)?.[item.file] }))
    .filter((item) => (item.deleted ? item.main !== undefined : item.incoming !== item.main));
  if (body)
    for (const slug of p.repoIds) {
      const main = mains.get(slug) ?? {};
      const base = await baseFiles(body, slug, p.heads);
      const working = { ...base, ...(await workingOverlay(p.source!, body, slug, p.heads)) };
      for (const file of body.deletedFiles?.[slug] ?? []) delete working[file];
      for (const file of new Set([...Object.keys(main), ...Object.keys(working), ...Object.keys(base ?? {})])) {
        if (selection.some((s) => s.repo === slug && s.file === file) || working[file] === main[file]) continue;
        if (base && (working[file] === base[file] || main[file] === base[file])) continue;
        if (!base && working[file] === undefined) continue;
        items.push({
          repo: slug,
          file,
          headSha: p.heads.get(slug)?.sha ?? "",
          kind: "private",
          unknownBase: !base,
          incoming: working[file] ?? "",
          ...(working[file] === undefined ? { deleted: true } : {}),
          main: main[file],
        });
      }
    }
  return {
    source: p.source,
    share: p.share,
    repo: p.repo,
    selection,
    projectId: p.projectId,
    repoIds: p.repoIds,
    heads: p.heads,
    mains,
    workspaceId: p.source?.id ?? null,
    workspaceName: p.name,
    ownerName: p.ownerName,
    expected: Object.fromEntries(p.repoIds.map((slug) => [slug, p.heads.get(slug)?.sha ?? ""])),
    items: items.map(({ main, ...i }) => ({ ...i, ...reviewFileDiff(main ?? "", i.incoming, i.file) })),
  };
}

export async function reconcilePlan(
  { db, ...ctx }: Ctx,
  input: { shareId?: string | undefined; repoId?: string | undefined },
): Promise<ReconcilePlan> {
  const plan = await buildPlan(db, ctx, input);
  return {
    workspaceId: plan.workspaceId,
    workspaceName: plan.workspaceName,
    ownerName: plan.ownerName,
    items: plan.items.map((item) => ({
      ...item,
      incoming: isBinaryFile(item.incoming) || Buffer.byteLength(item.incoming) > 256 * 1024 ? "" : item.incoming,
    })),
    expected: plan.expected,
  };
}

/* Applies the chosen resolutions to your private worktree, rebased onto current main.
   Published main is untouched; the result is shared and reviewed like any change. */
export async function reconcileReview(
  { db, ...ctx }: Ctx,
  input: {
    shareId?: string | undefined;
    repoId?: string | undefined;
    resolutions: Resolution[];
    expected: Record<string, string>;
  },
) {
  const plan = await buildPlan(db, ctx, input);
  if (plan.repoIds.some((slug) => plan.expected[slug] !== input.expected[slug]))
    throw badRequest("Project main changed again. Reopen reconciliation to inspect the latest versions.");
  if (input.resolutions.length !== plan.items.length)
    throw badRequest("Choose a resolution for each conflicting file.");
  const w = plan.source
    ? await lockOwn(db, ctx, plan.source.id)
    : await newPrivateWorkspace(db, ctx, {
        projectId: plan.projectId,
        repos: plan.repoIds,
        heads: plan.heads,
        taskId: plan.share?.taskId ?? null,
        name: plan.workspaceName,
      });
  const body = bodyOf(w);
  checkpoint(body, "Before reconciling published changes");
  const files = (body.files ??= {});
  const baseSha = (body.baseSha ??= {});
  for (const slug of plan.repoIds) {
    const base = await baseFiles(body, slug, plan.heads);
    const working = await workingOverlay(w, body, slug, plan.heads);
    const rebased = clone(plan.mains.get(slug) ?? {});
    for (const file of new Set([...Object.keys(working), ...Object.keys(base ?? {})])) {
      if (working[file] === undefined || (base && working[file] === base[file])) continue;
      rebased[file] = working[file];
    }
    for (const file of body.deletedFiles?.[slug] ?? []) delete rebased[file];
    files[slug] = rebased;
    if (baseSha[slug]) (body.gitBaseSha ??= {})[slug] ??= baseSha[slug]!;
    baseSha[slug] = plan.heads.get(slug)?.sha ?? "";
    if (!(body.repos ?? []).includes(slug)) body.repos = [...(body.repos ?? []), slug];
  }
  plan.items.forEach((item, i) => {
    const r = input.resolutions[i]!;
    const main = plan.mains.get(item.repo)?.[item.file];
    const content =
      r.choice === "main" ? main : r.choice === "edit" ? (r.content ?? "") : item.deleted ? undefined : item.incoming;
    const repoFiles = (files[item.repo] ??= {});
    if (content === undefined) delete repoFiles[item.file];
    else repoFiles[item.file] = content;
  });
  for (const slug of plan.repoIds) {
    const deleted = (body.deletedFiles ??= {});
    deleted[slug] = Object.keys(plan.mains.get(slug) ?? {}).filter((file) => !(file in (files[slug] ?? {})));
  }
  body.rvShareSelection = plan.selection;
  let taskId = w.taskId;
  if (plan.share) {
    body.rvReplaces = plan.share.id;
    taskId = plan.share.taskId;
    await db.update(sharedChanges).set({ sourceWorkspaceId: w.id }).where(eq(sharedChanges.id, plan.share.id));
  }
  if (plan.repo) {
    body.rvReconcileRepo = plan.repo.slug;
    if (!taskId) {
      const task = await insertTask(db, ctx, plan.projectId, {
        title: `Reconcile ${plan.repo.slug} with GitHub`,
        description: "Review the incoming changes in Veltic before synchronizing published main.",
        repos: [plan.repo.slug],
        status: "doing",
      });
      taskId = task.id;
    }
  }
  const saved = await saveWorkspace(db, w, body, taskId);
  await agentEvent(
    db,
    saved,
    "system",
    "Applied the chosen reconciliation to this private worktree. Inspect Changes and share a new snapshot; published main has not changed.",
  );
  return { workspaceId: w.id };
}
