import { z } from "zod";
import { id, json, revision, timestamp } from "./common.ts";
import { projectRole } from "./authorization.ts";
import { rubricCheck } from "./rubrics.ts";

/* The shared board: tasks, their discussion, project membership and the review snapshots
   published onto tasks. Inputs are authored here once and reused by the API and forms. */
export const taskStatus = z.enum(["todo", "doing", "review", "done"]);
export const taskPriority = z.enum(["normal", "high"]);
export const taskRubric = z.array(z.string().trim().min(1).max(200)).min(1).max(8);
export const task = z.object({
  id,
  projectId: id,
  key: z.string(),
  title: z.string(),
  description: z.string(),
  rubric: taskRubric.nullable(),
  status: taskStatus,
  priority: z.string(),
  assigneeUserId: z.string().nullable(),
  repos: z.array(z.string()),
  blockedBy: z.array(id),
  extras: json,
  revision,
  updatedAt: timestamp,
});

export const taskTitle = z.string().trim().min(1, "Give the task a title.").max(100);
export const taskDescription = z.string().trim().max(5000);
export const repoSlugs = z.array(z.string().min(1).max(100)).max(20);
export const newTask = z.object({
  title: taskTitle,
  description: taskDescription.default(""),
  rubric: taskRubric.nullable().optional(),
  repos: repoSlugs,
  status: taskStatus.default("todo"),
  /* Where the task came from, when another tool created it (an imported issue, preview
     feedback). Shown in the task dialog. */
  externalSource: z.string().trim().max(100).optional(),
  externalId: z.string().trim().max(100).optional(),
});
export const taskChanges = z.object({
  title: taskTitle,
  description: taskDescription,
  rubric: taskRubric.nullable().optional(),
  status: taskStatus,
  assigneeUserId: z.string().min(1),
  priority: taskPriority,
  repos: repoSlugs,
  blockedBy: id.nullable(),
});

/* Attachments travel as data URLs and must fit one API request. */
export const ATTACHMENT_TYPES = ["image/png", "image/jpeg", "image/webp", "text/plain", "application/pdf"] as const;
export const ATTACHMENT_MAX_BYTES = 500 * 1024;
export const attachmentInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    type: z.enum(ATTACHMENT_TYPES),
    data: z.string().max(Math.ceil((ATTACHMENT_MAX_BYTES * 4) / 3) + 64),
  })
  .refine((a) => a.data.startsWith(`data:${a.type};base64,`), "The attachment isn't a supported file.");
export const commentText = z.string().trim().max(2000);
export const taskComment = z.object({
  id,
  authorUserId: z.string(),
  text: z.string(),
  attachment: z.object({ name: z.string(), type: z.string(), data: z.string() }).nullable(),
  createdAt: timestamp,
});

/* Review snapshots. The stored body is immutable content plus mutable review state. */
export const reviewChange = z.object({
  repo: z.string(),
  file: z.string(),
  base: z.string(),
  baseSha: z.string(),
  content: z.string(),
  contentHash: z.string().optional(),
  baseHash: z.string().optional(),
  deleted: z.boolean().optional(),
});
export const checkStatus = z.enum(["passed", "failed", "neutral", "pending", "running"]);
export const reviewCheck = z.object({
  rubric: rubricCheck.optional(),
  // Sandbox review checks
  command: z.string().nullable().optional(),
  snapshotShas: z.record(z.string(), z.string()).nullable().optional(),
  name: z.string(),
  status: checkStatus,
  output: z.string(),
  candidate: z.string(),
  outdated: z.boolean(),
  detailsUrl: z.string().url().nullable().optional(),
  required: z.boolean().default(true),
});
export const githubReviewFeedback = z.object({
  provider: z.literal("github"),
  authorLogin: z.string(),
  bot: z.literal(true),
  commitSha: z.string(),
  url: z.string().url(),
});
export const reviewComment = z.object({
  id: z.string(),
  authorUserId: z.string(),
  text: z.string(),
  file: z.string(),
  request: z.boolean(),
  resolved: z.boolean(),
  addressed: z.boolean(),
  response: z.string().nullable(),
  external: githubReviewFeedback.optional(),
});
export const diffRow = z.object({
  type: z.enum(["ctx", "add", "del"]),
  old: z.number().int().nullable(),
  new: z.number().int().nullable(),
  text: z.string(),
});
export const binaryFileInfo = z.object({
  size: z.number().int().nonnegative(),
  mime: z.string().nullable(),
  preview: z.string().nullable(),
});
export const fileWarning = z.object({
  repo: z.string(),
  file: z.string(),
  size: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  reason: z.string(),
});
export const reviewFile = z.object({
  repo: z.string(),
  file: z.string(),
  added: z.number().int(),
  removed: z.number().int(),
  rows: z.array(diffRow),
  binary: binaryFileInfo.nullable().optional(),
});
export const reviewRepo = z.object({
  slug: z.string(),
  baseSha: z.string(),
  headSha: z.string(),
  stale: z.boolean(),
  merged: z.boolean(),
  mergedSha: z.string().nullable(),
  error: z.string().nullable(),
});
export const reviewStatus = z.enum(["review", "merged", "superseded", "closed"]);
/* What a member sees of a snapshot. Blockers, labels and the diff are computed on the
   server from the published content and the current heads; `source` is set only for the
   author's own private workspace. */
