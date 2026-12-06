import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  firstRun,
  liveFirstRun,
  NP_PRESETS,
  NP_STEPS,
  proposedTasks,
  taskProposal,
  type FirstRun,
  type LiveFirstRun,
  type Project,
  type TaskProposal,
  type Workspace,
} from "@veltic/shared";
import { useEffect, useState, type ReactNode } from "react";
import { useProjectMembers } from "../board/open.tsx";
import { useGithubSync } from "../repos/open.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { money } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { usageOf } from "./agents.ts";
import { useAddSecret } from "../secrets/open.tsx";
import "./first-run.css";

/* The guided first run (mockups-mvp/entry.js). In mock mode: the setup checklist while the
   simulated steps run on the server (body.setup), then the suggested tasks and next steps.
   In live mode nothing is simulated: the agent suggests tasks with its suggest_tasks tool,
   and Next steps carries a getting-started checklist read from real state. */
export const setupOf = (w: Workspace | undefined): FirstRun | undefined => {
  const parsed = firstRun.safeParse(w?.body.setup);
  return parsed.success ? parsed.data : undefined;
};
/* A live project's first agent: no scripted steps, just the marker for its Next steps card. */
export const liveFirstRunOf = (w: Workspace | undefined): LiveFirstRun | undefined => {
  const parsed = liveFirstRun.safeParse(w?.body.liveFirstRun);
  return parsed.success ? parsed.data : undefined;
};

