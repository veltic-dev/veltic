import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { Task, TaskStatus } from "@veltic/shared";
import { useRef, useState } from "react";
import { idempotencyKey, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { columns, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePeople, useProject, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { decisionError, TASK_CHANGED } from "./data.ts";
import { usePhoneSearch } from "./shell.tsx";
import { haptic, LoadError, Sheet, Skeleton, Title, moveTab } from "./ui.tsx";

export function Projects() {
  const projects = useProjects();
  const overview = useQuery({ ...trpc.projects.overview.queryOptions({}), refetchInterval: false });
  return (
    <>
      <Title title="Projects" />
      {projects.isPending ? (
        <Skeleton />
      ) : projects.error ? (
        <LoadError retry={() => void projects.refetch()} />
      ) : (
        <div className="cp-group">
          {projects.data?.map((project) => {
            const summary = overview.data?.find((item) => item.projectId === project.id);
            return (
              <Link
                className="cp-list-row"
                key={project.id}
                to="/m/projects/$projectId"
                params={{ projectId: project.id }}
              >
                <Glyph project={project} />
                <div className="cp-list-copy">
                  <strong>{project.name}</strong>
                  <small>
                    {summary
                      ? `${plural(summary.openTasks, "open task")} · ${plural(summary.repositories, "repository", "repositories")}`
                      : project.description}
                  </small>
                </div>
                <Icon name="chevronR" size={17} />
              </Link>
            );
          })}
          {!projects.data?.length && <p className="cp-empty">Create a project on a computer to get started.</p>}
        </div>
      )}
    </>
  );
}
export function ProjectBoard() {
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const project = useProject(projectId);
  const tasks = useQuery({ ...trpc.board.listTasks.queryOptions({ projectId }), refetchInterval: false });
  const { search, update } = usePhoneSearch();
  const { person } = usePeople();
  const [column, setColumn] = useState<TaskStatus>("todo");
  const selected = tasks.data?.filter((task) => task.status === column) ?? [];
  return (
    <>
      <Title title={project?.name ?? "Board"} navigationOnly />
      <div className="cp-chips" role="tablist" aria-label="Board columns" onKeyDown={moveTab}>
        {columns.map(({ id, name }) => (
          <button
            key={id}
            role="tab"
            tabIndex={column === id ? 0 : -1}
            aria-controls="cp-board-panel"
            aria-selected={column === id}
            onClick={() => setColumn(id)}
          >
            {name}
            <span>{tasks.data?.filter((task) => task.status === id).length ?? 0}</span>
          </button>
        ))}
      </div>
      {tasks.isPending ? (
        <Skeleton />
      ) : tasks.error ? (
        <LoadError retry={() => void tasks.refetch()} />
      ) : (
        <section
          id="cp-board-panel"
          className="cp-task-list"
          aria-label={`${columns.find((item) => item.id === column)?.name} tasks`}
        >
          {selected.map((task) => (
            <button className="cp-task-card" key={task.id} onClick={() => update({ task: task.id })}>
              <span className="cp-task-line">
                <small>{task.key}</small>
                <strong>{task.title}</strong>
                <Icon name="chevronR" size={14} />
              </span>
              <span>
                {columns.find((item) => item.id === task.status)?.name} ·{" "}
                {person(task.assigneeUserId)?.name ?? "Unassigned"}
              </span>
            </button>
          ))}
          {!selected.length && <p className="cp-empty">No tasks in this column.</p>}
        </section>
      )}
      {search.task && !search.start && (
        <TaskSheet
          key={search.task}
          taskId={search.task}
          projectId={projectId}
          close={() => update({ task: undefined }, true)}
        />
      )}
    </>
  );
}
function TaskSheet({ taskId, projectId, close }: { taskId: string; projectId: string; close: () => void }) {
  const detail = useQuery({ ...trpc.board.getTask.queryOptions({ taskId }), refetchInterval: false });
  const task = detail.data?.task;
  const { person } = usePeople();
  const project = useProject(projectId);
  const { update } = usePhoneSearch();
  const notify = useNotify();
  const tasksKey = trpc.board.listTasks.queryKey({ projectId });
  const detailKey = trpc.board.getTask.queryKey({ taskId });
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<{ task: Task; to: TaskStatus } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const patch = (value: Task) => {
    queryClient.setQueryData(tasksKey, (before) => before?.map((item) => (item.id === value.id ? value : item)));
    queryClient.setQueryData(detailKey, (before) => (before ? { ...before, task: value } : before));
  };
  const move = useMutation({
    mutationFn: (input: { task: Task; to: TaskStatus; undo?: boolean }) =>
      trpcClient.board.moveTask.mutate({
        taskId,
        to: input.to,
        expectedRevision: input.task.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onMutate: async (input) => {
      setError("");
      await Promise.all([
        queryClient.cancelQueries({ queryKey: tasksKey }),
        queryClient.cancelQueries({ queryKey: detailKey }),
      ]);
      patch({ ...input.task, status: input.to });
      return { before: input.task };
    },
    onSuccess: (result, input) => {
      patch(result);
      haptic();
      clearTimeout(undoTimer.current);
      if (input.undo) {
        setUndo(null);
        notify("Move undone.");
        return;
      }
      setUndo({ task: result, to: input.task.status });
      let active = true;
      undoTimer.current = setTimeout(() => {
        active = false;
        setUndo(null);
      }, 5000);
      notify(`Moved to ${columns.find((column) => column.id === result.status)?.name}.`, {
        duration: 5000,
        undo: () => {
          if (active) move.mutate({ task: result, to: input.task.status, undo: true });
        },
      });
    },
    onError: (cause, _input, context) => {
      if (context) patch(context.before);
      setError(decisionError(cause, TASK_CHANGED));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: tasksKey });
      void queryClient.invalidateQueries({ queryKey: detailKey });
    },
  });
  const readOnly = !project || ["viewer", "guest"].includes(project.currentRole ?? "viewer");
  return (
    <Sheet title={task?.key ?? "Task"} close={close}>
      {detail.isPending ? (
        <Skeleton />
      ) : !task ? (
        <LoadError retry={() => void detail.refetch()}>This task is no longer available.</LoadError>
      ) : (
        <>
          <h3 className="cp-task-title">{task.title}</h3>
          <p className="cp-task-description">{task.description || "No description yet."}</p>
          <dl className="cp-facts">
            <div>
              <dt>Status</dt>
              <dd>{columns.find((column) => column.id === task.status)?.name}</dd>
            </div>
            <div>
              <dt>Assignee</dt>
              <dd>{person(task.assigneeUserId)?.name ?? "Unassigned"}</dd>
            </div>
          </dl>
          {error && (
            <p role="alert" className="form-error">
              {error}
            </p>
          )}
          {undo && (
            <div className="cp-undo" role="status">
              Task moved.{" "}
              <button className="button" disabled={move.isPending} onClick={() => move.mutate({ ...undo, undo: true })}>
                Undo
              </button>
            </div>
          )}
          <label className="field">
            <span>Move to…</span>
            <select
              aria-label="Move to"
              value={task.status}
              disabled={readOnly || move.isPending}
              onChange={(event) => move.mutate({ task, to: event.target.value as TaskStatus })}
            >
              {columns.map((column) => (
                <option value={column.id} key={column.id}>
                  {column.name}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button primary cp-wide"
            disabled={readOnly || move.isPending}
            onClick={() => update({ start: 1, project: projectId, task: taskId }, true)}
          >
            Start my agent on this
            <Icon name="arrowR" size={15} />
          </button>
          {readOnly && (
            <p className="cp-help">
              Your project role lets you read this board. A project member can move tasks and start agents.
            </p>
          )}
        </>
      )}
    </Sheet>
  );
}
