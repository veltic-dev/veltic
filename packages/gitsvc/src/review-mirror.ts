import { requireProjectRole, schedule, schema, type Executor, type JobHandler } from "@veltic/db";
import { VelticError, runSummaryContent, type Repository } from "@veltic/shared";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { requireCurrentRepo, settingsOf, toRepo, updateRepo, type Ctx, type RepoRow } from "./common.ts";
import { resolveGithubRepositoryCredential } from "./github-app.ts";
import { githubRequest, githubWebOrigin } from "./github-app-client.ts";
import { authenticatedGit, type GithubGitCredential } from "./live.ts";
import { reviewBundle } from "./review-checks.ts";
import { git, initBare, publishedPath } from "./storage.ts";
import type { GitSnapshot } from "./hosted.ts";

export const MIRROR_REVIEW_JOB = "repos.mirrorReview";
export const FINISH_REVIEW_MIRROR_JOB = "repos.finishReviewMirror";
const { githubReviewMirrors: mirrors, repositories, sharedChanges, tasks } = schema;
type Mirror = typeof mirrors.$inferSelect;
interface SnapshotBody {
  githubMirrorBranch?: string;
  replaces?: string | null;
  replacedBy?: string | null;
  githubMirrorPending?: boolean;
  githubMirrorError?: string | null;
  candidate?: string;
  summary?: string;
  changes?: Array<{ repo: string; file: string }>;
  gitSnapshots?: Record<string, GitSnapshot>;
  mergeResults?: Record<string, { merged: boolean; sha?: string }>;
}
interface PullRequest {
  number: number;
  html_url: string;
  state: string;
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  head: { sha: string; ref?: string };
}
const prState = (pr: PullRequest) =>
  pr.merged || pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open";
const api = (remote: string) => `/repos/${remote}`;
const linkToReview = (projectId: string, taskId: string, shareId: string) =>
  `${(process.env.WEB_ORIGIN ?? "http://localhost:5180").replace(/\/$/, "")}/projects/${projectId}?task=${taskId}#review-${shareId}`;

