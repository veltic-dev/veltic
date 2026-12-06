import { schema, type Executor } from "@veltic/db";
import { notFound, VelticError, type ReviewChange } from "@veltic/shared";
import { and, asc, eq, gt } from "drizzle-orm";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type RepoRow } from "./common.ts";
import {
  commitFiles,
  ensurePrivate,
  git,
  head,
  initializePublished,
  privatePath,
  publishedPath,
  readFiles,
  readFileManifest,
  readGitFile,
  readTextProjection,
  type CommitIdentity,
  type GitIdentity,
} from "./storage.ts";

const { repositories } = schema;
export async function hydrateRepository(db: Executor, row: RepoRow): Promise<RepoRow> {
  if ((row.settings as { importPending?: boolean }).importPending) return row;
  const disk = await initializePublished(row);
  const settings = {
    ...(row.settings as Record<string, unknown>),
    gitAliases: disk.aliases,
    gitFileWarnings: disk.warnings,
  };
  if (
    row.sha !== disk.sha ||
    JSON.stringify(row.files) !== JSON.stringify(disk.files) ||
    JSON.stringify((row.settings as { gitAliases?: unknown }).gitAliases) !== JSON.stringify(disk.aliases) ||
    JSON.stringify((row.settings as { gitFileWarnings?: unknown }).gitFileWarnings) !== JSON.stringify(disk.warnings)
  )
    await db
      .update(repositories)
      .set({ sha: disk.sha, files: disk.files, settings })
      .where(and(eq(repositories.id, row.id), eq(repositories.revision, row.revision)));
  return { ...row, sha: disk.sha, files: disk.files, settings };
}
export const resolveBase = (row: RepoRow, sha: string) =>
  ((row.settings as { gitAliases?: Record<string, string> }).gitAliases ?? {})[sha] ?? sha;

export async function backfillGit(db: Executor) {
  const rows: RepoRow[] = [];
  for (const row of await db.select().from(repositories)) {
    /* A repository whose import is still running is initialized by the import job. */
    if ((row.settings as { importPending?: boolean }).importPending) continue;
    rows.push(await hydrateRepository(db, row));
  }
  let cursor: string | undefined;
  while (true) {
    const workspaces = await db
      .select()
      .from(schema.agentWorkspaces)
      .where(cursor ? gt(schema.agentWorkspaces.id, cursor) : undefined)
      .orderBy(asc(schema.agentWorkspaces.id))
      .limit(10);
    if (!workspaces.length) break;
    for (const workspace of workspaces) {
      const slugs = (workspace.body as { repos?: string[] }).repos ?? [];
      for (const row of rows.filter(
        (r) => r.accountId === workspace.accountId && r.projectId === workspace.projectId && slugs.includes(r.slug),
      ))
        await initializeWorkspaceRepository(row, workspace);
    }
    cursor = workspaces.at(-1)!.id;
  }
  const reviews = await db.select().from(schema.sharedChanges);
  for (const review of reviews) {
    const body = review.body as { changes?: ReviewChange[]; gitSnapshots?: Record<string, GitSnapshot> };
    if (!body.gitSnapshots && body.changes?.length)
      await snapshotChanges(
        db,
        {
          id: review.sourceWorkspaceId ?? `review-${review.id}`,
          projectId: review.projectId,
          accountId: review.accountId,
        },
        body.changes,
        review.id,
        { retainLegacy: true },
      );
  }
  return { repositories: rows.length };
}