export const review = z.object({
  id,
  projectId: id,
  taskId: id,
  taskKey: z.string(),
  otherOpenReviews: z.number().int().nonnegative().optional(),
  authorUserId: z.string(),
  status: reviewStatus,
  version: z.number().int().positive(),
  candidate: z.string(),
  createdAt: timestamp,
  files: z.array(reviewFile),
  repos: z.array(reviewRepo),
  githubMirrorPending: z.boolean().default(false),
  githubMirrorError: z.string().nullable().default(null),
  githubPullRequests: z
    .array(
      z.object({
        repoId: id,
        number: z.number().int().positive(),
        url: z.string().url(),
        state: z.enum(["draft", "open", "merged", "closed"]),
        headSha: z.string(),
      }),
    )
    .default([]),
  missingChecks: z.array(z.object({ slug: z.string(), repoId: id })).optional(),
  checks: z.array(reviewCheck),
  checksRunning: z.boolean(),
  comments: z.array(reviewComment),
  merging: z.boolean(),
  interruptArmed: z.boolean(),
  partial: z.boolean(),
  stale: z.boolean(),
  blocked: z.string(),
  label: z.string(),
  tone: z.enum(["done", "waiting", "running"]),
  source: z.object({ workspaceId: id, name: z.string() }).nullable(),
  revision,
});
export const sharedChange = z.object({
  id,
  projectId: id,
  taskId: id,
  taskKey: z.string(),
  authorUserId: z.string(),
  status: reviewStatus,
  files: z.number().int(),
  version: z.number().int().positive(),
  revision,
  updatedAt: timestamp,
});
export const reviewWaiting = z.object({
  id,
  projectId: id,
  taskId: id,
  taskKey: z.string(),
  taskTitle: z.string(),
  authorUserId: z.string(),
  authorName: z.string(),
  files: z.number().int(),
  rubricSummary: z.string().optional(),
});
export const taskDetail = z.object({
  task,
  comments: z.array(taskComment),
  reviews: z.array(review),
});

export const reviewCommentInput = z.object({
  text: commentText.min(1, "Write a review comment."),
  file: z.string().max(300).default(""),
  request: z.boolean().default(false),
});

/* Membership. Members share tasks, published code and reviews; never private work. */
export const projectMember = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  initials: z.string(),
  role: projectRole,
});
export const invitation = z.object({ id, projectId: id, email: z.string(), createdAt: timestamp });
export const projectMembers = z.object({ members: z.array(projectMember), invitations: z.array(invitation) });
export const myInvitation = z.object({
  id,
  projectId: id,
  projectName: z.string(),
  invitedBy: z.string().nullable(),
  createdAt: timestamp,
});
export const inviteEmail = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email address.");

/* Sharing from your own workspace, feedback back into it, and private reconciliation. */
export const fileRef = z.object({ repo: z.string().min(1).max(100), file: z.string().min(1).max(300) });
export const shareableFile = fileRef.extend({
  selected: z.boolean(),
  added: z.number().int(),
  removed: z.number().int(),
  binary: binaryFileInfo.nullable().optional(),
});
export const shareableChanges = z.object({
  workspaceId: id,
  workspaceName: z.string(),
  projectId: id,
  taskId: id.nullable(),
  files: z.array(shareableFile),
  warnings: z.array(fileWarning).optional(),
});
/* Your own agents on the board's cards: the state line and how many files changed. */
export const taskAgent = z.object({
  workspaceId: id,
  taskId: id,
  name: z.string(),
  status: z.string(),
  attention: z.enum(["waiting", "limit", "failed"]).nullable(),
  changes: z.number().int(),
});
export const feedbackSent = z.object({
  workspaceId: id,
  workspaceName: z.string(),
  comments: z.number().int(),
  checks: z.number().int(),
});
export const applyFeedbackResult = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("applied") }),
  z.object({ outcome: z.literal("divergent"), worktree: z.string(), files: z.array(z.string()) }),
  z.object({ outcome: z.literal("manual"), repo: z.string(), file: z.string(), content: z.string() }),
  z.object({ outcome: z.literal("blocked"), message: z.string() }),
]);
export const reconcileItem = z.object({
  repo: z.string(),
  file: z.string(),
  headSha: z.string(),
  kind: z.enum(["selected", "private", "github"]),
  unknownBase: z.boolean(),
  incoming: z.string(),
  deleted: z.boolean().optional(),
  binary: binaryFileInfo.nullable().optional(),
  rows: z.array(diffRow),
});
export const reconcilePlan = z.object({
  workspaceId: id.nullable(),
  workspaceName: z.string(),
  ownerName: z.string(),
  items: z.array(reconcileItem),
  expected: z.record(z.string(), z.string()),
});
export const resolution = z.object({
  choice: z.enum(["incoming", "main", "edit"]),
  content: z.string().max(200_000).optional(),
});

export type Task = z.infer<typeof task>;
export type TaskRubric = z.infer<typeof taskRubric>;
export type TaskStatus = z.infer<typeof taskStatus>;
export type NewTask = z.infer<typeof newTask>;
export type TaskChanges = z.infer<typeof taskChanges>;
export type TaskComment = z.infer<typeof taskComment>;
export type TaskDetail = z.infer<typeof taskDetail>;
export type ReviewChange = z.infer<typeof reviewChange>;
export type Review = z.infer<typeof review>;
export type ReviewComment = z.infer<typeof reviewComment>;
export type ReviewCheck = z.infer<typeof reviewCheck>;
export type DiffRow = z.infer<typeof diffRow>;
export type SharedChange = z.infer<typeof sharedChange>;
export type ReviewWaiting = z.infer<typeof reviewWaiting>;
export type ProjectMember = z.infer<typeof projectMember>;
export type ProjectMembers = z.infer<typeof projectMembers>;
export type MyInvitation = z.infer<typeof myInvitation>;
export type ShareableChanges = z.infer<typeof shareableChanges>;
export type TaskAgent = z.infer<typeof taskAgent>;
export type ApplyFeedbackResult = z.infer<typeof applyFeedbackResult>;
export type ReconcilePlan = z.infer<typeof reconcilePlan>;
export type Resolution = z.infer<typeof resolution>;
