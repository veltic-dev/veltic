import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_TYPES,
  taskChanges,
  type Task,
  type TaskComment,
  type TaskStatus,
} from "@veltic/shared";
import { Fragment, useRef, useState, type FormEvent } from "react";
import { idempotencyKey, isCode, trpc, trpcClient } from "../../lib/api.ts";
import { columns } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePeople, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { useStartAgent } from "../agents/open.tsx";
import { TaskSuggestion } from "../product/task.tsx";
/* integrations area */
import { useTeammateHandoffs } from "../teams/data.ts";
import { ReviewSection } from "./review.tsx";
import { TaskRubric } from "./rubric.tsx";
import { errorText, RepoOptions, timeLabel, useBoardDialog, useRefresh, useRepos } from "./shared.tsx";

/* The task dialog (mockups-mvp/reviews.js rvTaskDialog). When a snapshot waits for review
   it leads: checks, files and merge first, then Task details without stealing focus. The
   viewer's own linked agents appear only to them. */
export function taskDetailOptions(taskId: string) {
  return {
    ...trpc.board.getTask.queryOptions({ taskId }),
  };
}

export function useOpenTask() {
  const dialog = useBoardDialog();
  const queryClient = useQueryClient();
  return async (taskId: string, options: { onClose?: () => void } = {}) => {
    try {
      const detail = await queryClient.ensureQueryData(taskDetailOptions(taskId));
      dialog.open({
        title: detail.task.key,
        body: <TaskDialogBody taskId={taskId} />,
        footer: <TaskDialogFooter taskId={taskId} />,
        ...(options.onClose ? { onClose: options.onClose } : {}),
      });
      return true;
    } catch {
      options.onClose?.();
      return false;
    }
  };
}

function useOwnAgents(task: Task | undefined) {
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  return (mine.data ?? []).filter((a) => task && a.taskId === task.id && a.projectId === task.projectId);
}

function TaskDialogBody({ taskId }: { taskId: string }) {
  const detail = useQuery(taskDetailOptions(taskId));
  const agents = useOwnAgents(detail.data?.task);
  const openTask = useOpenTask();
  const tasks = useQuery({
    ...trpc.board.listTasks.queryOptions({ projectId: detail.data?.task.projectId ?? "" }),
    enabled: Boolean(detail.data),
  });
  if (!detail.data)
    return <p className="meta">{detail.isError ? "This task is no longer available to you." : "Loading the task…"}</p>;
  const { task, comments, reviews } = detail.data;
  const reviewFirst = reviews.some((r) => r.status === "review");
  const sections = reviews.map((r) => <ReviewSection key={r.id} review={r} assigneeUserId={task.assigneeUserId} />);
  const blockers = (tasks.data ?? []).filter((t) => task.blockedBy.includes(t.id));
  const extras = task.extras as { decision?: boolean; externalId?: string; externalSource?: string };
  return (
    <>
      {reviewFirst && (
        <>
          {sections}
          <h3 className="rv-task-heading">Task details</h3>
        </>
      )}
      <TaskSuggestion projectId={task.projectId} taskId={task.id} />
      <TaskForm key={task.id} task={task} autofocus={!reviewFirst} />
      {extras.decision && (
        <div className="notice sg-decision">
          <Icon name="flag" size={13} />
          <span>
            A Decision task from DECISIONS.md. Record the answer there through a reviewed change, then mark this done.
          </span>
        </div>
      )}
      {blockers.map((t) => (
        <div key={t.id} className={`notice ${t.status === "done" ? "" : "warn"}`}>
          <span>
            {t.status === "done" ? "Dependency completed" : "Blocked by"}:{" "}
            <button className="rv-text-button" onClick={() => void openTask(t.id)}>
              {t.key} · {t.title}
            </button>
          </span>
        </div>
      ))}
      {extras.externalId && (
        <p className="meta">
          {extras.externalSource || "Issue tracker"} · {extras.externalId}
        </p>
      )}
      {agents.length > 0 && (
        <div className="notice">
          <Icon name="lock" size={13} />
          <span>
            Your private workspace{agents.length > 1 ? "s" : ""}:{" "}
            {agents.map((a, i) => (
              <Fragment key={a.id}>
                {i > 0 && ", "}
                <Link to="/agents/$agentId" params={{ agentId: a.id }}>
                  {a.name}
                </Link>
              </Fragment>
            ))}
          </span>
        </div>
      )}
      <TaskDiscussion task={task} comments={comments} />
      {!reviewFirst && sections}
      <p className="meta">
        Project members share this task and published snapshots. Private workspaces remain owner-only.
      </p>
    </>
  );
}

