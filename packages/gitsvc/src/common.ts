import { requireProjectMember, schema, type Executor } from "@veltic/db";
import {
  notFound,
  staleRevision,
  VelticError,
  type AuthContext,
  type Repository,
  type SyncState,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";

export type Ctx = AuthContext & { db: Executor };
export type RepoRow = typeof schema.repositories.$inferSelect;
const { repositories } = schema;

/* What gitsvc keeps in repositories.settings. */
export interface RepoSettings {
  reviewMirror?: boolean;
  githubApp?: { installationId: string; repositoryId: string };
  githubConnectionUnavailable?: boolean;
  /* The GitHub head that diverged from published main. */
  remote?: { sha: string; files: Record<string, string> };
  /* The connection a disconnect removed, so Undo can restore it. */
  previousGithub?: { github: string; sync: SyncState; ahead: number; remote?: RepoSettings["remote"] };
  /* remoteSha and paths: the GitHub head and the files Veltic synced last (live mode). */
  lastSync?: { ref: string; sha: string; at: string; remoteSha?: string; paths?: string[] };
  syncError?: string;
  /* The latest check for GitHub commits that aren't in Veltic. */
  githubCheck?: { state: "checking" | "done" | "failed"; at: string; moved?: boolean; error?: string };
  [key: string]: unknown;
}
export const settingsOf = (row: RepoRow) => (row.settings ?? {}) as RepoSettings;

export const toRepo = (r: RepoRow, canManageReviewMirror = false): Repository => {
  const settings = settingsOf(r);
  return {
    id: r.id,
    projectId: r.projectId,
    slug: r.slug,
    name: r.name,
    description: r.description,
    stack: r.stack,
    branch: r.branch,
    sha: r.sha,
    github: r.github,
    sync: r.sync as SyncState,
    reviewMirror: settings.reviewMirror === true,
    canManageReviewMirror,
    ahead: r.ahead,
    remoteSha: r.sync === "conflict" ? (settings.remote?.sha ?? null) : null,
    canRestoreGithub: !r.github && Boolean(settings.previousGithub),
    settings,
    revision: r.revision,
  };
};

/* A repository in the caller's account and one of their projects. Anything else is
   NOT_FOUND, whether it's absent or someone else's. */
export async function requireRepo(db: Executor, ctx: AuthContext, repoId: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(repositories)
    .where(and(eq(repositories.id, repoId), eq(repositories.accountId, ctx.accountId)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("Repository");
  await requireProjectMember(db, ctx, row.projectId);
  return row;
}

export async function requireCurrentRepo(db: Executor, ctx: AuthContext, repoId: string, expectedRevision: number) {
  const row = await requireRepo(db, ctx, repoId, { lock: true });
  if (settingsOf(row).importPending) throw new VelticError("IN_PROGRESS", "This repository is still importing.");
  if (row.revision !== expectedRevision) throw staleRevision("This repository");
  return row;
}

export async function updateRepo(db: Executor, row: RepoRow, set: Partial<typeof repositories.$inferInsert>) {
  const [updated] = await db
    .update(repositories)
    .set({ ...set, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(repositories.id, row.id))
    .returning();
  if (!updated) throw notFound("Repository");
  return updated;
}

/* A short, deterministic revision id for a file map, like a Git abbreviation. */
export function revisionOf(files: Record<string, string>) {
  const hash = createHash("sha1");
  for (const path of Object.keys(files).sort()) hash.update(`${path}\0${files[path]}\0`);
  return hash.digest("hex").slice(0, 7);
}
