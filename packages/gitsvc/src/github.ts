import { initializePublished, git, publishedPath } from "./storage.ts";
import {
  hydrateRepository,
  publishCommit,
  publishedBaseFiles,
  mergeCommitIdentity,
  type MergeMetadata,
  type GitSnapshot,
} from "./hosted.ts";
import { can, schedule, schema, type Executor, type JobHandler } from "@veltic/db";
import { VelticError, type Repository } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import {
  requireCurrentRepo,
  revisionOf,
  settingsOf,
  toRepo,
  updateRepo,
  type Ctx,
  type RepoRow,
  type RepoSettings,
} from "./common.ts";
import { checkGithubRemote, liveGithub, pushToGithub } from "./live.ts";
import { resolveGithubRepositoryCredential } from "./github-app.ts";

/* Optional GitHub sync, simulated: no request ever leaves Veltic. Only the published branch
   is synchronized; private workspace branches and unshared work are never pushed, and a
   diverged remote is reconciled through review, never force-pushed. */
export const SYNC_JOB = "repos.syncGithub";
export const CHECK_JOB = "repos.checkGithub";
export const SYNC_DELAY = { import: 1600, sync: 1400 };
const { repositories } = schema;

const without = (settings: RepoSettings, ...keys: Array<keyof RepoSettings>) =>
  Object.fromEntries(Object.entries(settings).filter(([k]) => !keys.includes(k))) as RepoSettings;

async function startSync(db: Executor, row: RepoRow, set: Partial<typeof repositories.$inferInsert>) {
  const updated = await updateRepo(db, row, { ...set, sync: "syncing" });
  await schedule(db, {
    accountId: row.accountId,
    kind: SYNC_JOB,
    payload: { repoId: row.id, revision: updated.revision },
    delayMs: SYNC_DELAY.sync,
  });
  return updated;
}