export async function initializeWorkspaceRepository(
  row: RepoRow,
  workspace: {
    id: string;
    body: unknown;
  },
) {
  if ((row.settings as { importPending?: boolean }).importPending)
    throw new VelticError("IN_PROGRESS", "This repository is still importing.");
  const disk = await initializePublished(row);
  const real = {
    ...row,
    sha: disk.sha,
    settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases },
  };
  const body = workspace.body as { baseSha?: Record<string, string>; files?: Record<string, Record<string, string>> };
  let base = resolveBase(real, body.baseSha?.[row.slug] ?? real.sha);
  const known = await git(publishedPath(row.id), "merge-base", "--is-ancestor", base, real.sha).then(
    () => true,
    () => false,
  );
  if (!known) base = real.sha;
  const dir = await ensurePrivate(row.id, workspace.id, row.branch, base);
  const marker = "refs/veltic/workspace-imported";
  if (await git(dir, "rev-parse", "--verify", marker).catch(() => null)) return dir;
  let current = await git(dir, "rev-parse", "refs/heads/work/main");
  const pristine = await git(publishedPath(row.id), "merge-base", "--is-ancestor", current, real.sha).then(
    () => true,
    () => false,
  );
  const working = body.files?.[row.slug];
  if (pristine && working) {
    const baseFiles = await readFiles(publishedPath(row.id), base);
    const changes = Object.fromEntries(
      Object.entries(working).filter(([file, content]) => baseFiles[file] !== content),
    );
    const candidate = await commitFiles(dir, base, changes, "Retained workspace checkpoint");
    const same =
      (await git(dir, "rev-parse", `${candidate}^{tree}`)) === (await git(dir, "rev-parse", `${base}^{tree}`));
    const restored = same ? base : candidate;
    await git(dir, "update-ref", "refs/heads/work/main", restored, current);
    current = restored;
  }
  await git(dir, "update-ref", marker, current);
  return dir;
}

export interface GitSnapshot {
  repoId: string;
  workspaceId: string;
  sha: string;
  base: string;
  ref: string;
}
async function person(db: Executor, userId: string): Promise<GitIdentity | undefined> {
  const [row] = await db
    .select({ name: schema.user.name, email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, userId));
  return row;
}

export async function snapshotChanges(
  db: Executor,
  workspace: { id: string; projectId: string; accountId: string },
  changes: ReviewChange[],
  snapshotId: string,
  options: { retainLegacy?: boolean } = {},
): Promise<Record<string, GitSnapshot>> {
  const snapshots: Record<string, GitSnapshot> = {};
  const [source] = /^[0-9a-f-]{36}$/i.test(workspace.id)
    ? await db
        .select({ ownerUserId: schema.agentWorkspaces.ownerUserId })
        .from(schema.agentWorkspaces)
        .where(
          and(
            eq(schema.agentWorkspaces.id, workspace.id),
            eq(schema.agentWorkspaces.accountId, workspace.accountId),
            eq(schema.agentWorkspaces.projectId, workspace.projectId),
          ),
        )
    : [];
  const author = source ? await person(db, source.ownerUserId) : undefined;
  for (const slug of new Set(changes.map((c) => c.repo))) {
    const [found] = await db
      .select()
      .from(repositories)
      .where(
        and(
          eq(repositories.accountId, workspace.accountId),
          eq(repositories.projectId, workspace.projectId),
          eq(repositories.slug, slug),
        ),
      );
    if (!found) throw notFound("Repository");
    const disk = await initializePublished(found);
    const row = {
      ...found,
      sha: disk.sha,
      settings: { ...(found.settings as Record<string, unknown>), gitAliases: disk.aliases },
    };
    const selected = changes.filter((c) => c.repo === slug);
    if (new Set(selected.map((c) => c.baseSha)).size !== 1) throw new Error("Snapshot bases disagree");
    let base = resolveBase(row, selected[0]!.baseSha);
    const dir = await ensurePrivate(row.id, workspace.id, row.branch);
    // Only commits from published history may parent an explicitly shared snapshot.
    const known = await git(publishedPath(row.id), "merge-base", "--is-ancestor", base, row.sha).then(
      () => true,
      () => false,
    );
    if (!known && !options.retainLegacy)
      throw new VelticError("BAD_REQUEST", "The snapshot base is unavailable. Reconcile with project main first.");
    if (!known)
      base = await commitFiles(
        dir,
        null,
        Object.fromEntries(selected.map((c) => [c.file, c.base])),
        "Retained legacy review base",
      );
    const sha = await commitFiles(
      dir,
      base,
      Object.fromEntries(selected.map((c) => [c.file, c.deleted ? null : c.content])),
      "Selected review snapshot",
      false,
      { author },
    );
    const ref = `refs/reviews/${snapshotId}`;
    const existing = await git(dir, "rev-parse", "--verify", ref).catch(() => null);
    if (existing && existing !== sha) throw new VelticError("BAD_REQUEST", "A review snapshot is immutable.");
    if (!existing) await git(dir, "update-ref", ref, sha, "0".repeat(40));
    snapshots[slug] = { repoId: row.id, workspaceId: workspace.id, sha, base, ref };
  }
  return snapshots;
}
export async function snapshotFiles(snapshot: GitSnapshot, paths?: string[]) {
  const dir = privatePath(snapshot.repoId, snapshot.workspaceId);
  if ((await git(dir, "rev-parse", "--verify", snapshot.ref)) !== snapshot.sha) throw new Error("Snapshot ref changed");
  if (paths) {
    const selected = async (sha: string) =>
      Object.fromEntries(
        (await Promise.all(paths.map(async (file) => [file, await readGitFile(dir, sha, file)] as const))).filter(
          (entry): entry is readonly [string, string] => entry[1] !== null,
        ),
      );
    return { base: await selected(snapshot.base), files: await selected(snapshot.sha) };
  }
  return { base: await readFiles(dir, snapshot.base), files: await readFiles(dir, snapshot.sha) };
}
export async function publishedBaseFiles(row: RepoRow, base: string, paths?: string[]) {
  const sha = resolveBase(row, base);
  await git(publishedPath(row.id), "merge-base", "--is-ancestor", sha, row.sha);
  if (paths)
    return Object.fromEntries(
      (
        await Promise.all(
          paths.map(async (file) => [file, await readGitFile(publishedPath(row.id), sha, file)] as const),
        )
      ).filter((entry): entry is readonly [string, string] => entry[1] !== null),
    );
  return readFiles(publishedPath(row.id), sha);
}

