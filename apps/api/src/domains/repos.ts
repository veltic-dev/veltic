import type { JobHandler } from "@veltic/db";
import { applyAppSetup } from "@veltic/agents";
import { insertTask } from "@veltic/board";
import * as gitsvc from "@veltic/gitsvc";
import { contracts } from "@veltic/shared";
import { demoOnly } from "../demo-only.ts";
import { op } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
/* Multi-repository import */
import { importProjectRepositories } from "./projects-import.ts";
// Verified GitHub trigger deliveries
import { githubTriggerJobs } from "./github-triggers.ts";

export const repoOps = {
  /* Multi-repository import */
  importRepos: op(contracts.importRepos, importProjectRepositories),
  listRepos: op(contracts.listRepos, gitsvc.listRepos),
  getRepo: op(contracts.getRepo, gitsvc.getRepo),
  exportCode: op(contracts.exportCode, gitsvc.exportCode),
  createRepo: op(contracts.createRepo, gitsvc.createRepo),
  updateRepo: op(contracts.updateRepo, gitsvc.updateRepoDetails),
  // GitHub review mirrors
  setReviewMirror: op(contracts.setReviewMirror, gitsvc.setReviewMirror),
  syncGithub: op(contracts.syncGithub, gitsvc.syncGithub),
  disconnectGithub: op(contracts.disconnectGithub, gitsvc.disconnectGithub),
  restoreGithub: op(contracts.restoreGithub, gitsvc.restoreGithub),
  checkGithub: op(contracts.checkGithub, gitsvc.checkGithub),
  simulateGithubPush: op(
    contracts.simulateGithubPush,
    demoOnly("Simulating incoming GitHub changes", gitsvc.simulateGithubPush),
  ),
  getAppSetup: op(contracts.getAppSetup, gitsvc.getAppSetup),
  chooseSetupExample: op(contracts.chooseSetupExample, gitsvc.chooseSetupExample),
  saveStartupCommands: op(contracts.saveStartupCommands, gitsvc.saveStartupCommands),
  resolveSetupStep: op(contracts.resolveSetupStep, gitsvc.resolveSetupStep),
  runSetupChecks: op(contracts.runSetupChecks, gitsvc.runSetupChecks),
  getConnection: op(contracts.getConnection, gitsvc.getConnection),
  /* The sample issue tracker and docs account: mock mode only. */
  connect: op(contracts.connect, demoOnly("The sample issue tracker", gitsvc.connect)),
  setConnectionStatus: op(
    contracts.setConnectionStatus,
    demoOnly("Changing the sample issue tracker's access", gitsvc.setConnectionStatus),
  ),
  importIssue: op(
    contracts.importIssue,
    demoOnly("Importing the sample issue", (ctx, input) => gitsvc.importIssue(ctx, input, insertTask)),
  ),
  sendGuide: op(contracts.sendGuide, demoOnly("Sending the sample guide", gitsvc.sendGuide)),
  getUsage: op(contracts.getUsage, gitsvc.getUsage),
  getIdlePolicy: op(contracts.getIdlePolicy, gitsvc.getIdlePolicy),
  setIdlePolicy: op(contracts.setIdlePolicy, gitsvc.setIdlePolicy),
  simulateIdle: op(contracts.simulateIdle, demoOnly("Simulating an idle timeout", gitsvc.simulateIdle)),
};

export const reposRouter = t.router({
  /* Multi-repository import */
  import: asMutation(repoOps.importRepos),
  list: asQuery(repoOps.listRepos),
  get: asQuery(repoOps.getRepo),
  exportCode: asQuery(repoOps.exportCode),
  create: asMutation(repoOps.createRepo),
  update: asMutation(repoOps.updateRepo),
  // GitHub review mirrors
  setReviewMirror: asMutation(repoOps.setReviewMirror),
  syncGithub: asMutation(repoOps.syncGithub),
  disconnectGithub: asMutation(repoOps.disconnectGithub),
  restoreGithub: asMutation(repoOps.restoreGithub),
  checkGithub: asMutation(repoOps.checkGithub),
  simulateGithubPush: asMutation(repoOps.simulateGithubPush),
  appSetup: asQuery(repoOps.getAppSetup),
  chooseSetupExample: asMutation(repoOps.chooseSetupExample),
  saveStartupCommands: asMutation(repoOps.saveStartupCommands),
  resolveSetupStep: asMutation(repoOps.resolveSetupStep),
  runSetupChecks: asMutation(repoOps.runSetupChecks),
  connection: asQuery(repoOps.getConnection),
  connect: asMutation(repoOps.connect),
  setConnectionStatus: asMutation(repoOps.setConnectionStatus),
  importIssue: asMutation(repoOps.importIssue),
  sendGuide: asMutation(repoOps.sendGuide),
  usage: asQuery(repoOps.getUsage),
  idlePolicy: asQuery(repoOps.getIdlePolicy),
  setIdlePolicy: asMutation(repoOps.setIdlePolicy),
  simulateIdle: asMutation(repoOps.simulateIdle),
});

/* Background work for mocked progress, keyed by job kind (see @veltic/db schedule):
   GitHub sync of the published branch and app setup checks. */
/* When your app setup's checks pass, your running workspaces on that repository pick up the
   setup; the agents area's applyAppSetup does nothing unless the setup is ready. */
const setupCheck = gitsvc.jobs[gitsvc.SETUP_CHECK_JOB]!;
export const repoJobs: Record<string, JobHandler> = {
  ...gitsvc.jobs,
  ...githubTriggerJobs,
  [gitsvc.SETUP_CHECK_JOB]: async (db, job) => {
    await setupCheck(db, job);
    await applyAppSetup(db, {
      accountId: job.accountId,
      ownerUserId: String(job.payload.ownerUserId),
      repositoryId: String(job.payload.repoId),
    });
  },
};