function TaskDialogFooter({ taskId }: { taskId: string }) {
  const detail = useQuery(taskDetailOptions(taskId));
  const agents = useOwnAgents(detail.data?.task);
  const startAgent = useStartAgent();
  const dialog = useBoardDialog();
  const task = detail.data?.task;
  const reviewFirst = detail.data?.reviews.some((r) => r.status === "review");
  const { me, person } = usePeople();
  const project = useProject(task?.projectId);
  const handoffs = useTeammateHandoffs(task?.projectId);
  const handoff = handoffs.data?.find(
    (item) =>
      item.recipientUserId === me?.userId &&
      item.status === "pending" &&
      detail.data?.reviews.some((review) => review.id === item.shareId),
  );
  const writable = me?.role !== "viewer" && (project?.currentRole === "admin" || project?.currentRole === "member");
  if (!task) return null;
  return (
    <>
      {agents[0] ? (
        <Link className="button ghost" to="/agents/$agentId" params={{ agentId: agents[0].id }} onClick={dialog.close}>
          <Icon name="terminal" size={13} />
          Open your workspace
        </Link>
      ) : writable ? (
        <button className="button ghost" onClick={() => startAgent({ projectId: task.projectId, taskId: task.id })}>
          Start my agent
        </button>
      ) : null}
      {handoff && writable && (
        <button
          className="button ghost"
          onClick={() =>
            startAgent({
              projectId: task.projectId,
              taskId: task.id,
              name: task.title,
              prompt: "Continue from these published files and the approved summary.",
              handoff,
            })
          }
        >
          Start from {person(handoff.senderUserId)?.name ?? "a teammate"}'s handoff
        </button>
      )}
      {writable && (
        <button className={`button ${reviewFirst ? "" : "primary"}`} type="submit" form="task-form">
          Save task
        </button>
      )}
    </>
  );
}

interface Draft {
  title: string;
  description: string;
  rubric: string[];
  status: TaskStatus;
  assigneeUserId: string;
  priority: "normal" | "high";
  repos: string[];
  blockedBy: string;
  revision: number;
}
const draftOf = (task: Task): Draft => ({
  title: task.title,
  description: task.description,
  rubric: task.rubric ?? [],
  status: task.status,
  assigneeUserId: task.assigneeUserId ?? "",
  priority: task.priority === "high" ? "high" : "normal",
  repos: task.repos,
  blockedBy: task.blockedBy[0] ?? "",
  revision: task.revision,
});

/* Edits keep a draft against the revision they started from; saving a stale draft is
   refused and the latest task is shown instead. */
