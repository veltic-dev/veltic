import type { JobHandler } from "@veltic/db";
import * as board from "@veltic/board";
import {
  hydrateRepository,
  resolveBase,
  snapshotChanges,
  snapshotFiles,
  publishedBaseFiles,
  privateWorkspaceFile,
  publishToMain,
} from "@veltic/gitsvc";
import { contracts, type WorkspaceBody } from "@veltic/shared";
import { compactWorkspaceFiles } from "@veltic/agents";
import { asMutation, asQuery, t } from "../procedures.ts";
// Sandbox review checks
import { runLiveReviewChecks } from "@veltic/gitsvc";
import { demoOnly } from "../demo-only.ts";
import { op } from "../op.ts";

// Hosted Git
board.configureBoardGit({
  hydrate: hydrateRepository,
  resolveBase,
  snapshot: snapshotChanges,
  files: snapshotFiles,
  baseFiles: publishedBaseFiles,
  workingFile: privateWorkspaceFile,
});

board.configureBoardWorkspaceStorage(async (db, row, body) => {
  await compactWorkspaceFiles(db, row, body as unknown as WorkspaceBody);
  return body;
});

export const boardOps = {
  listTasks: op(contracts.listTasks, board.listTasks),
  getTask: op(contracts.getBoardTask, board.getTask),
  listSharedChanges: op(contracts.listSharedChanges, board.listSharedChanges),
  getReview: op(contracts.getSharedChange, board.getSharedChange),
  reviewsWaiting: op(contracts.reviewsWaiting, board.reviewsWaiting),
  listMembers: op(contracts.listProjectMembers, board.listProjectMembers),
  myInvitations: op(contracts.myProjectInvitations, (ctx) => board.myProjectInvitations(ctx)),
  shareableChanges: op(contracts.shareableChanges, board.shareableChanges),
  reconcilePlan: op(contracts.reconcilePlan, board.reconcilePlan),
  myTaskAgents: op(contracts.myTaskAgents, board.myTaskAgents),
  moveTask: op(contracts.moveTask, board.moveTask),
  createTask: op(contracts.createTask, board.createTask),
  updateTask: op(contracts.updateTask, board.updateTask),
  commentOnTask: op(contracts.commentOnTask, board.commentOnTask),
  inviteMember: op(contracts.inviteProjectMember, board.inviteProjectMember),
  revokeInvitation: op(contracts.revokeProjectInvitation, board.revokeProjectInvitation),
  respondToInvitation: op(contracts.respondToProjectInvitation, board.respondToProjectInvitation),
  removeMember: op(contracts.removeProjectMember, board.removeProjectMember),
  shareChanges: op(contracts.shareChanges, board.shareChanges),
  commentOnReview: op(contracts.commentOnReview, board.commentOnReview),
  resolveThread: op(contracts.resolveReviewThread, board.resolveReviewThread),
  runChecks: op(contracts.runReviewChecks, board.runReviewChecks),
  // GitHub review mirrors
  closeReview: op(contracts.closeReview, board.closeReview),
  merge: op(contracts.mergeReview, board.mergeReview),
  interruptMerge: op(
    contracts.interruptReviewMerge,
    demoOnly("Interrupting a merge on purpose", board.interruptReviewMerge),
  ),
  sendFeedback: op(contracts.sendReviewFeedback, board.sendReviewFeedback),
  prepareAuthor: op(contracts.prepareReviewWorkspace, board.prepareReviewWorkspace),
  applyFeedback: op(contracts.applyReviewFeedback, board.applyReviewFeedback),
  saveCorrection: op(contracts.saveReviewCorrection, board.saveReviewCorrection),
  reconcile: op(contracts.reconcileReview, board.reconcileReview),
};

/* Router keys match each contract name after "board.". */
export const boardRouter = t.router({
  listTasks: asQuery(boardOps.listTasks),
  getTask: asQuery(boardOps.getTask),
  listSharedChanges: asQuery(boardOps.listSharedChanges),
  getReview: asQuery(boardOps.getReview),
  reviewsWaiting: asQuery(boardOps.reviewsWaiting),
  listMembers: asQuery(boardOps.listMembers),
  myInvitations: asQuery(boardOps.myInvitations),
  shareableChanges: asQuery(boardOps.shareableChanges),
  reconcilePlan: asQuery(boardOps.reconcilePlan),
  myTaskAgents: asQuery(boardOps.myTaskAgents),
  moveTask: asMutation(boardOps.moveTask),
  createTask: asMutation(boardOps.createTask),
  updateTask: asMutation(boardOps.updateTask),
  commentOnTask: asMutation(boardOps.commentOnTask),
  inviteMember: asMutation(boardOps.inviteMember),
  revokeInvitation: asMutation(boardOps.revokeInvitation),
  respondToInvitation: asMutation(boardOps.respondToInvitation),
  removeMember: asMutation(boardOps.removeMember),
  shareChanges: asMutation(boardOps.shareChanges),
  commentOnReview: asMutation(boardOps.commentOnReview),
  resolveThread: asMutation(boardOps.resolveThread),
  runChecks: asMutation(boardOps.runChecks),
  // GitHub review mirrors
  closeReview: asMutation(boardOps.closeReview),
  merge: asMutation(boardOps.merge),
  interruptMerge: asMutation(boardOps.interruptMerge),
  sendFeedback: asMutation(boardOps.sendFeedback),
  prepareAuthor: asMutation(boardOps.prepareAuthor),
  applyFeedback: asMutation(boardOps.applyFeedback),
  saveCorrection: asMutation(boardOps.saveCorrection),
  reconcile: asMutation(boardOps.reconcile),
});

/* Background work for simulated progress, keyed by job kind (see @veltic/db schedule).
   Merges publish through the Git service. */
// Sandbox review checks
export const boardJobs: Record<string, JobHandler> = board.boardJobs(publishToMain, (db, input, resourcesDb) =>
  runLiveReviewChecks(db, input, undefined, resourcesDb),
);
