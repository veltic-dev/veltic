import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TaskStatus } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import type { AttentionItem } from "../../shell/attention.ts";
import { useMembersDialog } from "./members.tsx";
import { useNewTaskDialog } from "./new-task.tsx";
import { useShareChangesDialog } from "./share.tsx";
import { useOpenTask } from "./task-dialog.tsx";

/* Board entry points other areas call. A task also opens by URL:
   /projects/$projectId?task=<taskId>. */

/* New task in a project, optionally straight into a column. */
export function useNewTask() {
  const open = useNewTaskDialog();
  return (projectId: string, status: TaskStatus = "todo") => open(projectId, status);
}

/* A task's dialog, wherever you are: review-first when a snapshot waits. */
export { useOpenTask };

/* The review of one shared snapshot: opens its task, which leads with the snapshot. */
export function useOpenReview() {
  const queryClient = useQueryClient();
  const openTask = useOpenTask();
  return async (sharedChangeId: string) => {
    const review = await queryClient.ensureQueryData(trpc.board.getReview.queryOptions({ shareId: sharedChangeId }));
    return openTask(review.taskId);
  };
}

/* Project members and invitations. */
export function useProjectMembers() {
  const queryClient = useQueryClient();
  const open = useMembersDialog();
  return (projectId: string) => {
    const project = queryClient.getQueryData(trpc.projects.list.queryKey({}))?.find((p) => p.id === projectId);
    open(projectId, project?.name ?? "Project");
  };
}

/* Share selected changes from one of your workspaces as an immutable review snapshot
   (the workspace's share-changes action). */
export function useShareChanges() {
  return useShareChangesDialog();
}

/* Snapshots other members shared that wait for your review, as attention items for the
   launcher's Needs you and the project top bar ("Review waiting"). Each links to its task,
   which opens review-first; `search` carries the task id. */
export type ReviewAttentionItem = AttentionItem & { kind: "review"; search: { task: string } };
export function useReviewAttention(projectId?: string): ReviewAttentionItem[] {
  const waiting = useQuery(trpc.board.reviewsWaiting.queryOptions(projectId ? { projectId } : {}));
  return (waiting.data ?? []).map((r) => ({
    kind: "review",
    title: `Review ${r.taskKey} · ${r.taskTitle}`,
    detail: `${r.files} ${r.files === 1 ? "file" : "files"} from ${r.authorName}`,
    projectId: r.projectId,
    to: "/projects/$projectId",
    params: { projectId: r.projectId },
    search: { task: r.taskId },
    action: "Review",
  }));
}

export { ProjectInvitations } from "./members.tsx";
export { ReviewFeedbackNotice, useApplyFeedback } from "./feedback.tsx";
export { useReconcile } from "./reconcile.tsx";
export { MembersButton } from "./project-header.tsx";