export async function publishedFileManifest(row: RepoRow, base = row.sha) {
  const disk = await initializePublished(row, { projection: false });
  const sha = resolveBase(
    { ...row, settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases } },
    base,
  );
  await git(publishedPath(row.id), "merge-base", "--is-ancestor", sha, disk.sha);
  return readFileManifest(publishedPath(row.id), sha);
}

export async function publishedFile(row: RepoRow, base: string, file: string) {
  const disk = await initializePublished(row, { projection: false });
  const sha = resolveBase(
    { ...row, settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases } },
    base,
  );
  await git(publishedPath(row.id), "merge-base", "--is-ancestor", sha, disk.sha);
  return readGitFile(publishedPath(row.id), sha, file);
}

export async function privateWorkspaceFile(row: RepoRow, workspaceId: string, file: string, revision?: string) {
  const dir = privatePath(row.id, workspaceId);
  const sha = revision ?? (await head(dir, "work/main"));
  return readGitFile(dir, sha, file);
}

export async function privateWorkspaceManifest(row: RepoRow, workspaceId: string, revision?: string) {
  const dir = privatePath(row.id, workspaceId);
  return readFileManifest(dir, revision ?? (await head(dir, "work/main")));
}

/* Pin an exact pushed tree before dropping a sandbox-only reference. A concurrent
   sandbox push may move work/main, but cannot change the retained commit or its blobs. */
export async function retainWorkspaceGitFiles(
  row: RepoRow,
  workspaceId: string,
  expected: Record<string, string>,
): Promise<Record<string, { hash: string; gitSha: string }>> {
  const dir = privatePath(row.id, workspaceId);
  const sha = await head(dir, "work/main").catch(() => null);
  if (!sha) return {};
  const manifest = await readFileManifest(dir, sha);
  const retained = Object.fromEntries(
    Object.entries(expected)
      .filter(([file, hash]) => manifest[file]?.hash === hash)
      .map(([file, hash]) => [file, { hash, gitSha: sha }]),
  );
  if (Object.keys(retained).length) await git(dir, "update-ref", `refs/veltic/checkpoints/${sha}`, sha);
  return retained;
}

export async function checkpointWorkspaceFiles(
  row: RepoRow,
  workspaceId: string,
  changes: Record<string, string | null>,
  base?: string,
) {
  const disk = await initializePublished(row, { projection: false });
  const resolved = base
    ? resolveBase(
        { ...row, settings: { ...(row.settings as Record<string, unknown>), gitAliases: disk.aliases } },
        base,
      )
    : undefined;
  const dir = await ensurePrivate(row.id, workspaceId, row.branch, resolved);
  const previous = await head(dir, "work/main");
  const sha = await commitFiles(dir, resolved ?? previous, changes, "Retained workspace checkpoint");
  await git(dir, "update-ref", `refs/veltic/checkpoints/${sha}`, sha);
  return { sha, manifest: await readFileManifest(dir, sha) };
}

