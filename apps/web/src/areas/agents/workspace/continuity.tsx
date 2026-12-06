import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
/* cleanup area */
import { computeTargetOf, type AgentEvent, type AgentNote, type Review, type Workspace, type WorkspaceBody } from "@veltic/shared";
import { useCallback, useEffect, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import { idempotencyKey, queryClient, trpc, trpcClient } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { statusLabel } from "../../../lib/format.ts";
import { Icon } from "../../../lib/icons.tsx";
import { useMe, useProject } from "../../../lib/session.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { Field } from "../../../lib/ui.tsx";
import { useOpenReview } from "../../board/open.tsx";
import { useConfigureApp, useExportCode, useIdlePolicy } from "../../repos/open.tsx";
import { body, refreshWorkspace, useEvents } from "../hooks.ts";
import { money, openQuestion, plural, usageOf } from "../util.ts";
import type { WorkspaceNav } from "./nav.ts";

/* Private continuity (mockups-mvp/continuity.js): a catch-up summary with one useful next
   action, an optional checklist for returning to work, and private project notes for your
   own agents. The catch-up is rebuilt from the workspace's own recorded events since you last
   marked them reviewed (agent steps, questions, checks on exact revisions, handoffs, metered
   model calls), its review's merge state and its app processes. Scripted (mock) agents say
   their events are simulated. Summaries never run checks or resume work. */
type View = "catchup" | "resume" | "notes";
const TITLES: Record<View, string> = { catchup: "Catch up", resume: "Resume work", notes: "Pinned context" };
interface CnState {
  view: View;
  editId: string | null;
  /* How many events the catch-up showed, for "Mark updates reviewed". */
  viewed: number;
}
function createStore(initial: CnState) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(patch: Partial<CnState>) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
type Store = ReturnType<typeof createStore>;
const useStore = (store: Store) => useSyncExternalStore(store.subscribe, store.get);
const cnTime = (value: string) =>
  new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

type Action =
  | "conversation"
  | "changes"
  | "preview"
  | "terminals"
  | "setup"
  | "review"
  | "checks"
  | "usage"
  | "recovery"
  | "cost"
  | "providers"
  | "export"
  | "start"
  | "restore-worker"
  | "notes"
  | "catchup"
  | "resume";

/* Everything the dialogs read about one workspace, live. */
function useContinuity(workspaceId: string) {
  const me = useMe().data;
  const ws = useQuery(trpc.agents.get.queryOptions({ workspaceId })).data;
  const events = useEvents(workspaceId).data ?? [];
  const changes = useQuery(trpc.agents.changes.queryOptions({ workspaceId })).data?.changes ?? [];
  const projectId = ws?.projectId ?? "";
  const notes = useQuery({ ...trpc.agents.notes.queryOptions({ projectId }), enabled: Boolean(projectId) }).data ?? [];
  const shares =
    useQuery({ ...trpc.board.listSharedChanges.queryOptions({ projectId }), enabled: Boolean(projectId) }).data ?? [];
  const tasks =
    useQuery({ ...trpc.board.listTasks.queryOptions({ projectId }), enabled: Boolean(projectId) }).data ?? [];
  const project = useProject(projectId || undefined);
  /* Your private app setup for the workspace's repositories (repos.appSetup). */
  const repos = useQuery({ ...trpc.repos.list.queryOptions({ projectId }), enabled: Boolean(projectId) }).data ?? [];
  const mineRepos = repos.filter((r) => (ws ? (body(ws).repos ?? []) : []).includes(r.slug));
  const setups = useQueries({
    queries: mineRepos.map((r) => trpc.repos.appSetup.queryOptions({ repoId: r.id })),
  });
  /* The latest snapshot you shared on this agent's task; the board says which workspace it
     came from. */
  const latestShare = [...shares]
    .reverse()
    .find((x) => x.authorUserId === me?.userId && x.status !== "superseded" && (!ws?.taskId || x.taskId === ws.taskId));
  const reviewQuery = useQuery({
    ...trpc.board.getReview.queryOptions({ shareId: latestShare?.id ?? "" }),
    enabled: Boolean(latestShare),
  });
  /* The server's figures for this workspace: metered spend, placement and list prices. */
  const estimate = useQuery(trpc.repos.idlePolicy.queryOptions({ workspaceId })).data;
  if (!ws || !me) return null;
  const b = body(ws);
  const setupRepoId = setups.find((q) => q.data?.enabled && q.data.stage !== "ready")?.data?.repoId;
  const review = reviewQuery.data && reviewFromHere(ws, reviewQuery.data) ? reviewQuery.data : undefined;
  return {
    ws,
    b,
    events,
    changes,
    notes,
    review,
    project,
    taskKey: tasks.find((t) => t.id === ws.taskId)?.key,
    setupRepoId,
    estimate,
    live: b.engine === "live",
  };
}
type Data = NonNullable<ReturnType<typeof useContinuity>>;

/* A snapshot you shared from this workspace (cnReview). */
function reviewFromHere(ws: Workspace, review: Review) {
  return review.source ? review.source.workspaceId === ws.id : Boolean(ws.taskId) && review.taskId === ws.taskId;
}
/* What the review's checks say about the exact snapshot (cnCheckSummary). */
function checkSummary(review: Review | undefined, live: boolean) {
  if (!review)
    return "No review snapshot from this workspace. Conversation check messages are not verification of your current files.";
  const runs = review.checks;
  if (!review.candidate || !runs.length)
    return "A snapshot is shared, but no candidate-bound check results are recorded.";
  if (runs.some((check) => check.outdated || check.candidate !== review.candidate))
    return `Checks are outdated for snapshot ${review.candidate}. Run them again in the review.`;
  const failed = runs.filter((check) => check.status === "failed").length;
  const pending = runs.filter((check) => !["passed", "failed"].includes(check.status)).length;
  if (failed || pending)
    return `Snapshot ${review.candidate}: ${failed} failed, ${pending} pending checks. Inspect this exact snapshot in the review.`;
  return `${runs.length} ${live ? "" : "scripted "}${runs.length === 1 ? "check" : "checks"} passed on snapshot ${review.candidate}. Later working edits are not covered by that result.`;
}

const tokenCount = (n: number) => Math.round(n).toLocaleString("en-US");
const amount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

/* What happened since you last looked, from the recorded events alone (cnDigest). */
function digest(updates: AgentEvent[]) {
  const of = (...kinds: string[]) => updates.filter((e) => kinds.includes(e.kind));
  const calls = of("model_usage");
  const checks = of("check").map((e) => {
    const data = (e.data ?? {}) as Record<string, unknown>;
    const status = typeof data.checkStatus === "string" ? data.checkStatus : "";
    const revision = data.revision ?? data.candidate;
    return { status, revision: revision === undefined ? "" : String(revision) };
  });
  return {
    steps: of("tool", "command").length,
    messages: of("agent").length,
    questions: of("question").length,
    handoffs: of("handoff").length,
    checks,
    calls: calls.length,
    spend: calls.reduce((sum, e) => sum + amount((e.data as Record<string, unknown> | undefined)?.costUsd), 0),
  };
}
type Digest = ReturnType<typeof digest>;

function checksSince(d: Digest) {
  if (!d.checks.length) return "No check ran in the workspace.";
  const failed = d.checks.filter((c) => c.status === "failed").length;
  const last = d.checks.at(-1)!;
  return `${plural(d.checks.length, "check result")}${failed ? `, ${failed} failed` : ""}. Latest: ${last.status || "recorded"}${last.revision ? ` at working revision ${last.revision}` : ""}.`;
}

function spendSince(d: Digest, data: Data) {
  const tokens = data.estimate?.harness;
  if (tokens) return `${tokenCount(tokens.input + tokens.output)} tokens reported by the CLI in total. Its plan pays, so there is no dollar figure.`;
  if (data.estimate?.unmetered) return "This CLI reports no usage, so Veltic cannot meter it.";
  if (!data.live) return `${money(usageOf(data.b).total)} simulated by the scripted agent in total.`;
  return d.calls
    ? `${money(d.spend)} across ${plural(d.calls, "model call")} metered by the gateway.`
    : "No model call since then.";
}

function reviewState(review: Review | undefined) {
  if (!review) return "No snapshot shared from this workspace.";
  if (review.status === "merged") return `Merged at snapshot ${review.candidate}.`;
  return `Snapshot ${review.candidate} is ${review.label.toLowerCase() || review.status}.`;
}
function readState(b: WorkspaceBody, events: AgentEvent[], me: string) {
  return (
    b.continuityRead ?? {
      count: Math.min(events.length, Math.max(0, Number(b.seen?.[me]) || 0)),
      at: null,
    }
  );
}
const isService = (t: { service?: string; port?: number }) => Boolean(t.service || t.port);

/* The one most useful next step (cnNext). */
function nextStep(d: Data): { title: string; detail: string; action: Action; label: string } {
  const { ws, b, events, changes, review } = d;
  if (b.pauseReason === "provider")
    return {
      title: "Review AI access",
      detail:
        "New model work is blocked by the selected source. Review its connection or allowance; app services have separate state.",
      action: "providers",
      label: "Review AI source",
    };
  if (b.recovery)
    return {
      title: b.recovery === "pending" ? "Worker recovery is pending" : "Restore the interrupted worker",
      detail: "Files and app data are retained. Pending work is not a completed result.",
      action: b.recovery === "pending" ? "terminals" : "restore-worker",
      label: b.recovery === "pending" ? "Inspect recovery" : "Restore worker",
    };
  if (ws.status === "stopped")
    return {
      title: "Start the workspace when you are ready",
      detail: "Files and app data are retained. Starting restores compute and app services.",
      action: "start",
      label: "Start workspace",
    };
  if (ws.status === "starting")
    return {
      title: "Workspace startup is pending",
      detail: "Wait for service readiness before trying the app.",
      action: "terminals",
      label: "Inspect startup",
    };
  if (ws.status === "paused" && b.pauseReason === "limit")
    return {
      title: "Review the spending limit",
      detail: "Model work is paused. App processes can still be running and incurring compute costs.",
      action: "usage",
      label: "Review spending limit",
    };
  const question = openQuestion(events, b);
  if (question)
    return {
      title: "Your answer is needed",
      detail: question.text,
      action: "conversation",
      label: "Answer in conversation",
    };
  if (ws.status === "paused")
    return {
      title: "Review the work before resuming",
      detail: "The agent is paused. Its app processes have their own state.",
      action: "conversation",
      label: "Open conversation",
    };
  if (b.product?.phase === "failed")
    return {
      title: "Inspect the failed check",
      detail: "The app changed, but a check found an issue that still needs correction.",
      action: "checks",
      label: "Inspect check output",
    };
  if (b.product?.phase === "building")
    return {
      title: "Work is still in progress",
      detail: "The pending build has not produced a completed result.",
      action: "conversation",
      label: "Follow progress",
    };
  if (review && review.status !== "merged")
    return {
      title: "Continue the shared review",
      detail: "Inspect its snapshot, check results and any requests for changes before merging.",
      action: "review",
      label: "Open task review",
    };
  if (changes.length)
    return {
      title: "Inspect your working changes",
      detail: "Your files are still private. Try the app and review the diff before sharing.",
      action: "changes",
      label: "Inspect changes",
    };
  return {
    title: "Choose the next small change",
    detail:
      b.product?.phase === "plan"
        ? "An approach is waiting in the conversation. Review it before building."
        : "Your saved conversation and project notes can help you pick up the thread.",
    action: "conversation",
    label: "Open conversation",
  };
}

export function useCatchUp(nav: WorkspaceNav) {
  const dialog = useDialog();
  const openReview = useOpenReview();
  const configureApp = useConfigureApp();
  const idlePolicy = useIdlePolicy();
  const exportCode = useExportCode();
  return useCallback(
    (workspaceId: string) => {
      const store = createStore({ view: "catchup", editId: null, viewed: 0 });
      const show = (view: View, editId: string | null = null) => {
        store.set({ view, editId });
        dialog.open({
          title: TITLES[view],
          body: <ContinuityBody workspaceId={workspaceId} store={store} run={run} />,
          footer: <ContinuityFooter workspaceId={workspaceId} store={store} run={run} />,
          className: "cn-dialog",
        });
      };
      const run = (action: Action, d?: Data, extra?: { noteId?: string }) => {
        const ws = d?.ws ?? queryClient.getQueryData(trpc.agents.get.queryKey({ workspaceId }));
        const projectId = ws?.projectId;
        const repoId = () => {
          if (d?.setupRepoId) return d.setupRepoId;
          const slug = body(ws).repos?.[0];
          const repos = projectId ? queryClient.getQueryData(trpc.repos.list.queryKey({ projectId })) : undefined;
          return repos?.find((r) => r.slug === slug)?.id;
        };
        if (action === "catchup" || action === "resume") return show(action);
        if (action === "notes") return show("notes", extra?.noteId ?? null);
        if (["conversation", "changes", "preview", "terminals"].includes(action)) {
          dialog.close();
          nav.show(action === "terminals" ? "terminals" : (action as "conversation" | "changes" | "preview"));
          return;
        }
        if (action === "start") return (dialog.close(), nav.startWorkspace());
        if (action === "restore-worker") return (dialog.close(), nav.recover());
        if (action === "usage") return nav.usage();
        if (action === "checks") return nav.checks();
        if (action === "recovery") return nav.history();
        if (action === "providers") return nav.aiAccess();
        if (action === "cost") return idlePolicy(workspaceId);
        if (action === "setup")
          return configureApp({ ...(projectId ? { projectId } : {}), ...(repoId() ? { repoId: repoId() } : {}) });
        if (action === "export")
          return exportCode({ ...(projectId ? { projectId } : {}), ...(repoId() ? { repoId: repoId() } : {}) });
        if (action === "review" && d?.review) return openReview(d.review.id);
      };
      show("catchup");
    },
    [dialog, nav, openReview, configureApp, idlePolicy, exportCode],
  );
}

type Props = {
  workspaceId: string;
  store: Store;
  run: (action: Action, d?: Data, extra?: { noteId?: string }) => void;
};
const CnButton = ({
  label,
  onClick,
  primary = false,
}: {
  label: ReactNode;
  onClick: () => void;
  primary?: boolean;
}) => (
  <button type="button" className={`button ${primary ? "primary" : "small"}`} onClick={onClick}>
    {label}
  </button>
);

function ContinuityBody(props: Props) {
  const { view } = useStore(props.store);
  const d = useContinuity(props.workspaceId);
  if (!d) return null;
  if (view === "resume") return <Checklist {...props} d={d} />;
  if (view === "notes") return <Notes {...props} d={d} />;
  return <CatchUp {...props} d={d} />;
}

function CatchUp({ store, run, d }: Props & { d: Data }) {
  const me = useMe().data?.userId ?? "";
  const { ws, b, events, changes } = d;
  const read = readState(b, events, me);
  const updates = events.slice(read.count);
  const since = digest(updates);
  /* Metered calls are summed above, not listed one by one. */
  const listed = updates.filter((e) => e.kind !== "model_usage");
  const next = nextStep(d);
  const services = (b.terminals ?? []).filter(isService);
  const labelFor = (e: AgentEvent) =>
    e.kind === "user"
      ? "You"
      : e.kind === "agent"
        ? ws.name
        : e.kind === "question"
          ? "Question"
          : e.kind === "check"
            ? "Check message"
            : "Workspace";
  useEffect(() => store.set({ viewed: events.length }), [events.length, store]);
  return (
    <div className="cn-content" data-cn-content="catchup">
      <p className="cn-scope">
        <Icon name="lock" size={13} /> {ws.name} · only you
      </p>
      <section className="cn-next" aria-label="Suggested next action">
        <h3>{next.title}</h3>
        <p>{next.detail}</p>
        <CnButton primary label={next.label} onClick={() => run(next.action, d)} />
      </section>
      <dl className="cn-summary">
        <div>
          <dt>Current work</dt>
          <dd>{b.progress || statusLabel[ws.status] || ws.status}</dd>
        </div>
        <div>
          <dt>Working files</dt>
          <dd>
            {changes.length} changed {changes.length === 1 ? "file" : "files"} across {(b.repos ?? []).length}{" "}
            {(b.repos ?? []).length === 1 ? "repository" : "repositories"}. {b.instructionQueue?.length ?? 0}{" "}
            instructions queued.
          </dd>
        </div>
        <div>
          <dt>App services</dt>
          <dd>
            {services.length
              ? services.map((t) => `${t.name}: ${statusLabel[t.status] ?? t.status}`).join(" · ")
              : "No app service is configured."}
          </dd>
        </div>
        <div>
          <dt>Review checks</dt>
          <dd>{checkSummary(d.review, d.live)}</dd>
        </div>
        <div>
          <dt>Review</dt>
          <dd>{reviewState(d.review)}</dd>
        </div>
      </dl>
      <dl className="cn-summary" aria-label="Since you last looked" data-testid="cn-since">
        <div>
          <dt>Agent steps</dt>
          <dd>
            {plural(since.steps, "tool call or command", "tool calls and commands")},{" "}
            {plural(since.messages, "message")} from {ws.name}.
          </dd>
        </div>
        <div>
          <dt>Questions</dt>
          <dd>
            {openQuestion(events, b) ? "One question is waiting for your answer." : "Nothing is waiting for you."}
            {since.questions ? ` ${plural(since.questions, "question")} asked since then.` : ""}
          </dd>
        </div>
        <div>
          <dt>Workspace checks</dt>
          <dd>{checksSince(since)}</dd>
        </div>
        <div>
          <dt>Handoffs</dt>
          <dd>{since.handoffs ? `${plural(since.handoffs, "handoff")} sent or received.` : "None sent or received."}</dd>
        </div>
        <div>
          <dt>Spend</dt>
          <dd>{spendSince(since, d)}</dd>
        </div>
      </dl>
      <details className="cn-updates" open={listed.length > 0}>
        <summary>
          {listed.length
            ? `${listed.length} ${listed.length === 1 ? "update" : "updates"} since ${read.at ? "your last catch-up" : "your last recorded visit"}`
            : "No unread updates"}
        </summary>
        {listed.length ? (
          <>
            <ol aria-label="Updates since last catch-up">
              {listed.slice(-6).map((entry) => (
                <li key={entry.seq}>
                  <span>{labelFor(entry)}</span>
                  <p>{entry.text}</p>
                </li>
              ))}
            </ol>
            {listed.length > 6 && (
              <p className="meta">
                Showing the latest 6 of {listed.length}. The full record stays in your conversation.
              </p>
            )}
          </>
        ) : (
          <p className="meta">Your latest workspace state is shown above. New events will appear here.</p>
        )}
      </details>
      <div className="cn-related">
        <span>{d.notes.length} private project notes</span>
        <CnButton label="Open pinned context" onClick={() => run("notes", d)} />
      </div>
      <p className="meta" data-testid="cn-source">
        {read.at ? `Last reviewed ${cnTime(read.at)}. ` : ""}
        {d.live
          ? "Built from this workspace's recorded events since you last marked updates reviewed."
          : "Scripted demo agent: its events, checks and spend are simulated."}{" "}
        Opening it does not run checks or resume work.
      </p>
    </div>
  );
}

const PLACEMENT: Record<string, string> = {
  docker: "Local Docker",
  runner: "The self-hosted runner",
  host: "Veltic Host",
};

/* What this workspace costs, from the server's figures (cnCost). */
function costSummary(d: Data, external: boolean) {
  const e = d.estimate;
  if (!e) return "Loading this workspace's costs.";
  const spend = e.harness
    ? `The CLI reported ${tokenCount(e.harness.input + e.harness.output)} tokens; its own plan pays for them.`
    : e.unmetered
      ? "The CLI reports no usage, so Veltic cannot meter it."
      : `${money(e.model)} model spend so far${d.live ? ", metered by the gateway" : " (simulated)"}.`;
  if (external) return `${spend} No Veltic runner charge; external compute and local storage costs are not measured here.`;
  if (!d.live)
    return `${spend} Illustrative compute ${money(e.runningHourly)}/hour while running and retained storage ${money(e.storage)}/month. No invoice is available here.`;
  if (e.placement === "fly")
    return `${spend} Fly list price ${money(e.runningHourly)}/hour while running and ${money(e.storage)}/month for storage. Past run time isn't recorded.`;
  if (e.placement === "none") return `${spend} No sandbox exists yet, so there is no compute.`;
  return `${spend} ${PLACEMENT[e.placement] ?? e.placement} compute cost isn't measured here.`;
}

function Checklist({ run, d }: Props & { d: Data }) {
  const { ws, b } = d;
  const services = (b.terminals ?? []).filter(isService);
  const web = (b.terminals ?? []).find((t) => t.service === "web" || t.port === 3000);
  const ready =
    services.length > 0 &&
    services.every((t) => t.status === "running") &&
    !["stopped", "starting", "failed"].includes(ws.status) &&
    !b.recovery;
  const external = computeTargetOf(b).kind !== "managed";
  const appAction: Action = d.setupRepoId || !services.length ? "setup" : ready && web ? "preview" : "terminals";
  const rows: Array<[string, string, Array<[string, Action]>]> = [
    [
      "Remember the decisions",
      `${d.notes.filter((note) => note.include).length} pinned notes will be captured in the next approach. Existing work keeps its original context.`,
      [["Open pinned context", "notes"]],
    ],
    [
      "Get the app ready",
      d.setupRepoId
        ? "Repository setup needs attention. Inspect configuration before retrying."
        : b.mobileTargets?.length && !web
          ? "Native previews are interactive concepts. Build runners are not connected; backend processes have separate status."
          : ready
            ? "Declared app processes are running. Inspect the app or service output to check its behavior."
            : "The app is not ready. Inspect startup, stopped services or missing configuration.",
      [
        [
          appAction === "setup" ? "Configure app" : appAction === "preview" ? "Open live preview" : "Inspect services",
          appAction,
        ],
      ],
    ],
    [
      "Review the exact code",
      checkSummary(d.review, d.live),
      [[d.review ? "Open task review" : "Inspect changes", d.review ? "review" : "changes"]],
    ],
    [
      "Keep a recovery point",
      b.checkpoints?.length
        ? `${b.checkpoints.length} ${b.checkpoints.length === 1 ? "checkpoint" : "checkpoints"} saved. Restoring code leaves app data alone unless explicitly selected.`
        : "No checkpoint saved yet. Save one before trying a change you may want to undo.",
      [["Open recovery", "recovery"]],
    ],
    [
      "Understand ongoing costs",
      costSummary(d, external),
      [
        ["Review idle policy", "cost"],
        ["AI access & billing", "providers"],
      ],
    ],
    [
      "Keep a copy of published code",
      "Export a selected published repository revision. Unshared working files and app data are not included.",
      [["Export published code", "export"]],
    ],
  ];
  return (
    <div className="cn-content" data-cn-content="resume">
      <p className="cn-scope">{ws.name} · an optional checklist for returning to work</p>
      <div className="cn-checklist" aria-label="Resume work checklist">
        {rows.map(([title, detail, actions]) => (
          <section key={title} className="cn-checklist-row">
            <div>
              <h3>{title}</h3>
              <p>{detail}</p>
            </div>
            <div className="cn-check-actions">
              {actions.map(([label, action]) => (
                <CnButton key={action} label={label} onClick={() => run(action, d)} />
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="meta">
        Readiness comes from {d.live ? "the recorded process state" : "the scripted demo state"}. A running process or a
        checklist item does not prove the app works.
      </p>
    </div>
  );
}

function useNoteMutations(projectId: string, after: () => void) {
  const notify = useNotify();
  const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.agents.notes.queryKey({ projectId }) });
  const save = useMutation({
    mutationFn: (input: { noteId?: string; title: string; body: string; source: string; include: boolean }) =>
      trpcClient.agents.saveNote.mutate({ projectId, ...input, idempotencyKey: idempotencyKey() }),
    onSuccess: async () => {
      await refresh();
      after();
      notify("Private note saved for this project.");
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const remove = useMutation({
    mutationFn: (noteId: string) => trpcClient.agents.removeNote.mutate({ noteId, idempotencyKey: idempotencyKey() }),
    onSuccess: async () => {
      await refresh();
      after();
      notify("Private note removed. Context already captured for existing work is unchanged.");
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  return { save, remove };
}

function Notes({ store, run, d }: Props & { d: Data }) {
  const { editId } = useStore(store);
  const edit = d.notes.find((note) => note.id === editId);
  const { save, remove } = useNoteMutations(d.ws.projectId, () => run("notes", d));
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    if (!value("title") || !value("body")) return;
    save.mutate({
      ...(edit ? { noteId: edit.id } : {}),
      title: value("title").slice(0, 80),
      body: value("body").slice(0, 1200),
      source: value("source").slice(0, 160),
      include: data.has("include"),
    });
  };
  return (
    <div className="cn-content" data-cn-content="notes">
      <p className="cn-scope">
        <Icon name="lock" size={13} /> Your notes for {d.project?.name}. Shared across your own agents in this project.
      </p>
      <section className="cn-notes" aria-label="Private project notes">
        {d.notes.length ? (
          d.notes.map((note: AgentNote) => (
            <article key={note.id} className="cn-note">
              <h3>{note.title}</h3>
              <p>{note.body}</p>
              <small>
                {note.source || "My note"} · updated {cnTime(note.updatedAt)} ·{" "}
                {note.include ? "For future instructions" : "Reference only"}
              </small>
              <div className="cn-note-actions">
                <button
                  type="button"
                  className="button small"
                  aria-label={`Edit note ${note.title}`}
                  onClick={() => run("notes", d, { noteId: note.id })}
                >
                  Edit note
                </button>
                <button
                  type="button"
                  className="button small"
                  aria-label={`Remove note ${note.title}`}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(note.id)}
                >
                  Remove note
                </button>
              </div>
            </article>
          ))
        ) : (
          <p className="meta">Pin a decision or a useful constraint so you do not need to repeat it when you return.</p>
        )}
      </section>
      <form id="cn-note-form" key={edit?.id ?? "new"} onSubmit={submit}>
        <h3>{edit ? "Edit pinned note" : "Pin a decision or note"}</h3>
        <Field label="Note title">
          <input
            name="title"
            defaultValue={edit?.title ?? ""}
            required
            maxLength={80}
            placeholder="Keep imports reversible"
          />
        </Field>
        <Field label="Decision or context">
          <textarea
            name="body"
            rows={3}
            defaultValue={edit?.body ?? ""}
            required
            maxLength={1200}
            placeholder="What did you decide, and why?"
          />
        </Field>
        <Field label="Source (optional)">
          <input
            name="source"
            defaultValue={edit ? edit.source : d.taskKey ? `Task ${d.taskKey}` : "My note"}
            maxLength={160}
            placeholder="Task, conversation or document"
          />
        </Field>
        <label className="check-option">
          <input type="checkbox" name="include" defaultChecked={!edit || edit.include} />
          <span>
            Include in future instructions
            <small>Captured when your next scripted approach starts. Current work keeps its original context.</small>
          </span>
        </label>
      </form>
      <p className="meta">
        Private notes are not shared project instructions. Teammates cannot see them in tasks, reviews or previews.
      </p>
    </div>
  );
}

function ContinuityFooter({ workspaceId, store, run }: Props) {
  const { view, editId, viewed } = useStore(store);
  const me = useMe().data?.userId ?? "";
  const ws = useQuery(trpc.agents.get.queryOptions({ workspaceId })).data;
  const events = useEvents(workspaceId).data ?? [];
  const notify = useNotify();
  const dialog = useDialog();
  const mark = useMutation({
    mutationFn: (count: number) =>
      trpcClient.agents.markCaughtUp.mutate({ workspaceId, count, idempotencyKey: idempotencyKey() }),
    onSuccess: (result) => {
      queryClient.setQueryData(trpc.agents.get.queryKey({ workspaceId }), result);
      refreshWorkspace(workspaceId);
      notify("Updates marked reviewed.");
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  if (!ws) return null;
  if (view === "notes")
    return (
      <>
        <CnButton label="Back to catch up" onClick={() => run("catchup")} />
        <button className="button primary" form="cn-note-form" type="submit">
          {editId ? "Save note" : "Pin note"}
        </button>
      </>
    );
  if (view === "resume")
    return (
      <>
        <CnButton label="Back to catch up" onClick={() => run("catchup")} />
        <button className="button primary" onClick={dialog.close}>
          Return to workspace
        </button>
      </>
    );
  const read = readState(body(ws), events, me);
  const unread = events.length - read.count;
  return (
    <>
      <button className="button" onClick={dialog.close}>
        Close
      </button>
      <button
        type="button"
        className="button small"
        disabled={unread <= 0 || mark.isPending}
        onClick={() => mark.mutate(Math.min(viewed || events.length, events.length))}
      >
        Mark updates reviewed
      </button>
      <CnButton label="Resume work checklist" onClick={() => run("resume")} />
    </>
  );
}