function TaskForm({ task, autofocus }: { task: Task; autofocus: boolean }) {
  const project = useProject(task.projectId);
  const { me, person } = usePeople();
  const repos = useRepos(task.projectId);
  const tasks = useQuery(trpc.board.listTasks.queryOptions({ projectId: task.projectId }));
  const notify = useNotify();
  const refresh = useRefresh();
  const dialog = useBoardDialog();
  const [draft, setDraft] = useState<Draft | null>(null);
  const values = draft ?? draftOf(task);
  const writable = me?.role !== "viewer" && (project?.currentRole === "admin" || project?.currentRole === "member");
  const set = (patch: Partial<Draft>) => setDraft({ ...values, ...patch });
  const members = [...new Set([...(project?.memberIds ?? []), ...(task.assigneeUserId ? [task.assigneeUserId] : [])])];

  const save = useMutation({
    mutationFn: (changes: ReturnType<typeof taskChanges.parse>) =>
      trpcClient.board.updateTask.mutate({
        ...changes,
        taskId: task.id,
        expectedRevision: values.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: () => {
      setDraft(null);
      refresh();
      dialog.close();
      notify("Shared task updated.");
    },
    onError: (error) => {
      if (isCode(error, "PRECONDITION_FAILED")) {
        setDraft(null);
        refresh();
        return notify("Someone changed this task first. The latest version is shown.", { tone: "warn" });
      }
      notify(errorText(error, "The task wasn’t saved. Try again."), { tone: "warn" });
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!writable) return;
    const parsed = taskChanges.safeParse({
      ...values,
      rubric: values.rubric.length ? values.rubric : null,
      blockedBy: values.blockedBy || null,
    });
    if (!parsed.success) return notify(parsed.error.issues[0]?.message ?? "Check the task details.", { tone: "warn" });
    save.mutate(parsed.data);
  };

  return (
    <form id="task-form" onSubmit={submit}>
      <Field label="Task">
        <input
          name="title"
          readOnly={!writable}
          value={values.title}
          required
          maxLength={100}
          data-autofocus={autofocus ? "" : undefined}
          onChange={(e) => set({ title: e.target.value })}
        />
      </Field>
      <Field label="Description">
        <textarea
          name="description"
          readOnly={!writable}
          value={values.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </Field>
      <TaskRubric
        key={values.revision}
        criteria={values.rubric}
        onChange={(rubric) => set({ rubric })}
        writable={writable}
      />
      <div className="field-pair">
        <Field label="Status">
          <select
            name="status"
            disabled={!writable}
            value={values.status}
            onChange={(e) => set({ status: e.target.value as TaskStatus })}
          >
            {columns.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Assigned to">
          <select
            name="assignee"
            disabled={!writable}
            value={values.assigneeUserId}
            onChange={(e) => set({ assigneeUserId: e.target.value })}
          >
            {members.map((m) => (
              <option key={m} value={m}>
                {person(m)?.name ?? m}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <details className="rv-disclosure">
        <summary>
          Scope and priority · {task.repos.length} {task.repos.length === 1 ? "repository" : "repositories"}
          {task.priority === "high" ? " · High" : ""}
        </summary>
        <Field label="Priority">
          <select
            name="priority"
            value={values.priority}
            onChange={(e) => set({ priority: e.target.value === "high" ? "high" : "normal" })}
          >
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </Field>
        <div className="field">
          <span>Repositories</span>
          <RepoOptions repos={repos.data} selected={values.repos} onChange={(next) => set({ repos: next })} />
        </div>
        <Field label="Blocked by">
          <select name="blockedBy" value={values.blockedBy} onChange={(e) => set({ blockedBy: e.target.value })}>
            <option value="">No dependency</option>
            {(tasks.data ?? [])
              .filter((t) => t.id !== task.id)
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.key} · {t.title}
                </option>
              ))}
          </select>
        </Field>
      </details>
    </form>
  );
}

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/* Task discussion, shared with project members. Attachments are small files stored with
   the comment. */
function TaskDiscussion({ task, comments }: { task: Task; comments: TaskComment[] }) {
  const { person } = usePeople();
  const notify = useNotify();
  const refresh = useRefresh();
  const [text, setText] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const post = useMutation({
    mutationFn: (attachment?: { name: string; type: (typeof ATTACHMENT_TYPES)[number]; data: string }) =>
      trpcClient.board.commentOnTask.mutate({
        taskId: task.id,
        text: text.trim(),
        ...(attachment ? { attachment } : {}),
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: () => {
      setText("");
      if (file.current) file.current.value = "";
      refresh();
      notify("Comment shared with project members.");
    },
    onError: (error) => notify(errorText(error, "The comment wasn’t posted. Try again."), { tone: "warn" }),
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const chosen = file.current?.files?.[0];
    if (!text.trim() && !chosen) return;
    if (!chosen) return post.mutate(undefined);
    const type = ATTACHMENT_TYPES.find((t) => t === chosen.type);
    if (!type || chosen.size > ATTACHMENT_MAX_BYTES)
      return notify("Choose a PNG, JPEG, WebP, text or PDF file up to 500 KB.", { tone: "warn" });
    try {
      post.mutate({ name: chosen.name, type, data: await readFile(chosen) });
    } catch {
      notify("Attachment could not be read. Please try again.", { tone: "warn" });
    }
  };
  return (
    <details className="rv-disclosure" open={comments.length > 0}>
      <summary>Task discussion{comments.length ? ` (${comments.length})` : ""}</summary>
      {comments.map((c) => (
        <div key={c.id} className="rv-comment">
          <p className="meta">
            {person(c.authorUserId)?.name ?? "A teammate"} · {timeLabel(c.createdAt)}
          </p>
          {c.text && <p>{c.text}</p>}
          {c.attachment && (
            <a className="rv-attachment" href={c.attachment.data} download={c.attachment.name}>
              <Icon name="file" size={13} />
              {c.attachment.name}
            </a>
          )}
        </div>
      ))}
      <form id="rv-task-comment" onSubmit={(e) => void submit(e)}>
        <Field label="Task comment">
          <textarea
            name="comment"
            maxLength={2000}
            placeholder="Add context or ask a teammate"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <Field label="Attachment (optional)">
          <input ref={file} type="file" name="attachment" accept={ATTACHMENT_TYPES.join(",")} />
        </Field>
        <p className="meta">Shared with project members. Up to 500 KB per attachment.</p>
        <button className="button small" type="submit" disabled={post.isPending}>
          Post comment
        </button>
      </form>
    </details>
  );
}
