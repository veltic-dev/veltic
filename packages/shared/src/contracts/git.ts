import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

const scope = { repoId: id, workspaceId: id, expectedRevision: revision, idempotencyKey };
export const gitContracts = {
  issueGitToken: mutation({
    name: "git.issueToken",
    path: "/repositories/:repoId/workspaces/:workspaceId/git-token",
    summary: "Issue a one-hour credential for your workspace's Git repository",
    scope: "owner",
    input: z.object(scope),
    output: z.object({ token: z.string(), expiresAt: z.string(), head: z.string() }),
  }),
  revokeGitTokens: mutation({
    name: "git.revokeTokens",
    path: "/repositories/:repoId/workspaces/:workspaceId/git-token/revoke",
    summary: "Revoke your workspace's Git credentials for this repository",
    scope: "owner",
    input: z.object(scope),
    output: z.object({ revoked: z.literal(true) }),
  }),
  issueCloneToken: mutation({
    name: "git.issueCloneToken",
    path: "/repositories/:repoId/workspaces/:workspaceId/clone-token",
    summary: "Issue a one-hour, read-only credential to clone the repository's published branch",
    scope: "owner",
    input: z.object(scope),
    output: z.object({ token: z.string(), expiresAt: z.string() }),
  }),
  revokeCloneTokens: mutation({
    name: "git.revokeCloneTokens",
    path: "/repositories/:repoId/workspaces/:workspaceId/clone-token/revoke",
    summary: "Revoke your clone credentials for this repository, leaving the agent's own Git access",
    scope: "owner",
    input: z.object(scope),
    output: z.object({ revoked: z.literal(true) }),
  }),
  inspectGit: query({
    name: "git.inspect",
    path: "/repositories/:repoId/git-inspect",
    scope: "project",
    summary: "Read a file, diff or blame from published Git history",
    input: z.object({
      repoId: id,
      kind: z.enum(["file", "diff", "blame"]),
      file: z.string().min(1).max(1000),
      revision: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
      from: z
        .string()
        .regex(/^[0-9a-f]{40}$/)
        .optional(),
    }),
    output: z.object({ sha: z.string(), text: z.string() }),
  }),
};
