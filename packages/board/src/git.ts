import type { Executor, schema } from "@veltic/db";
import type { ReviewChange } from "@veltic/shared";

type RepoRow = typeof schema.repositories.$inferSelect;
export interface ReviewGitSnapshot {
  repoId: string;
  workspaceId: string;
  sha: string;
  base: string;
  ref: string;
}
interface BoardGit {
  hydrate(db: Executor, row: RepoRow): Promise<RepoRow>;
  resolveBase(row: RepoRow, sha: string): string;
  snapshot(
    db: Executor,
    workspace: { id: string; accountId: string; projectId: string },
    changes: ReviewChange[],
    id: string,
    options?: { retainLegacy?: boolean },
  ): Promise<Record<string, ReviewGitSnapshot>>;
  files(
    snapshot: ReviewGitSnapshot,
    paths?: string[],
  ): Promise<{ base: Record<string, string>; files: Record<string, string> }>;
  baseFiles(row: RepoRow, sha: string, paths?: string[]): Promise<Record<string, string>>;
  workingFile?(row: RepoRow, workspaceId: string, file: string, revision?: string): Promise<string | null>;
}
/* The API supplies Git operations so the board keeps no dependency on the Git service. */
export let boardGit: BoardGit | undefined;
export const configureBoardGit = (adapter: BoardGit) => {
  boardGit = adapter;
};
export const baseRevision = (row: RepoRow | undefined, sha: string) =>
  row && boardGit ? boardGit.resolveBase(row, sha) : sha;

type Workspace = typeof schema.agentWorkspaces.$inferSelect;
export let boardWorkspaceStorage:
  ((db: Executor, row: Workspace, body: Record<string, unknown>) => Promise<Record<string, unknown>>) | undefined;
export const configureBoardWorkspaceStorage = (compact: NonNullable<typeof boardWorkspaceStorage>) => {
  boardWorkspaceStorage = compact;
};