export async function setReviewMirror(
  { db, ...ctx }: Ctx,
  input: { repoId: string; enabled: boolean; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  await requireProjectRole(db, ctx, row.projectId, "admin");
  if (!row.github) throw new VelticError("BAD_REQUEST", "Connect this repository to GitHub first.");
  return toRepo(await updateRepo(db, row, { settings: { ...settingsOf(row), reviewMirror: input.enabled } }), true);
}

async function credentialFor(db: Executor, row: RepoRow, binding?: Mirror) {
  if (!row.github || (binding && row.github !== binding.remote))
    throw new Error("The review's GitHub connection changed. Restore its connection to finish mirroring.");
  const settings = settingsOf(row);
  if (
    binding &&
    settings.githubApp &&
    (settings.githubApp.installationId !== binding.installationId ||
      settings.githubApp.repositoryId !== binding.githubRepositoryId)
  )
    throw new Error("The review's GitHub installation changed. Restore its connection to finish mirroring.");
  const credential = await resolveGithubRepositoryCredential(
    db,
    row.accountId,
    row.github,
    "write",
    binding ? { installationId: binding.installationId, repositoryId: binding.githubRepositoryId } : settings.githubApp,
    true,
  );
  if (!credential || credential.operatorFallback)
    throw new VelticError(
      "BAD_REQUEST",
      "Link a GitHub App installation to mirror reviews. Installation credentials stay in Veltic.",
    );
  return credential;
}

function validatePr(pr: PullRequest, branch: string) {
  if (
    !Number.isSafeInteger(pr.number) ||
    pr.number <= 0 ||
    !/^https:\/\/github\.com\//.test(pr.html_url) ||
    pr.head?.ref !== branch
  )
    throw new Error("GitHub returned an invalid review pull request.");
}

function validateMirrorBranch(branch: string) {
  if (!/^veltic\/review\/[A-Za-z0-9][A-Za-z0-9-]*-\d+$/.test(branch)) throw new Error("Invalid review mirror branch.");
}

async function pushSnapshot(
  snapshot: GitSnapshot,
  branch: string,
  remote: string,
  credential: GithubGitCredential,
  allowedHeads: string[],
) {
  if (!/^veltic\/review\/[A-Za-z0-9][A-Za-z0-9-]*-\d+$/.test(branch)) throw new Error("Invalid review mirror branch.");
  const bundle = await reviewBundle(snapshot);
  const dir = await mkdtemp(path.join(tmpdir(), "veltic-pr-mirror-"));
  try {
    const file = path.join(dir, "snapshot.bundle");
    await writeFile(file, bundle);
    const isolated = path.join(dir, "snapshot.git");
    await initBare(isolated, "snapshot");
    await git(isolated, "fetch", "--no-tags", file, `${snapshot.ref}:refs/heads/snapshot`);
    const url = `${githubWebOrigin()}/${remote}.git`;
    const ref = `refs/heads/${branch}`;
    const found = await authenticatedGit(isolated, ["ls-remote", url, ref], credential);
    const current = found.split(/\s+/)[0] ?? "";
    if (current === snapshot.sha) return;
    if (current && !allowedHeads.includes(current))
      throw new Error("The GitHub review branch changed outside Veltic. Its head was preserved.");
    await authenticatedGit(
      isolated,
      ["push", "--no-follow-tags", `--force-with-lease=${ref}:${current}`, url, `${snapshot.sha}:${ref}`],
      credential,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function reviewSummary(
  db: Executor,
  share: typeof sharedChanges.$inferSelect,
  body: SnapshotBody,
  description: string,
) {
  const [approved] = await db
    .select()
    .from(schema.runSummaries)
    .where(
      and(
        eq(schema.runSummaries.accountId, share.accountId),
        eq(schema.runSummaries.projectId, share.projectId),
        eq(schema.runSummaries.shareId, share.id),
        isNotNull(schema.runSummaries.approvedAt),
      ),
    );
  const parsed =
    approved && approved.candidate === body.candidate ? runSummaryContent.safeParse(approved.content) : null;
  if (parsed?.success) {
    const { plan, decisions, checks } = parsed.data;
    const text = [...plan, ...decisions, ...checks.map((c) => `${c.name}: ${c.status}`)]
      .map((line) => `- ${line}`)
      .join("\n");
    if (text) return text.slice(0, 48_000);
  }
  const files = (body.changes ?? []).map((c) => `- ${c.repo} / ${c.file}`).join("\n");
  return [body.summary || description || "Review the shared snapshot.", files]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 48_000);
}

async function publishMirror(db: Executor, accountId: string, shareId: string) {
  const [share] = await db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, accountId)))
    .for("update");
  if (!share || share.status !== "review") return;
  const body = share.body as SnapshotBody;
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, share.taskId), eq(tasks.accountId, accountId)));
  if (!task) return;
  for (const snapshot of Object.values(body.gitSnapshots ?? {})) {
    const [repo] = await db
      .select()
      .from(repositories)
      .where(
        and(
          eq(repositories.id, snapshot.repoId),
          eq(repositories.accountId, accountId),
          eq(repositories.projectId, share.projectId),
        ),
      )
      .for("update");
    if (!repo?.github || settingsOf(repo).reviewMirror !== true) continue;
    const [existing] = await db
      .select()
      .from(mirrors)
      .where(and(eq(mirrors.shareId, share.id), eq(mirrors.repositoryId, repo.id)));

    const credential = await credentialFor(db, repo, existing);
    if (!settingsOf(repo).githubApp)
      await updateRepo(db, repo, {
        settings: {
          ...settingsOf(repo),
          githubApp: { installationId: credential.installationId, repositoryId: credential.githubRepositoryId },
        },
      });
    const history = await db
      .select()
      .from(mirrors)
      .where(and(eq(mirrors.accountId, accountId), eq(mirrors.repositoryId, repo.id)))
      .orderBy(asc(mirrors.createdAt));
    const matchingHistory = history.filter(
      (m) =>
        m.remote.toLowerCase() === repo.github!.toLowerCase() &&
        m.installationId === credential.installationId &&
        m.githubRepositoryId === credential.githubRepositoryId,
    );
    const previous = body.replaces ? matchingHistory.find((m) => m.shareId === body.replaces) : undefined;
    const branch =
      previous?.branch ??
      body.githubMirrorBranch ??
      `veltic/review/${task.key}-${body.replaces ? 1 : history.length + 1}`;
    const siblings = matchingHistory.filter((m) => m.branch === branch);
    let mirror = existing;
    if (!mirror)
      [mirror] = await db
        .insert(mirrors)
        .values({
          accountId,
          projectId: share.projectId,
          repositoryId: repo.id,
          shareId: share.id,
          branch,
          headSha: snapshot.sha,
          remote: repo.github,
          installationId: credential.installationId,
          githubRepositoryId: credential.githubRepositoryId,
          ...(previous?.prNumber ? { prNumber: previous.prNumber, url: previous.url, state: previous.state } : {}),
        })
        .returning();
    if (!mirror) throw new Error("The review mirror could not be recorded.");
    await pushSnapshot(
      snapshot,
      branch,
      repo.github,
      credential,
      siblings.map((m) => m.headSha),
    );
    const prefix = api(repo.github);
    const summary = await reviewSummary(db, share, body, task.description);
    const reviewUrl = linkToReview(share.projectId, task.id, share.id);
    const prBody = `${summary}\n\n[Review in Veltic](${reviewUrl})\n\nMerging happens in Veltic.`;
    const title = `${task.key}: ${task.title}`;
    const prs = mirror.prNumber
      ? []
      : await githubRequest<PullRequest[]>(
          `${prefix}/pulls?state=all&head=${encodeURIComponent(`${repo.github.split("/")[0]}:${branch}`)}`,
          { token: credential.token },
        );
    let pr = mirror.prNumber
      ? await githubRequest<PullRequest>(`${prefix}/pulls/${mirror.prNumber}`, { token: credential.token })
      : prs.find((p) => p.head.ref === branch);
    if (pr) {
      validatePr(pr, branch);
      if (pr.state === "closed")
        throw new Error("The GitHub review pull request was closed. Reopen it before updating this snapshot.");
      pr = await githubRequest<PullRequest>(`${prefix}/pulls/${pr.number}`, {
        token: credential.token,
        method: "PATCH",
        body: { title, body: prBody },
      });
    } else
      pr = await githubRequest<PullRequest>(`${prefix}/pulls`, {
        token: credential.token,
        body: { title, body: prBody, head: branch, base: credential.defaultBranch ?? repo.branch, draft: true },
      });
    validatePr(pr, branch);
    if (pr.head.sha !== snapshot.sha)
      throw new Error("GitHub has not observed the shared snapshot head yet. Mirroring will retry.");
    await db
      .update(mirrors)
      .set({ prNumber: pr.number, url: pr.html_url, state: prState(pr), error: null, updatedAt: new Date() })
      .where(eq(mirrors.id, mirror.id));
  }
  await clearMirrorFailure(db, share);
}

