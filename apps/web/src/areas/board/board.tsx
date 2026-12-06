import { ImportProgress } from "../launcher/import-progress.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import type { Task, TaskStatus } from "@veltic/shared";
import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { idempotencyKey, isCode, trpc, trpcClient } from "../../lib/api.ts";
import { columns } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { PageLoading } from "../../lib/ui.tsx";
import { usePeople, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { useNewTaskDialog } from "./new-task.tsx";
import { MembersButton, ProjectHeader } from "./project-header.tsx";
import { useProductImpacts, useProductSuggestions } from "../product/data.ts";
import { SuggestedLane, useSuggestedLane } from "../product/lane.tsx";
import { useOpenSuggestion } from "../product/suggestion.tsx";
import type { BoardSearch } from "./routes.tsx";
import { useRepos } from "./shared.tsx";
import { TaskCard } from "./task-card.tsx";
import { useOpenTask } from "./task-dialog.tsx";

/* The shared board (mockups-mvp/app.js renderBoard): filter and search kept in the URL,
   cards that drag between columns (or move from the task dialog's Status), and Undo. A
   move shows at once, is confirmed by the server against the card's revision, and glides
   to its new column. */
const columnName = (status: TaskStatus) => columns.find((c) => c.id === status)?.name ?? status;
const reducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.classList.contains("st-reduce-motion");

export function Board() {
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const search = useSearch({ strict: false }) as BoardSearch;
  const navigate = useNavigate();
  const project = useProject(projectId);
  const { me, person } = usePeople();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const openTask = useOpenTask();
  const newTask = useNewTaskDialog();
  const tasksKey = trpc.board.listTasks.queryKey({ projectId });
  const tasks = useQuery(trpc.board.listTasks.queryOptions({ projectId }));
  const shared = useQuery(trpc.board.listSharedChanges.queryOptions({ projectId }));
  const agents = useQuery(trpc.board.myTaskAgents.queryOptions({ projectId }));
  const repos = useRepos(projectId);
  const suggestions = useProductSuggestions(projectId);
  const impacts = useProductImpacts(projectId);
  const pendingSuggestions = (suggestions.data ?? []).filter((s) => s.status === "new").sort((a,b) => a.severity.localeCompare(b.severity) || b.createdAt.localeCompare(a.createdAt));
  const lane = useSuggestedLane(projectId, pendingSuggestions);
  const openSuggestion = useOpenSuggestion(projectId);
  const openedSuggestion = useRef<string | null>(null);
  const [query, setQuery] = useState(search.q ?? "");
  const [dragging, setDragging] = useState<string | null>(null);
  const [mobileLane, setMobileLane] = useState("suggested");
  const boardRef = useRef<HTMLElement>(null);
  const showLane = (id: TaskStatus | "suggested") => {
    setMobileLane(id);
    const board = boardRef.current;
    const column = board?.querySelector(id === "suggested" ? "#suggested-lane" : `[data-status="${id}"]`);
    if (!board || !column) return;
    board.scrollTo({
      left: board.scrollLeft + column.getBoundingClientRect().left - board.getBoundingClientRect().left,
    });
  };
  const [over, setOver] = useState<TaskStatus | null>(null);
  const entering = useFirstLoad(tasks.isSuccess);
  const filter = search.filter === "mine" ? "mine" : "all";

  const setSearch = (patch: Partial<BoardSearch>) =>
    void navigate({ to: ".", search: (prev: BoardSearch) => ({ ...prev, ...patch }), replace: true });

  const move = useMutation({
    mutationFn: (v: { task: Task; to: TaskStatus; undo?: boolean }) =>
      trpcClient.board.moveTask.mutate({
        taskId: v.task.id,
        to: v.to,
        expectedRevision: v.task.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onMutate: async ({ task, to }) => {
      await queryClient.cancelQueries({ queryKey: tasksKey });
      const previous = queryClient.getQueryData<Task[]>(tasksKey);
      queryClient.setQueryData<Task[]>(tasksKey, (all) =>
        all?.map((t) => (t.id === task.id ? { ...t, status: to } : t)),
      );
      return { previous };
    },
    onError: (error, _v, context) => {
      if (context?.previous) queryClient.setQueryData(tasksKey, context.previous);
      notify(
        isCode(error, "PRECONDITION_FAILED")
          ? "Someone moved that task first. The board now shows the latest."
          : "The task didn’t move. Try again.",
        { tone: "warn" },
      );
    },
    onSuccess: (moved, { task, undo }) => {
      queryClient.setQueryData<Task[]>(tasksKey, (all) => all?.map((t) => (t.id === moved.id ? moved : t)));
      if (undo) return notify(`${moved.key} returned to ${columnName(moved.status)}.`);
      notify(`${moved.key} moved to ${columnName(moved.status)}.`, {
        undo: () => move.mutate({ task: moved, to: task.status, undo: true }),
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() }),
  });

  /* ?task=<id> opens that task once; closing it clears the parameter. */
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (opened.current !== (search.task ?? null) && !search.task) opened.current = null;
    if (!search.task || !tasks.isSuccess || opened.current === search.task) return;
    const taskId = search.task;
    opened.current = taskId;
    const clear = () => new URLSearchParams(location.search).get("task") === taskId && setSearch({ task: undefined });
    void openTask(taskId, { onClose: clear });
  });

  useEffect(() => {
    if (!search.suggestion) { openedSuggestion.current = null; return; }
    if (!suggestions.isSuccess || openedSuggestion.current === search.suggestion) return;
    const suggestionId = search.suggestion;
    openedSuggestion.current = suggestionId;
    const clear = () => new URLSearchParams(location.search).get("suggestion") === suggestionId && setSearch({ suggestion: undefined });
    void openSuggestion(suggestionId, { onClose: clear });
  });

  /* "/" focuses search when nothing else has the keyboard. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || document.querySelector("dialog[open]")) return;
      if ((e.target as Element).closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      document.getElementById("board-search")?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const visible = (tasks.data ?? []).filter(
    (t) =>
      (filter !== "mine" || t.assigneeUserId === me?.userId) &&
      `${t.title} ${t.key} ${t.repos.join(" ")}`.toLowerCase().includes(query.toLowerCase()),
  );
  useFlip(visible.map((t) => `${t.id}:${t.status}`).join());

  if (tasks.isError && isCode(tasks.error, "NOT_FOUND"))
    return (
      <section className="empty">
        <Icon name="lock" size={25} />
        <h1>Project unavailable</h1>
        <p>Choose a project you belong to.</p>
        <Link className="button" to="/">
          Open projects
        </Link>
      </section>
    );
  if (!project) return <PageLoading label="Loading the board…" />;

  const reviewsOf = (taskId: string) => (shared.data ?? []).filter((s) => s.taskId === taskId && s.status === "review");
  const onDrop = (e: DragEvent, status: TaskStatus) => {
    e.preventDefault();
    setOver(null);
    const task = tasks.data?.find((t) => t.id === dragging);
    setDragging(null);
    if (task && task.status !== status) move.mutate({ task, to: status });
  };

  return (
    <>
      <ProjectHeader
        project={project}
        page="board"
        settings
        actions={
          <>
            <MembersButton project={project} />
            <button className="button primary" disabled={Boolean(project.import && project.import.status !== "succeeded")} onClick={() => newTask(project.id)}>
              <Icon name="plus" size={14} />
              New task
            </button>
          </>
        }
      />
      <div className="project-body">
        {project.import && <ImportProgress project={project} />}
        {(!project.import || project.import.status === "succeeded") && <>
        {repos.isSuccess && !repos.data.length && (
          <div className="page-hint">
            <Icon name="git" size={14} />
            <span>This project has no repositories yet. Add one so tasks and agents have code to work on.</span>
            <Link className="button small" to="/projects/$projectId/repositories" params={{ projectId }}>
              Repositories
            </Link>
          </div>
        )}
        {tasks.isError && (
          <div className="page-hint" role="alert">
            <Icon name="alert" size={14} />
            <span>The board couldn’t load. Your tasks are safe; try again in a moment.</span>
            <button className="button small" onClick={() => void tasks.refetch()}>
              Try again
            </button>
          </div>
        )}
        <div className="board-toolbar">
          <div className="filter-bar">
            <button
              className="filter-chip"
              aria-pressed={filter === "all"}
              onClick={() => setSearch({ filter: undefined })}
            >
              All tasks
            </button>
            <button
              className="filter-chip"
              aria-pressed={filter === "mine"}
              onClick={() => setSearch({ filter: "mine" })}
            >
              Assigned to me
            </button>
            <span className="meta filter-count">
              {visible.length} {visible.length === 1 ? "task" : "tasks"}
            </span>
          </div>
          <label className="search">
            <Icon name="search" size={14} />
            <input
              type="search"
              id="board-search"
              placeholder="Find a task…"
              aria-label="Find a task"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearch({ q: e.target.value.trim() || undefined });
              }}
            />
            <kbd aria-hidden="true">/</kbd>
          </label>
        </div>
        {suggestions.isPending && <p className="meta" role="status">Loading suggestions…</p>}
        {suggestions.isError && <div className="page-hint" role="alert"><Icon name="alert" size={14} /><span>Suggestions could not load.</span><button className="button small" onClick={() => void suggestions.refetch()}>Try again</button></div>}
        {pendingSuggestions.length > 0 && <nav className="product-board-tabs" aria-label="Board lanes">
          <button className="filter-chip" aria-pressed={mobileLane === "suggested"} onClick={() => { lane.toggle(true); showLane("suggested"); }}>Suggested {pendingSuggestions.length}</button>
          {columns.map((col) => <button key={col.id} className="filter-chip" aria-pressed={mobileLane === col.id} onClick={() => showLane(col.id)}>{col.name}</button>)}
        </nav>}
        <section ref={boardRef} className={`kanban${pendingSuggestions.length ? ` product-board${lane.expanded ? " suggested-expanded" : ""}` : ""}`} aria-label="Project Kanban board" tabIndex={0} aria-busy={tasks.isPending} onScroll={(event) => {
          const board = event.currentTarget;
          const left = board.getBoundingClientRect().left;
          const nearest = [...board.children].reduce<Element | null>((best, column) => !best || Math.abs(column.getBoundingClientRect().left - left) < Math.abs(best.getBoundingClientRect().left - left) ? column : best, null) as HTMLElement | null;
          if (nearest) setMobileLane(nearest.id === "suggested-lane" ? "suggested" : nearest.dataset.status ?? "todo");
        }} onKeyDown={(e) => {
          if (e.key.toLowerCase() !== "s" || e.metaKey || e.ctrlKey || e.altKey || !pendingSuggestions.length || (e.target as Element).closest("input, textarea, select, [contenteditable]")) return;
          e.preventDefault(); lane.toggle();
        }}>
          {pendingSuggestions.length > 0 && <SuggestedLane key={projectId} projectId={projectId} count={pendingSuggestions.length} suggestions={pendingSuggestions.filter((s) => !query || `${s.title} ${s.problem}`.toLowerCase().includes(query.toLowerCase()))} expanded={lane.expanded} hasNew={lane.hasNew} onToggle={() => lane.toggle()} />}
          {columns.map((col) => {
            const inColumn = visible.filter((t) => t.status === col.id);
            return (
              <section
                key={col.id}
                className={`kanban-column${over === col.id ? " drag-over" : ""}`}
                data-status={col.id}
                aria-label={col.name}
                onDragOver={(e) => {
                  if (!dragging) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setOver(col.id);
                }}
                onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                onDrop={(e) => onDrop(e, col.id)}
              >
                <div className="column-head">
                  <span className="dot" />
                  {col.name}
                  <span className="column-count">{inColumn.length}</span>
                </div>
                {inColumn.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    impact={impacts.data?.find((i) => i.taskId === task.id && i.verdict)}
                    projectSlug={project.slug}
                    reviews={reviewsOf(task.id)}
                    merged={(shared.data ?? []).some((s) => s.taskId === task.id && s.status === "merged")}
                    own={agents.data?.find((a) => a.taskId === task.id)}
                    assignee={person(task.assigneeUserId)}
                    viewer={me?.userId}
                    authorName={(id) => person(id)?.name ?? "A teammate"}
                    dragging={dragging === task.id}
                    entering={entering}
                    index={visible.indexOf(task)}
                    onOpen={() => void openTask(task.id)}
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", task.id);
                      requestAnimationFrame(() => setDragging(task.id));
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                  />
                ))}
                {tasks.isSuccess && !inColumn.length && (
                  <div className="board-empty">
                    {query || filter !== "all" ? "No matching tasks" : "Nothing here yet"}
                  </div>
                )}
                <button
                  className="add-task"
                  aria-label={`Add task to ${col.name}`}
                  onClick={() => newTask(project.id, col.id)}
                >
                  <Icon name="plus" size={13} />
                  Add task
                </button>
              </section>
            );
          })}
        </section>
        <p className="board-footer">
          <Icon name="users" size={13} />
          Tasks and repositories are shared with project members. Agent workspaces stay private to their developer.
        </p>
        </>}
      </div>
    </>
  );
}

/* FLIP: after every render, remember where each card sits inside the board (so page and
   board scrolling don't count as movement). When the cards' columns or order change, each
   glides from its previous place. */
function useFlip(signature: string) {
  const last = useRef<{ signature: string; boxes: Map<string, { x: number; y: number }> } | null>(null);
  useLayoutEffect(() => {
    const board = document.querySelector<HTMLElement>(".kanban");
    if (!board) return;
    const origin = board.getBoundingClientRect();
    const boxes = new Map<string, { x: number; y: number }>();
    const cards = [...board.querySelectorAll<HTMLElement>("[data-flip]")];
    for (const el of cards) {
      const r = el.getBoundingClientRect();
      boxes.set(el.dataset.flip ?? "", {
        x: r.left - origin.left + board.scrollLeft,
        y: r.top - origin.top + board.scrollTop,
      });
    }
    const previous = last.current;
    last.current = { signature, boxes };
    if (!previous || previous.signature === signature || reducedMotion()) return;
    for (const el of cards) {
      const from = previous.boxes.get(el.dataset.flip ?? "");
      const to = boxes.get(el.dataset.flip ?? "");
      if (!from || !to) continue;
      const dx = from.x - to.x;
      const dy = from.y - to.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      el.style.zIndex = "5";
      const animation = el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], {
        duration: 260,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      });
      animation.onfinish = animation.oncancel = () => (el.style.zIndex = "");
    }
  });
}

/* Cards settle in once, on the first load only; later renders never replay it. */
function useFirstLoad(loaded: boolean) {
  const [first, setFirst] = useState(true);
  useEffect(() => {
    if (!loaded || !first) return;
    const timer = setTimeout(() => setFirst(false), 900);
    return () => clearTimeout(timer);
  }, [loaded, first]);
  return loaded && first;
}
