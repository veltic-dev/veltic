import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const gitFixtures: Fixtures = async ({ ids }) => ({
  "git.issueToken": {
    repoId: ids.ferrymanRepo,
    workspaceId: ids.pawelFerryman,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "git.revokeTokens": {
    repoId: ids.ferrymanRepo,
    workspaceId: ids.pawelFerryman,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "git.issueCloneToken": {
    repoId: ids.ferrymanRepo,
    workspaceId: ids.pawelFerryman,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "git.revokeCloneTokens": {
    repoId: ids.ferrymanRepo,
    workspaceId: ids.pawelFerryman,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "git.inspect": { repoId: ids.ferrymanRepo, kind: "file", file: "README.md" },
});