async function hasCloseComment(prefix: string, number: number, marker: string, token: string) {
  for (let page = 1; ; page++) {
    const comments = await githubRequest<Array<{ body: string }>>(
      `${prefix}/issues/${number}/comments?per_page=100&page=${page}`,
      { token },
    );
    if (comments.some((c) => c.body.includes(marker))) return true;
    if (comments.length < 100) return false;
  }
}

async function reviewLineage(db: Executor, share: typeof sharedChanges.$inferSelect) {
  const ids = new Set([share.id]);
  let previous = (share.body as SnapshotBody).replaces;
  while (previous && !ids.has(previous)) {
    const [row] = await db
      .select()
      .from(sharedChanges)
      .where(
        and(
          eq(sharedChanges.id, previous),
          eq(sharedChanges.accountId, share.accountId),
          eq(sharedChanges.projectId, share.projectId),
          eq(sharedChanges.taskId, share.taskId),
        ),
      );
    if (!row) break;
    ids.add(row.id);
    previous = (row.body as SnapshotBody).replaces;
  }
  return [...ids];
}

async function closeMirrors(db: Executor, accountId: string, shareId: string) {
  const [share] = await db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, accountId)))
    .for("update");
  if (!share || !["merged", "closed"].includes(share.status)) return;
  const rows = await db
    .select()
    .from(mirrors)
    .where(
      and(
        inArray(mirrors.shareId, await reviewLineage(db, share)),
        eq(mirrors.accountId, accountId),
        eq(mirrors.projectId, share.projectId),
      ),
    )
    .orderBy(asc(mirrors.createdAt), asc(mirrors.id));
  const groups = new Map<string, Mirror[]>();
  for (const row of rows) {
    const key = `${row.repositoryId}:${row.installationId}:${row.githubRepositoryId}:${row.remote}:${row.branch}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const group of groups.values()) {
    const mirror = group.at(-1)!;
    validateMirrorBranch(mirror.branch);
    const [repo] = await db
      .select()
      .from(repositories)
      .where(and(eq(repositories.id, mirror.repositoryId), eq(repositories.accountId, accountId)))
      .for("update");
    if (!repo) continue;
    const credential = await credentialFor(db, repo, mirror);
    const prefix = api(mirror.remote);
    if (share.status === "merged") await syncMergedMain(db, repo, credential);
    const knownNumber = group.find((m) => m.prNumber)?.prNumber;
    let pr = knownNumber
      ? await githubRequest<PullRequest>(`${prefix}/pulls/${knownNumber}`, { token: credential.token })
      : (
          await githubRequest<PullRequest[]>(
            `${prefix}/pulls?state=all&head=${encodeURIComponent(`${mirror.remote.split("/")[0]}:${mirror.branch}`)}`,
            { token: credential.token },
          )
        ).find((p) => p.head.ref === mirror.branch);
    if (pr) {
      validatePr(pr, mirror.branch);
      if (!group.some((m) => m.headSha === pr!.head.sha))
        throw new Error("The GitHub review pull request changed outside Veltic. Its head was preserved.");
      if (pr.state !== "closed" && !pr.merged && !pr.merged_at) {
        const marker = `<!-- veltic-review-close:${share.id} -->`;
        if (!(await hasCloseComment(prefix, pr.number, marker, credential.token)))
          await githubRequest(`${prefix}/issues/${pr.number}/comments`, {
            token: credential.token,
            body: {
              body: `${marker}\n${share.status === "merged" ? "Merged" : "Review closed"} in Veltic: ${linkToReview(share.projectId, share.taskId, share.id)}\n\nMerging happens in Veltic.`,
            },
          });
        pr = await githubRequest<PullRequest>(`${prefix}/pulls/${pr.number}`, {
          token: credential.token,
          method: "PATCH",
          body: { state: "closed" },
        });
      }
    }
    const ref = `refs/heads/${mirror.branch}`;
    const url = `${githubWebOrigin()}/${mirror.remote}.git`;
    const found = await authenticatedGit(publishedPath(repo.id), ["ls-remote", url, ref], credential);
    if (found) {
      const head = found.split(/\s+/)[0]!;
      if (!group.some((m) => m.headSha === head))
        throw new Error("The GitHub review branch changed outside Veltic. Its head was preserved.");
      await authenticatedGit(
        publishedPath(repo.id),
        ["push", `--force-with-lease=${ref}:${head}`, url, `:${ref}`],
        credential,
      );
    }
    await db
      .update(mirrors)
      .set({
        ...(pr ? { prNumber: pr.number, url: pr.html_url } : {}),
        state: pr ? prState(pr) : "closed",
        error: null,
        updatedAt: new Date(),
      })
      .where(
        inArray(
          mirrors.id,
          group.map((m) => m.id),
        ),
      );
  }
  await clearMirrorFailure(db, share);
}

// Sync the actual published commit, preserving both histories when GitHub diverges.
async function syncMergedMain(db: Executor, repo: RepoRow, credential: GithubGitCredential) {
  const url = `${githubWebOrigin()}/${repo.github}.git`;
  const dir = publishedPath(repo.id);
  const remoteRef = `refs/heads/${credential.defaultBranch ?? repo.branch}`;
  const head = (await authenticatedGit(dir, ["ls-remote", url, remoteRef], credential)).split(/\s+/)[0] ?? "";
  if (head === repo.sha) {
    if (
      repo.sync !== "synced" ||
      repo.ahead ||
      settingsOf(repo).lastSync?.remoteSha !== repo.sha ||
      settingsOf(repo).syncError ||
      settingsOf(repo).remote
    )
      await recordSyncedMain(db, repo);
    return;
  }
  if (head) {
    await authenticatedGit(dir, ["fetch", "--no-tags", url, remoteRef], credential);
    const compatible = await git(dir, "merge-base", "--is-ancestor", head, repo.sha).then(
      () => true,
      () => false,
    );
    if (!compatible) {
      await updateRepo(db, repo, {
        sync: "conflict",
        settings: {
          ...settingsOf(repo),
          syncError: "GitHub main moved. Reconcile it in Veltic before syncing the merged review.",
        },
      });
      throw new Error("GitHub main diverged. Reconcile it in Veltic before closing the merged review pull request.");
    }
  }
  await authenticatedGit(dir, ["push", "--no-follow-tags", url, `${repo.sha}:${remoteRef}`], credential);
  await recordSyncedMain(db, repo);
}

async function recordSyncedMain(db: Executor, repo: RepoRow) {
  const settings = { ...settingsOf(repo) };
  delete settings.syncError;
  delete settings.remote;
  delete settings.githubConnectionUnavailable;
  await updateRepo(db, repo, {
    sync: "synced",
    ahead: 0,
    settings: {
      ...settings,
      lastSync: { ref: repo.branch, sha: repo.sha, remoteSha: repo.sha, at: new Date().toISOString() },
    },
  });
}

async function clearMirrorFailure(db: Executor, share: typeof sharedChanges.$inferSelect) {
  const body = share.body as SnapshotBody;
  if (!body.githubMirrorPending && !body.githubMirrorError) return;
  await db
    .update(sharedChanges)
    .set({
      body: sql`${sharedChanges.body} || ${JSON.stringify({ githubMirrorPending: false, githubMirrorError: null })}::jsonb`,
      revision: sql`${sharedChanges.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(sharedChanges.id, share.id));
}