export async function syncGithub(
  { db, ...ctx }: Ctx,
  input: { repoId: string; remote: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const canManageMirror = await can(db, ctx, "project.admin", { projectId: row.projectId });
  if (row.sync === "syncing") throw new VelticError("IN_PROGRESS", "This repository is already syncing.");
  if (row.sync === "conflict" && input.remote === row.github)
    throw new VelticError(
      "BAD_REQUEST",
      "GitHub has changes that aren't in Veltic. Reconcile them in a private workspace first; sync never force pushes.",
    );
  const settings = without(
    settingsOf(row),
    "previousGithub",
    ...(input.remote === row.github ? [] : ["remote" as const]),
  );
  if (liveGithub()) {
    const credential = await resolveGithubRepositoryCredential(
      db,
      ctx.accountId,
      input.remote,
      "write",
      input.remote === row.github ? settings.githubApp : undefined,
    );
    if (credential && !credential.operatorFallback)
      settings.githubApp = { installationId: credential.installationId, repositoryId: credential.githubRepositoryId };
    else delete settings.githubApp;
    delete settings.githubConnectionUnavailable;
  }
  return toRepo(await startSync(db, row, { github: input.remote, settings }), canManageMirror);
}

export async function disconnectGithub(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const canManageMirror = await can(db, ctx, "project.admin", { projectId: row.projectId });
  if (!row.github) throw new VelticError("BAD_REQUEST", "This repository isn't connected to GitHub.");
  const settings = settingsOf(row);
  const previousGithub = {
    github: row.github,
    sync: row.sync as Repository["sync"],
    ahead: row.ahead,
    ...(settings.remote ? { remote: settings.remote } : {}),
  };
  return toRepo(
    await updateRepo(db, row, {
      github: null,
      sync: "none",
      settings: { ...without(settings, "remote"), previousGithub },
    }),
    canManageMirror,
  );
}

export async function restoreGithub(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const canManageMirror = await can(db, ctx, "project.admin", { projectId: row.projectId });
  const settings = settingsOf(row);
  const previous = settings.previousGithub;
  if (row.github || !previous) throw new VelticError("BAD_REQUEST", "There's no GitHub connection to restore.");
  const restored = {
    github: previous.github,
    ahead: previous.ahead,
    settings: { ...without(settings, "previousGithub"), ...(previous.remote ? { remote: previous.remote } : {}) },
  };
  if (previous.sync === "syncing") return toRepo(await startSync(db, row, restored), canManageMirror);
  return toRepo(await updateRepo(db, row, { ...restored, sync: previous.sync }), canManageMirror);
}

/* Stands in for a GitHub push webhook: a teammate changed the README on GitHub while
   published main also moved, so the branches diverge. */
export async function simulateGithubPush(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const canManageMirror = await can(db, ctx, "project.admin", { projectId: row.projectId });
  if (!row.github || row.sync === "syncing")
    throw new VelticError("BAD_REQUEST", "Connect GitHub and let the current sync finish first.");
  const files = row.files as Record<string, string>;
  const readme = `${files["README.md"] ?? ""}\n## Setup\nUse Node 22 and pnpm for local development.\n`;
  const remote = { sha: revisionOf({ ...files, "README.md": readme }), files: { "README.md": readme } };
  return toRepo(
    await updateRepo(db, row, { sync: "conflict", settings: { ...settingsOf(row), remote } }),
    canManageMirror,
  );
}

/* Checks GitHub for commits that aren't in Veltic, without pushing. A moved default branch
   becomes the same conflict a sync finds, for a reconcile in review. */
export async function checkGithub(
  { db, ...ctx }: Ctx,
  input: { repoId: string; expectedRevision: number },
): Promise<Repository> {
  const row = await requireCurrentRepo(db, ctx, input.repoId, input.expectedRevision);
  const canManageMirror = await can(db, ctx, "project.admin", { projectId: row.projectId });
  if (!row.github) throw new VelticError("BAD_REQUEST", "This repository isn't connected to GitHub.");
  if (row.sync === "syncing" || settingsOf(row).githubCheck?.state === "checking")
    throw new VelticError("IN_PROGRESS", "Veltic is already checking this repository.");
  if (row.sync === "conflict")
    throw new VelticError("BAD_REQUEST", "GitHub already has changes that aren't in Veltic. Reconcile them first.");
  return toRepo(await startCheck(db, row), canManageMirror);
}

async function startCheck(db: Executor, row: RepoRow) {
  const updated = await updateRepo(db, row, {
    settings: { ...settingsOf(row), githubCheck: { state: "checking", at: new Date().toISOString() } },
  });
  await schedule(db, {
    accountId: row.accountId,
    kind: CHECK_JOB,
    payload: { repoId: row.id, revision: updated.revision },
    delayMs: SYNC_DELAY.sync,
  });
  return updated;
}

/* A verified push to GitHub's default branch (live mode). Veltic's own sync records the head
   it pushed, so only someone else's push schedules a check. Called beneath the webhook's
   installation lock, so it schedules the check without locking the repository. */
export async function noteGithubPush(db: Executor, accountId: string, repoId: string, after: string) {
  if (!liveGithub() || !/^[0-9a-f]{40}$/.test(after)) return false;
  const [row] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, repoId), eq(repositories.accountId, accountId)));
  if (!row?.github || !["synced", "ahead"].includes(row.sync) || settingsOf(row).lastSync?.remoteSha === after)
    return false;
  await schedule(db, { accountId, kind: CHECK_JOB, payload: { repoId, after }, delayMs: SYNC_DELAY.sync });
  return true;
}

/* Publishes merged files into a repository's main branch. Reviews call this after the
   control plane has checked the exact heads; a connected repository then has a commit to
   sync, and a merge that carried a GitHub reconciliation clears the divergence. */
export async function publishToMain(
  db: Executor,
  accountId: string,
  repoId: string,
  changes: Record<string, string | null>,
  {
    reconciled = false,
    expectedHead,
    snapshot,
    metadata,
  }: {
    reconciled?: boolean;
    expectedHead?: string;
    snapshot?: GitSnapshot;
    metadata?: MergeMetadata;
  } = {},
) {
  const [row] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, repoId), eq(repositories.accountId, accountId)))
    .for("update");
  if (!row) throw new VelticError("NOT_FOUND", "Repository not found");
  const disk = await initializePublished(row);
  const current = { ...row, settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases } };
  const attribution = metadata ? await mergeCommitIdentity(db, metadata) : {};
  const { sha, files } = await publishCommit(current, changes, { expectedHead, snapshot, ...attribution });
  const settings = settingsOf(row);
  return updateRepo(db, row, {
    files,
    sha,
    ...(row.github
      ? { ahead: row.ahead + 1, sync: row.sync === "conflict" && !reconciled ? "conflict" : "ahead" }
      : {}),
    settings: reconciled ? without(settings, "remote") : settings,
  });
}

/* The simulated push of the published branch. A job whose repository has changed since it
   was scheduled (disconnected, reconnected) does nothing. */
