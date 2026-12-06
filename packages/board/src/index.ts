/* The shared board: tasks, membership, review snapshots and merge. The only production
   writer of tasks.status (see common.ts setTaskStatus). */
export { candidateOf, diffStats, lineDiff } from "./diff.ts";
export { boardJobs, type PublishToMain } from "./jobs.ts";
export {
  inviteProjectMember,
  listProjectMembers,
  myProjectInvitations,
  removeProjectMember,
  respondToProjectInvitation,
  revokeProjectInvitation,
} from "./members.ts";
export {
  closeReview,
  commentOnReview,
  getSharedChange,
  interruptReviewMerge,
  listSharedChanges,
  mergeReview,
  resolveReviewThread,
  reviewsWaiting,
  runReviewChecks,
} from "./reviews.ts";
export {
  applyReviewFeedback,
  myTaskAgents,
  prepareReviewWorkspace,
  reconcilePlan,
  reconcileReview,
  saveReviewCorrection,
  sendReviewFeedback,
  shareableChanges,
  shareChanges,
} from "./sharing.ts";
export {
  commentOnTask,
  createTask,
  getTask,
  insertTask,
  listProjects,
  listTasks,
  moveTask,
  updateTask,
} from "./tasks.ts";

// Hosted Git
export { configureBoardGit, configureBoardWorkspaceStorage } from "./git.ts";
// Product loop
export { appendTaskEvent } from "./common.ts";

// Rubric checks
export { queueRubricGrade, snapshotShas } from "./rubrics.ts";
export {
  readBody,
  saveShare,
  memberShare,
  toReview,
  hydrateReviewChanges,
  type ReviewBody,
  type ShareRow,
  type StoredCheck,
} from "./reviews.ts";
