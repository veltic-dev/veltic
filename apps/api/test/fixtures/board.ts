import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* Pawel's board resources that Sarah (same account, not in Ferryman or Aldera) and Olga
   (another account) must not reach: Ferryman's task, members and repository, Pawel's
   merged Aldera snapshot, his Lumen workspace and an invitation he sent in Ferryman. */
export const boardFixtures: Fixtures = async ({ app, pawel, ids }) => {
  const projects = (await trpc(app, pawel, "query", "projects.list", {})).data as Array<{ id: string; key: string }>;
  const aldera = projects.find((p) => p.key === "ACU")!.id;
  const shares = (await trpc(app, pawel, "query", "board.listSharedChanges", { projectId: aldera })).data as Array<{
    id: string;
  }>;
  const shareId = shares[0]!.id;
  const invited = await trpc(app, pawel, "mutation", "board.inviteMember", {
    projectId: ids.ferryman,
    email: "maya@example.com",
    idempotencyKey: key(),
  });
  const invitationId = (invited.data as { invitations: Array<{ id: string }> }).invitations[0]!.id;
  return {
    "board.listTasks": { projectId: ids.ferryman },
    "board.getTask": { taskId: ids.fry12 },
    "board.listSharedChanges": { projectId: aldera },
    "board.getReview": { shareId },
    "board.reviewsWaiting": {},
    "board.listMembers": { projectId: ids.ferryman },
    "board.myInvitations": {},
    "board.shareableChanges": { workspaceId: ids.pawelLumen },
    "board.reconcilePlan": { shareId },
    "board.myTaskAgents": { projectId: ids.ferryman },
    "board.moveTask": { taskId: ids.fry12, to: "done", expectedRevision: 0, idempotencyKey: key() },
    "board.createTask": {
      projectId: ids.ferryman,
      title: "Not my project",
      description: "",
      rubric: ["Only project members can read this task."],
      repos: [],
      status: "todo",
      idempotencyKey: key(),
    },
    "board.updateTask": {
      taskId: ids.fry12,
      title: "Renamed by someone else",
      description: "",
      rubric: ["Only project members can edit this task."],
      status: "done",
      assigneeUserId: "user_pawel",
      priority: "normal",
      repos: [],
      blockedBy: null,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "board.commentOnTask": { taskId: ids.fry12, text: "Hello", idempotencyKey: key() },
    "board.inviteMember": { projectId: ids.ferryman, email: "intruder@example.com", idempotencyKey: key() },
    "board.revokeInvitation": { invitationId, idempotencyKey: key() },
    "board.respondToInvitation": { invitationId, accept: true, idempotencyKey: key() },
    "board.removeMember": { projectId: ids.ferryman, userId: "user_pawel", idempotencyKey: key() },
    "board.shareChanges": {
      workspaceId: ids.pawelLumen,
      taskId: ids.lum24,
      files: [{ repo: "lumen-web", file: "src/pages/login.tsx" }],
      idempotencyKey: key(),
    },
    // GitHub review mirrors
    "board.closeReview": { shareId, expectedRevision: 0, idempotencyKey: key() },
    "board.commentOnReview": { shareId, text: "Looks good", file: "", request: false, idempotencyKey: key() },
    "board.resolveThread": { shareId, commentId: "thread", idempotencyKey: key() },
    "board.runChecks": { shareId, expectedRevision: 0, idempotencyKey: key() },
    "board.merge": { shareId, expectedRevision: 0, idempotencyKey: key() },
    "board.interruptMerge": { shareId, idempotencyKey: key() },
    "board.sendFeedback": { shareId, commentIds: [], checks: ["Typecheck"], idempotencyKey: key() },
    "board.prepareAuthor": { shareId, idempotencyKey: key() },
    "board.applyFeedback": { workspaceId: ids.pawelLumen, idempotencyKey: key() },
    "board.saveCorrection": { workspaceId: ids.pawelLumen, content: "Changed", idempotencyKey: key() },
    "board.reconcile": { shareId, resolutions: [], expected: {}, idempotencyKey: key() },
  };
};