export async function publishCommit(
  row: RepoRow,
  changes: Record<string, string | null>,
  options: {
    expectedHead?: string;
    snapshot?: GitSnapshot;
    identity?: CommitIdentity;
    message?: string;
  },
) {
  const dir = publishedPath(row.id);
  const expected = resolveBase(row, options.expectedHead ?? row.sha);
  let sha: string;
  if (options.snapshot) {
    const s = options.snapshot;
    if (s.repoId !== row.id || s.base !== expected) throw new Error("Snapshot does not match repository base");
    const source = privatePath(row.id, s.workspaceId);
    if ((await git(source, "rev-parse", "--verify", s.ref)) !== s.sha) throw new Error("Snapshot ref changed");
    const selected = await commitFiles(source, expected, changes, "Selected review snapshot");
    if (
      (await git(source, "rev-parse", `${selected}^{tree}`)) !== (await git(source, "rev-parse", `${s.sha}^{tree}`)) ||
      (await git(source, "show", "-s", "--format=%P", s.sha)) !== expected
    )
      throw new Error("Snapshot content or ancestry does not match selected changes");
    // Fetch only the selected commit closure. Never copy or alternate the private object store.
    await git(dir, "fetch", "--no-tags", "--no-write-fetch-head", source, s.ref);
    if (options.identity) {
      const [name, email, authorDate] = (await git(source, "show", "-s", "--format=%an%n%ae%n%aI", s.sha)).split("\n");
      const snapshotAuthor = email && email !== "noreply@veltic.dev" ? { name: name!, email } : options.identity.author;
      sha = await commitFiles(dir, expected, changes, options.message ?? "Publish Veltic changes", false, {
        ...options.identity,
        author: snapshotAuthor,
        authorDate,
      });
    } else sha = s.sha;
  } else
    sha = await commitFiles(
      dir,
      expected,
      changes,
      options.message ?? "Publish Veltic changes",
      false,
      options.identity,
    );
  const current = await head(dir, row.branch);
  if (current === sha) return { sha, files: await readTextProjection(dir, sha) };
  if (current !== expected)
    throw new VelticError("BAD_REQUEST", "Project main changed before this repository was updated.");
  await git(dir, "update-ref", `refs/heads/${row.branch}`, sha, expected);
  return { sha, files: await readTextProjection(dir, sha) };
}

/* Published-only bundles retain binaries, executable bits, symlinks and large lockfiles.
   Private object stores are never opened by the project walkthrough. */
export async function publishedBundle(repoId: string, sha: string): Promise<Buffer> {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw new Error("Invalid published Git revision.");
  const dir = publishedPath(repoId);
  await git(dir, "merge-base", "--is-ancestor", sha, "HEAD");
  const temp = await mkdtemp(path.join(tmpdir(), "veltic-published-bundle-"));
  try {
    const file = path.join(temp, "published.bundle");
    await git(dir, "bundle", "create", file, "HEAD");
    return await readFile(file);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export interface MergeMetadata {
  reviewerUserId: string;
  authorUserId: string;
  taskKey: string;
  taskTitle: string;
  reviewId: string;
  frozenAuthor?: { name: string; email: string };
  frozenCommitter?: { name: string; email: string };
  committedAt?: string;
}
export async function mergeCommitIdentity(db: Executor, metadata: MergeMetadata) {
  const [author, committer] = await Promise.all([
    metadata.frozenAuthor ?? person(db, metadata.authorUserId),
    metadata.frozenCommitter ?? person(db, metadata.reviewerUserId),
  ]);
  if (!author || !committer) throw new Error("The review author or merging reviewer is unavailable.");
  const clean = (value: string) => value.replace(/[\r\n]+/g, " ").trim();
  return {
    identity: { author, committer, ...(metadata.committedAt ? { committerDate: metadata.committedAt } : {}) },
    message: `${clean(metadata.taskKey)}: ${clean(metadata.taskTitle)} (#review ${clean(metadata.reviewId)})`,
  };
}