function stepDetail(s: FirstRun, id: string, status: string) {
  const details: Record<string, string> = {
    repo:
      s.preset === "explore"
        ? `${s.repoName} · mockups/, notes/ and DECISIONS.md`
        : s.preset === "fullstack"
          ? `${s.repoName} · React, Node API and Postgres template`
          : `${s.repoName} · README and AGENTS.md from your brief`,
    import: `github.com/${s.remote} → Veltic-hosted Git`,
    workspace: `Private workspace on ${s.target}`,
    database:
      status === "done"
        ? "Postgres ready · DATABASE_URL stored as a workspace secret"
        : "Creating a private Postgres database",
    brief: `${s.sourceName} is reading your brief and AGENTS.md`,
    detect:
      status === "done"
        ? "Found pnpm dev for the web app and pnpm api for the API"
        : "Looking for package scripts and services",
    secret:
      status === "done"
        ? s.databaseChoice === "later"
          ? "API waits for DATABASE_URL · web app runs"
          : "Managed Postgres created · DATABASE_URL set"
        : status === "attention"
          ? "DATABASE_URL is missing. The API needs Postgres."
          : "Checking configuration",
    mockup: status === "done" ? "mockups/index.html · static preview" : "Drafting mockups/index.html",
    preview:
      status === "done"
        ? s.preset === "repo" && s.databaseChoice === "later"
          ? "Web :3000 responds · API waiting for its database"
          : "Web :3000 and API :4000 respond"
        : "Waiting for the app to respond",
  };
  return details[id] ?? "";
}
const stepStatus = (s: FirstRun, id: string) => {
  const step = s.steps[id];
  if (step?.done) return "done";
  if (!step?.started) return "pending";
  return (id === "secret" && s.blocked === "secret") || (id === "brief" && s.blocked === "ai") ? "attention" : "active";
};
const elapsed = (from: string, to = Date.now()) => {
  const seconds = Math.max(0, Math.floor((to - Date.parse(from)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

function useTimer(from: string, running: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(timer);
  }, [running]);
  return elapsed(from);
}

export function SetupPanel({ workspace, project }: { workspace: Workspace; project: Project }) {
  const s = setupOf(workspace)!;
  const timer = useTimer(s.t0, !s.done);
  const queryClient = useQueryClient();
  const notify = useNotify();
  const openSettings = useOpenSettings();
  const answer = useMutation({
    mutationFn: (choice: "managed" | "later") =>
      trpcClient.projects.answerSetup.mutate({ workspaceId: workspace.id, choice, idempotencyKey: idempotencyKey() }),
    onError: (error) => notify(error.message, { tone: "warn" }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() }),
  });
  return (
    <div className="setup-panel">
      <div className="setup-head">
        <Glyph project={project} size="large" />
        <div>
          <h2>Setting up {project.name}</h2>
          <p>
            {NP_PRESETS[s.preset].name} · {s.target} · {s.sourceName}
          </p>
        </div>
        <span className="setup-timer" aria-label="Elapsed time">
          {timer}
        </span>
      </div>
      <ol className="setup-steps" aria-label="Project setup">
        {NP_STEPS[s.preset].map(([id, label]) => {
          const status = stepStatus(s, id);
          const step = s.steps[id];
          const took =
            step?.done && step.started
              ? `${((Date.parse(step.done) - Date.parse(step.started)) / 1000).toFixed(1)}s`
              : "";
          let fix: ReactNode = null;
          if (status === "attention" && id === "secret")
            fix = (
              <div className="setup-fix">
                <button
                  type="button"
                  className="button small"
                  disabled={answer.isPending}
                  onClick={() => answer.mutate("managed")}
                >
                  <Icon name="database" size={12} />
                  Create a managed Postgres
                </button>
                <button
                  type="button"
                  className="button small ghost"
                  disabled={answer.isPending}
                  onClick={() => answer.mutate("later")}
                >
                  I’ll add it later
                </button>
              </div>
            );
          if (status === "attention" && id === "brief")
            fix = (
              <div className="setup-fix">
                <button
                  type="button"
                  className="button small"
                  onClick={() => openSettings({ scope: "personal", section: "subscriptions" })}
                >
                  <Icon name="key" size={12} />
                  Fix AI access
                </button>
                <span className="meta">{s.sourceName} isn’t connected. Nothing switches to paid AI.</span>
              </div>
            );
          return (
            /* "fresh" pops the tick when a row first turns done; the row is kept, so it plays once. */
            <li key={id} className={status === "done" ? "done fresh" : status} data-setup-step={id}>
              <span className="setup-mark">
                {status === "done" ? (
                  <Icon name="check" size={12} />
                ) : status === "attention" ? (
                  <Icon name="alert" size={12} />
                ) : status === "active" ? (
                  <span className="boot-spinner" aria-hidden="true" />
                ) : null}
              </span>
              <div>
                <strong>{label}</strong>
                <small>{stepDetail(s, id, status)}</small>
                {fix}
              </div>
              <time>{took}</time>
            </li>
          );
        })}
      </ol>
      <div className="setup-skeleton" aria-hidden="true">
        <span className="setup-skeleton-bar">
          <i />
          <i />
          <i />
        </span>
        <span className="setup-skeleton-body">
          <b />
          <b />
          <b />
          <b />
        </span>
      </div>
      <p className="setup-foot">
        {s.preset === "custom"
          ? "No app to preview yet. Message the agent while it finishes setting up."
          : "Your preview appears here as soon as it responds. You can message the agent meanwhile."}
      </p>
    </div>
  );
}

/* Suggested tasks: from the scripted first run (body.setup) or from a live agent's
   suggest_tasks call (a "suggestions" event with data.proposal, decided in
   body.taskProposals). Either way only your Add reaches the shared board. */
function TaskSuggestions({
  tasks,
  added,
  project,
  source,
  pending,
  onAdd,
  onDismiss,
  onOpenBoard,
}: {
  tasks: Array<{ title: string; detail: string }>;
  added: string[] | null;
  project: Project;
  source: string;
  pending: boolean;
  onAdd: (selected: number[]) => void;
  onDismiss: () => void;
  onOpenBoard: () => void;
}) {
  const [selected, setSelected] = useState(() => new Set(tasks.map((_, i) => i)));
  if (added)
    return (
      <section className="chat-card chat-suggestions done" aria-label="Tasks added">
        <p>
          <Icon name="checkCircle" size={14} />
          <span>
            Added{" "}
            {added.map((key, i) => (
              <span key={key}>
                {i > 0 && (i === added.length - 1 ? " and " : ", ")}
                <span className="mono">{key}</span>
              </span>
            ))}{" "}
            to the {project.name} board.
          </span>
          <a
            href={`/projects/${project.id}`}
            onClick={(e) => {
              e.preventDefault();
              onOpenBoard();
            }}
          >
            Open board <Icon name="arrowR" size={12} />
          </a>
        </p>
      </section>
    );
  return (
    <section className="chat-card chat-suggestions" aria-label="Suggested tasks">
      <header>
        <strong>
          <Icon name="sparkles" size={13} />
          Suggested tasks
        </strong>
        <small>{source} Add the ones you want to the shared board.</small>
      </header>
      <ul>
        {tasks.map((t, i) => (
          <li key={`${i}-${t.title}`}>
            <label className="np-task">
              <input
                type="checkbox"
                checked={selected.has(i)}
                onChange={(e) =>
                  setSelected((all) => {
                    const next = new Set(all);
                    if (e.target.checked) next.add(i);
                    else next.delete(i);
                    return next;
                  })
                }
              />
              <span>
                <strong>{t.title}</strong>
                {t.detail && <small>{t.detail}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>
      <footer>
        <button
          type="button"
          className="button small"
          disabled={!selected.size || pending}
          onClick={() => onAdd([...selected].sort((a, b) => a - b))}
        >
          <Icon name="plus" size={12} />
          Add {selected.size} to board
        </button>
        <button type="button" className="button small ghost" disabled={pending} onClick={onDismiss}>
          Not now
        </button>
      </footer>
    </section>
  );
}

function useBoardRefresh(project: Project) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() });
    void queryClient.invalidateQueries({ queryKey: trpc.board.listTasks.queryKey({ projectId: project.id }) });
    void queryClient.invalidateQueries({ queryKey: trpc.projects.overview.queryKey({}) });
  };
}
const addedNotice = (count: number) => `${count} ${count === 1 ? "task" : "tasks"} added to the shared board.`;

export function SuggestionsCard({
  workspace,
  project,
  onOpenBoard,
}: {
  workspace: Workspace;
  project: Project;
  onOpenBoard: () => void;
}) {
  const s = setupOf(workspace)!;
  const queryClient = useQueryClient();
  const notify = useNotify();
  const refresh = useBoardRefresh(project);
  const settle = (next: FirstRun) => {
    queryClient.setQueryData(trpc.agents.get.queryKey({ workspaceId: workspace.id }), (w) =>
      w ? { ...w, body: { ...w.body, setup: next } } : w,
    );
    refresh();
  };
  const add = useMutation({
    mutationFn: (selected: number[]) =>
      trpcClient.projects.addSuggestedTasks.mutate({
        workspaceId: workspace.id,
        selected,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (next) => {
      settle(next);
      notify(addedNotice(next.added.length));
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const dismiss = useMutation({
    mutationFn: () =>
      trpcClient.projects.dismissSuggestedTasks.mutate({ workspaceId: workspace.id, idempotencyKey: idempotencyKey() }),
    onSuccess: settle,
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  if (s.suggestions === "dismissed" || s.suggestions === "pending") return null;
  return (
    <TaskSuggestions
      tasks={s.tasks}
      added={s.suggestions === "added" ? s.added : null}
      project={project}
      source="From your brief."
      pending={add.isPending || dismiss.isPending}
      onAdd={(selected) => add.mutate(selected)}
      onDismiss={() => dismiss.mutate()}
      onOpenBoard={onOpenBoard}
    />
  );
}

/* A live agent's proposal: event seq, its tasks, and what you decided (body.taskProposals). */
export function ProposedTasksCard({
  workspace,
  project,
  seq,
  data,
  onOpenBoard,
}: {
  workspace: Workspace;
  project: Project;
  seq: number;
  data: Record<string, unknown>;
  onOpenBoard: () => void;
}) {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const refresh = useBoardRefresh(project);
  const parsed = proposedTasks.safeParse(data);
  const stored = taskProposal.safeParse(
    (workspace.body.taskProposals as Record<string, unknown> | undefined)?.[String(seq)],
  );
  const settle = (decision: TaskProposal) => {
    queryClient.setQueryData(trpc.agents.get.queryKey({ workspaceId: workspace.id }), (w) =>
      w
        ? {
            ...w,
            body: {
              ...w.body,
              taskProposals: { ...(w.body.taskProposals as object | undefined), [seq]: decision },
            },
          }
        : w,
    );
    refresh();
  };
  const add = useMutation({
    mutationFn: (selected: number[]) =>
      trpcClient.projects.acceptProposedTasks.mutate({
        workspaceId: workspace.id,
        seq,
        selected,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (decision) => {
      settle(decision);
      notify(addedNotice(decision.added.length));
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const dismiss = useMutation({
    mutationFn: () =>
      trpcClient.projects.dismissProposedTasks.mutate({
        workspaceId: workspace.id,
        seq,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: settle,
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  if (!parsed.success) return null;
  const decision = stored.success ? stored.data : undefined;
  if (decision?.state === "dismissed") return null;
  return (
    <TaskSuggestions
      tasks={parsed.data.tasks}
      added={decision?.state === "added" ? decision.added : null}
      project={project}
      source={`${workspace.name} suggested these.`}
      pending={add.isPending || dismiss.isPending}
      onAdd={(selected) => add.mutate(selected)}
      onDismiss={() => dismiss.mutate()}
      onOpenBoard={onOpenBoard}
    />
  );
}

/* Getting started, from real state (projects.gettingStarted): repository, your first agent,
   a running preview, a merged review. It refreshes until every item is done. */
export function GettingStartedList({ projectId }: { projectId: string }) {
  const checklist = useQuery({
    ...trpc.projects.gettingStarted.queryOptions({ projectId }),
    refetchInterval: (q) => (q.state.data?.complete ? false : 15_000),
  });
  if (!checklist.data) return null;
  return (
    <ol className="setup-steps getting-started" aria-label="Getting started">
      {checklist.data.items.map((item) => (
        <li key={item.id} className={item.done ? "done" : "pending"} data-getting-started={item.id}>
          <span className="setup-mark">{item.done && <Icon name="check" size={12} />}</span>
          <div>
            <strong>{item.label}</strong>
            <small>{item.detail}</small>
          </div>
          <span className="sr-only">{item.done ? "Done" : "Not yet"}</span>
        </li>
      ))}
    </ol>
  );
}

export function NextStepsCard({
  workspace,
  project,
  onShare,
}: {
  workspace: Workspace;
  project: Project;
  onShare: () => void;
}) {
  const s = setupOf(workspace);
  const live = !s && liveFirstRunOf(workspace) !== undefined;
  const repoSlug = s?.repo ?? (workspace.body.repos as string[] | undefined)?.[0];
  const preset = s?.preset ?? (project.settings.preset as string | undefined);
  const repos = useQuery(trpc.repos.list.queryOptions({ projectId: project.id }));
  const members = useProjectMembers();
  const github = useGithubSync();
  const addSecret = useAddSecret();
  const repo = repos.data?.find((r) => r.slug === repoSlug);
  const terminals = (workspace.body.terminals ?? []) as Array<{ service?: string; port?: number; status?: string }>;
  const web = terminals.some(
    (t) => (t.service === "web" || t.port === 3000) && (!live || (t.port && t.status === "running")),
  );
  const explore = preset === "explore";
  return (
    <section className="chat-card chat-next" aria-label="Next steps">
      <header>
        <strong>Next, when you’re ready</strong>
        <small>
          {s?.seconds ? `Set up in ${s.seconds}s · ` : ""}
          {money(usageOf(workspace).total)} spent so far
        </small>
      </header>
      {live && <GettingStartedList projectId={project.id} />}
      <div className="chat-next-actions">
        {web && (
          <button type="button" onClick={onShare}>
            <Icon name="external" size={13} />
            <span>Share the {explore ? "mockup" : "app"}</span>
          </button>
        )}
        <button type="button" onClick={() => members(project.id)}>
          <Icon name="users" size={13} />
          <span>Invite someone</span>
        </button>
        {repo && !repo.github && (
          <button type="button" onClick={() => github(repo.id)}>
            <Icon name="git" size={13} />
            <span>Connect GitHub</span>
          </button>
        )}
        {repo && (live || (!explore && preset !== "custom")) && (
          <button
            type="button"
            onClick={() =>
              addSecret({
                projectId: project.id,
                ...(s?.databaseChoice === "later" ? { initialName: "DATABASE_URL" } : {}),
              })
            }
          >
            <Icon name="key" size={13} />
            <span>{s?.databaseChoice === "later" ? "Add DATABASE_URL" : "Add a secret"}</span>
          </button>
        )}
      </div>
    </section>
  );
}

/* A labelled static mockup, never presented as a working app: sandboxed, no scripts. */
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:">`;
export function MockupThumb({ html, label }: { html: string; label: string }) {
  const doc = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (tag) => tag + CSP) : CSP + html;
  return (
    <div className="sg-thumb" aria-hidden="true">
      <iframe sandbox="" tabIndex={-1} loading="lazy" title={label} srcDoc={doc} />
    </div>
  );
}

/* The whole first run, as the New project dialog shows it after Create. */