function durableMirror(
  kind: string,
  work: (db: Executor, accountId: string, shareId: string) => Promise<void>,
): JobHandler {
  return async (db, job) => {
    const shareId = String(job.payload.shareId);
    try {
      await work(db, job.accountId, shareId);
    } catch (cause) {
      const error =
        cause instanceof VelticError
          ? `${cause.message} Veltic will retry.`
          : "GitHub mirroring could not finish. Check the repository connection; Veltic will retry.";
      const [share] = await db
        .select()
        .from(sharedChanges)
        .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, job.accountId)))
        .for("update");
      if (share && (share.body as SnapshotBody).githubMirrorError !== error)
        await db
          .update(sharedChanges)
          .set({
            body: sql`${sharedChanges.body} || ${JSON.stringify({ githubMirrorPending: false, githubMirrorError: error })}::jsonb`,
            revision: sql`${sharedChanges.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(sharedChanges.id, share.id));
      await db
        .update(mirrors)
        .set({ error, updatedAt: new Date() })
        .where(and(eq(mirrors.accountId, job.accountId), eq(mirrors.shareId, shareId)));
      const attempt = Number(job.payload.attempt ?? 0) + 1;
      await schedule(db, {
        accountId: job.accountId,
        kind,
        payload: { shareId, attempt },
        delayMs: Math.min(3600_000, 15_000 * 2 ** Math.min(attempt, 8)),
      });
    }
  };
}
export const mirrorReviewJob = durableMirror(MIRROR_REVIEW_JOB, publishMirror);
export const finishReviewMirrorJob = durableMirror(FINISH_REVIEW_MIRROR_JOB, closeMirrors);
export const reviewMirrorJobs: Record<string, JobHandler> = {
  [MIRROR_REVIEW_JOB]: mirrorReviewJob,
  [FINISH_REVIEW_MIRROR_JOB]: finishReviewMirrorJob,
};
