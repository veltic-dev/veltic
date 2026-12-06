import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* Ferryman is Pawel's alone, so its repository and Pawel's setup, connection and workspaces
   there are out of Sarah's reach; Pawel's Lumen workspace is private to him. */
export const repoFixtures: Fixtures = async ({ ids }) => ({
  /* Multi-repository import */
  "repos.import": { projectId: ids.ferryman, remotes: ["Larkspur/private-import"], idempotencyKey: key() },
  "repos.list": { projectId: ids.ferryman },
  "repos.get": { repoId: ids.ferrymanRepo },
  "repos.exportCode": { repoId: ids.ferrymanRepo },
  "repos.create": {
    projectId: ids.ferryman,
    source: "new",
    name: "privacy-probe",
    stack: "Other",
    idempotencyKey: key(),
  },
  "repos.update": {
    repoId: ids.ferrymanRepo,
    name: "renamed",
    description: "",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  // GitHub review mirrors
  "repos.setReviewMirror": { repoId: ids.ferrymanRepo, enabled: true, expectedRevision: 0, idempotencyKey: key() },
  "repos.syncGithub": {
    repoId: ids.ferrymanRepo,
    remote: "Larkspur/ferryman-core",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "repos.disconnectGithub": { repoId: ids.ferrymanRepo, expectedRevision: 0, idempotencyKey: key() },
  "repos.restoreGithub": { repoId: ids.ferrymanRepo, expectedRevision: 0, idempotencyKey: key() },
  "repos.checkGithub": { repoId: ids.ferrymanRepo, expectedRevision: 0, idempotencyKey: key() },
  "repos.simulateGithubPush": { repoId: ids.ferrymanRepo, expectedRevision: 0, idempotencyKey: key() },
  "repos.appSetup": { repoId: ids.ferrymanRepo },
  "repos.chooseSetupExample": {
    repoId: ids.ferrymanRepo,
    profile: "starter",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "repos.saveStartupCommands": {
    repoId: ids.ferrymanRepo,
    web: "pnpm dev",
    api: "",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "repos.resolveSetupStep": { repoId: ids.ferrymanRepo, step: "secret", expectedRevision: 0, idempotencyKey: key() },
  "repos.runSetupChecks": { repoId: ids.ferrymanRepo, expectedRevision: 0, idempotencyKey: key() },
  "repos.connection": { projectId: ids.ferryman },
  "repos.connect": {
    projectId: ids.ferryman,
    repoId: ids.ferrymanRepo,
    scope: "issues-docs",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "repos.setConnectionStatus": {
    projectId: ids.ferryman,
    status: "expired",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "repos.importIssue": { projectId: ids.ferryman, idempotencyKey: key() },
  "repos.sendGuide": { projectId: ids.ferryman, workspaceId: ids.pawelFerryman, idempotencyKey: key() },
  "repos.usage": {},
  "repos.idlePolicy": { workspaceId: ids.pawelLumen },
  "repos.setIdlePolicy": { workspaceId: ids.pawelLumen, policy: "30", expectedRevision: 0, idempotencyKey: key() },
  "repos.simulateIdle": { workspaceId: ids.pawelLumen, idempotencyKey: key() },
});
