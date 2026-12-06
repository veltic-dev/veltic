import { requireAction, requireOwnWorkspace, schema, type Executor } from "@veltic/db";
import { notFound, staleRevision, type AuthContext } from "@veltic/shared";
import { and, eq, gt, isNull, like } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { requireRepo, type Ctx } from "./common.ts";
import { hydrateRepository, initializeWorkspaceRepository } from "./hosted.ts";

const { gitTokens } = schema;
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
export async function ownGitScope(db: Executor, ctx: AuthContext, repoId: string, workspaceId: string, lock = false) {
  const workspace = await requireOwnWorkspace(db, ctx, workspaceId, { lock });
  const repo = await requireRepo(db, ctx, repoId);
  if (
    repo.projectId !== workspace.projectId ||
    !((workspace.body as { repos?: string[] }).repos ?? []).includes(repo.slug)
  )
    throw notFound("Repository");
  return { workspace, repo };
}
export async function issueWorkspaceToken(db: Executor, ctx: AuthContext, repoId: string, workspaceId: string) {
  const { repo, workspace } = await ownGitScope(db, ctx, repoId, workspaceId);
  await requireAction(db, ctx, "workspace.write", { workspaceId });
  const row = await hydrateRepository(db, repo);
  await initializeWorkspaceRepository(row, workspace);
  const token = `vg_${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + 60 * 60_000);
  await db.insert(gitTokens).values({
    accountId: ctx.accountId,
    ownerUserId: ctx.userId,
    workspaceId,
    repositoryId: repoId,
    tokenHash: hash(token),
    expiresAt,
  });
  return { token, expiresAt: expiresAt.toISOString(), head: row.sha };
}
export async function issueGitToken(
  { db, ...ctx }: Ctx,
  input: {
    repoId: string;
    workspaceId: string;
    expectedRevision: number;
  },
) {
  const { workspace } = await ownGitScope(db, ctx, input.repoId, input.workspaceId, true);
  if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
  return issueWorkspaceToken(db, ctx, input.repoId, input.workspaceId);
}
export async function revokeGitTokens(
  { db, ...ctx }: Ctx,
  input: {
    repoId: string;
    workspaceId: string;
    expectedRevision: number;
  },
) {
  const { workspace } = await ownGitScope(db, ctx, input.repoId, input.workspaceId, true);
  if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
  await db
    .update(gitTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(gitTokens.accountId, ctx.accountId),
        eq(gitTokens.ownerUserId, ctx.userId),
        eq(gitTokens.workspaceId, input.workspaceId),
        eq(gitTokens.repositoryId, input.repoId),
        isNull(gitTokens.revokedAt),
      ),
    );
  return { revoked: true as const };
}
export async function authorizeGitToken(
  db: Executor,
  token: string,
  repoId: string,
  workspaceId?: string,
  { write = false } = {},
) {
  const [row] = await db
    .select()
    .from(gitTokens)
    .where(
      and(
        eq(gitTokens.tokenHash, hash(token)),
        eq(gitTokens.repositoryId, repoId),
        ...(workspaceId ? [eq(gitTokens.workspaceId, workspaceId)] : []),
        gt(gitTokens.expiresAt, new Date()),
        isNull(gitTokens.revokedAt),
      ),
    );
  if (!row) throw notFound("Repository");
  const ctx = { accountId: row.accountId, userId: row.ownerUserId };
  await ownGitScope(db, ctx, repoId, row.workspaceId);
  await requireAction(db, ctx, write ? "workspace.write" : "workspace.read", { workspaceId: row.workspaceId });
  return ctx;
}

/* Clone credentials: what a person pastes into Git to clone a repository's published
   branch. They only read (upload-pack) published history, never an agent workspace's
   private refs, and revoking them leaves the agent's own credentials alone. Their stored
   hash carries a "clone:" prefix, so a clone credential can never match a workspace
   credential's lookup above, however it is presented. */
export const CLONE_TOKEN_PREFIX = "vgc_";
const cloneHash = (token: string) => `clone:${hash(token)}`;
type CloneScope = { repoId: string; workspaceId: string; expectedRevision: number };

export async function issueCloneToken({ db, ...ctx }: Ctx, input: CloneScope) {
  const { workspace, repo } = await ownGitScope(db, ctx, input.repoId, input.workspaceId, true);
  if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
  await requireAction(db, ctx, "project.read", { projectId: repo.projectId });
  const token = `${CLONE_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const expiresAt = new Date(Date.now() + 60 * 60_000);
  await db.insert(gitTokens).values({
    accountId: ctx.accountId,
    ownerUserId: ctx.userId,
    workspaceId: input.workspaceId,
    repositoryId: input.repoId,
    tokenHash: cloneHash(token),
    expiresAt,
  });
  return { token, expiresAt: expiresAt.toISOString() };
}

export async function revokeCloneTokens({ db, ...ctx }: Ctx, input: CloneScope) {
  const { workspace } = await ownGitScope(db, ctx, input.repoId, input.workspaceId, true);
  if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
  await db
    .update(gitTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(gitTokens.accountId, ctx.accountId),
        eq(gitTokens.ownerUserId, ctx.userId),
        eq(gitTokens.workspaceId, input.workspaceId),
        eq(gitTokens.repositoryId, input.repoId),
        like(gitTokens.tokenHash, "clone:%"),
        isNull(gitTokens.revokedAt),
      ),
    );
  return { revoked: true as const };
}

export async function authorizeCloneToken(db: Executor, token: string, repoId: string) {
  const [row] = await db
    .select()
    .from(gitTokens)
    .where(
      and(
        eq(gitTokens.tokenHash, cloneHash(token)),
        eq(gitTokens.repositoryId, repoId),
        gt(gitTokens.expiresAt, new Date()),
        isNull(gitTokens.revokedAt),
      ),
    );
  if (!row) throw notFound("Repository");
  const ctx = { accountId: row.accountId, userId: row.ownerUserId };
  const { repo } = await ownGitScope(db, ctx, repoId, row.workspaceId);
  await requireAction(db, ctx, "project.read", { projectId: repo.projectId });
  return ctx;
}