export const syncJob: JobHandler = async (db, { accountId, payload }) => {
  const [row] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, String(payload.repoId)), eq(repositories.accountId, accountId)))
    .for("update");
  if (!row || row.sync !== "syncing" || row.revision !== payload.revision) return;
  if (liveGithub() && row.github) return pushLive(db, row);
  await updateRepo(db, row, {
    sync: "synced",
    ahead: 0,
    settings: {
      ...without(settingsOf(row), "remote"),
      lastSync: { ref: row.branch, sha: row.sha, at: new Date().toISOString() },
    },
  });
};

/* Runs a check you asked for, or one a verified push scheduled. Mock mode has no GitHub to
   read, so a check finds nothing new. A repository that changed state since the check was
   scheduled only drops the check. */
export const checkJob: JobHandler = async (db, { accountId, payload }) => {
  const [stored] = await db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, String(payload.repoId)), eq(repositories.accountId, accountId)))
    .for("update");
  if (!stored) return;
  const pushed = typeof payload.after === "string" ? payload.after : null;
  if (pushed && (!["synced", "ahead"].includes(stored.sync) || settingsOf(stored).lastSync?.remoteSha === pushed))
    return;
  if (!pushed && settingsOf(stored).githubCheck?.state !== "checking") return;
  const done = (
    row: RepoRow,
    githubCheck: RepoSettings["githubCheck"],
    { sync, settings = settingsOf(row) }: { sync?: string; settings?: RepoSettings } = {},
  ) => updateRepo(db, row, { ...(sync ? { sync } : {}), settings: { ...settings, githubCheck } });
  const at = new Date().toISOString();
  if (!stored.github || !["synced", "ahead"].includes(stored.sync) || !liveGithub())
    return void (await done(stored, { state: "done", at, moved: false }));
  const row = await hydrateRepository(db, stored);
  const settings = settingsOf(row);
  try {
    const credential = await resolveGithubRepositoryCredential(db, accountId, row.github!, "read", settings.githubApp);
    const result = await checkGithubRemote({
      credential,
      remote: row.github!,
      files: await publishedBaseFiles(row, row.sha),
      lastRemoteSha: settings.lastSync?.remoteSha ?? null,
    });
    if (!result.moved) return void (await done(row, { state: "done", at, moved: false }));
    await done(
      row,
      { state: "done", at, moved: true },
      {
        sync: "conflict",
        settings: {
          ...without(settings, "syncError"),
          remote: { sha: result.remoteSha.slice(0, 7), files: result.files },
        },
      },
    );
  } catch (error) {
    await done(row, { state: "failed", at, error: error instanceof Error ? error.message : String(error) });
  }
};

/* Live mode: published main goes to GitHub for real. A remote that moved since the last
   sync is recorded as a conflict with its differing files, for a reconcile in review. */
async function pushLive(db: Executor, stored: RepoRow) {
  const row = await hydrateRepository(db, stored);
  const settings = settingsOf(row);
  try {
    const credential = await resolveGithubRepositoryCredential(
      db,
      row.accountId,
      row.github!,
      "write",
      settings.githubApp,
    );
    if (credential && !credential.operatorFallback)
      settings.githubApp = { installationId: credential.installationId, repositoryId: credential.githubRepositoryId };
    const result = await pushToGithub({
      credential,
      remote: row.github!,
      files: await publishedBaseFiles(row, row.sha),
      lastRemoteSha: settings.lastSync?.remoteSha ?? null,
      syncedPaths: settings.lastSync?.paths ?? [],
      publishedPaths: (await git(publishedPath(row.id), "ls-tree", "-rz", "--name-only", row.sha))
        .split("\0")
        .filter(Boolean),
      message: `Publish main from Veltic (${row.sha})`,
    });
    if (result.kind === "diverged") {
      await updateRepo(db, row, {
        sync: "conflict",
        settings: {
          ...without(settings, "syncError"),
          remote: { sha: result.remoteSha.slice(0, 7), files: result.files },
        },
      });
      return;
    }
    await updateRepo(db, row, {
      sync: "synced",
      ahead: 0,
      settings: {
        ...without(settings, "remote", "syncError", "githubConnectionUnavailable"),
        lastSync: {
          ref: row.branch,
          sha: row.sha,
          at: new Date().toISOString(),
          remoteSha: result.remoteSha,
          paths: result.paths,
        },
      },
    });
  } catch (error) {
    await updateRepo(db, row, {
      sync: row.ahead ? "ahead" : "synced",
      settings: { ...settings, syncError: error instanceof Error ? error.message : String(error) },
    });
  }
}
