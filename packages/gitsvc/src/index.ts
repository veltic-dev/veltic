// GitHub App
import { reviewMirrorJobs } from "./review-mirror.ts";
export * from "./review-mirror.ts";
import { githubAppJobs } from "./github-app-webhooks.ts";
export * from "./github-app.ts";
export * from "./github-app-webhooks.ts";
export type { GithubGitCredential } from "./live.ts";
import type { JobHandler } from "@veltic/db";
import { CHECK_JOB, checkJob, SYNC_JOB, syncJob } from "./github.ts";
import { SETUP_CHECK_JOB, setupCheckJob } from "./setup.ts";

/* Local authoritative Git and repository-scoped environment operations. GitHub, app setup
   checks and connections remain deterministic simulations in mock mode. */
export { createRepo, exportCode, getRepo, listRepos, updateRepoDetails } from "./repos.ts";
export {
  checkGithub,
  disconnectGithub,
  noteGithubPush,
  publishToMain,
  restoreGithub,
  simulateGithubPush,
  syncGithub,
} from "./github.ts";
export { chooseSetupExample, getAppSetup, resolveSetupStep, runSetupChecks, saveStartupCommands } from "./setup.ts";
export { connect, getConnection, importIssue, sendGuide, setConnectionStatus } from "./connections.ts";
export { getIdlePolicy, getUsage, setIdlePolicy, simulateIdle } from "./usage.ts";

export { SETUP_CHECK_JOB };
export { importFromGithub, liveGithub, pushToGithub } from "./live.ts";
export const jobs: Record<string, JobHandler> = {
  ...githubAppJobs,
  ...reviewMirrorJobs,
  [SYNC_JOB]: syncJob,
  [CHECK_JOB]: checkJob,
  [SETUP_CHECK_JOB]: setupCheckJob,
};

// Hosted Git
export {
  backfillGit,
  hydrateRepository,
  resolveBase,
  snapshotChanges,
  snapshotFiles,
  publishedBaseFiles,
  publishedFileManifest,
  publishedFile,
  privateWorkspaceFile,
  privateWorkspaceManifest,
  retainWorkspaceGitFiles,
  checkpointWorkspaceFiles,
} from "./hosted.ts";
export type { GitSnapshot } from "./hosted.ts";
export {
  publishedPath,
  privatePath,
  ensurePrivate,
  gitCommand,
  git,
  head,
  readFiles,
  readFileManifest,
  readGitFile,
  installWorkHook,
  GitCommandError,
} from "./storage.ts";
export {
  issueGitToken,
  revokeGitTokens,
  issueWorkspaceToken,
  authorizeGitToken,
  issueCloneToken,
  revokeCloneTokens,
  authorizeCloneToken,
  CLONE_TOKEN_PREFIX,
} from "./tokens.ts";
export { inspectGit } from "./inspect.ts";
// Sandbox review checks
export { runLiveReviewChecks, stopProjectReviewChecks } from "./review-checks.ts";

// Published import and walkthrough helpers
export { publishedBundle } from "./hosted.ts";
export { detectedStack } from "./stack.ts";
// Project deletion
export { deleteProjectGit } from "./removal.ts";

// Saved repository app setup
export { assertSecretFreeAppSetup, effectiveAppSetup } from "./setup.ts";
export { detectAppSetup } from "./detect-setup.ts";
