// Realtime
import { useRealtimeConnection } from "../../realtime/data.ts";
import { reconnectRealtime } from "../../../lib/api.ts";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useRouterState } from "@tanstack/react-router";
/* cleanup area */
import { computeTargetOf, isCodingCli, SOURCES, type Workspace } from "@veltic/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isCode, trpc } from "../../../lib/api.ts";
import { statusLabel } from "../../../lib/format.ts";
import { Icon } from "../../../lib/icons.tsx";
import { usePrefs } from "../../../lib/prefs.ts";
import { useMe, useProject } from "../../../lib/session.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { Glyph, PageLoading, StatePill, TabIndicator } from "../../../lib/ui.tsx";
import { useShareChanges } from "../../board/open.tsx";
import { useOpenSettings } from "../../settings/open.tsx";
import { computeName, useComputeProfile } from "../../settings/compute-data.ts";
import { useAiAccess } from "../start/ai-access.tsx";
import {
  body,
  isFrontend,
  refreshWorkspace,
  revisionOf,
  setOffline,
  useAgentMutation,
  useChanges,
  useEvents,
  useMarkSeen,
  useWorkspace,
} from "../hooks.ts";
import { Composer, Conversation, Cooperation, forgetVisit, markAwaySince, statusLine } from "./conversation.tsx";
import { frontendTerm, Inspection, type InspectionState } from "./inspection.tsx";
import { Divider, useLayout } from "./layout.tsx";
import { LifecycleButton, UsageMeter, useLifecycle } from "./lifecycle.tsx";
import { capacityBlocked, useCapacityDialog, useCapacityPrompt } from "./capacity.tsx";
import type { WorkspaceNav } from "./nav.ts";
import { useShareApp } from "./share-app.tsx";
import { Terminals } from "./terminals.tsx";
import { useNativeState } from "./native-shared.tsx";
import { useWorkflowDialogs } from "./workflow.tsx";
import { KeysPanel, latestKeysQuestion } from "../../secrets/keys-panel.tsx";
import { secretRequests } from "../../secrets/question.tsx";
import { useSecrets } from "../../secrets/data.ts";
import { modelCallStatus } from "./model-status.ts";
import { limitBadge, limitPause } from "../limit-state.ts";

/* A private agent workspace (mockups-mvp/agent.html; app.js renderAgent): one conversation on
   the left; Preview, Files and Changes above named terminals on the right. Only its owner can
   open it; anyone else gets the same "private" page whether or not it exists. */
export function Workspace() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const workspace = useWorkspace(agentId);
  if (workspace.isError && isCode(workspace.error, "NOT_FOUND"))
    return (
      <section className="empty">
        <Icon name="lock" size={25} />
        <h1>This workspace is private</h1>
        <p>Agent workspaces are visible only to their developer. Return to your agents to continue.</p>
        <Link className="button" to="/agents">
          Open my agents
        </Link>
      </section>
    );
  if (!workspace.data)
    return (
      <PageLoading label="Opening the workspace…" failed={workspace.isError} retry={() => void workspace.refetch()} />
    );
  return <WorkspaceScreen key={agentId} w={workspace.data} />;
}

type MobilePanel = "keys" | "activity" | "preview" | "files" | "changes" | "terminal";
const CONNECTION_LABELS: Record<string, string> = {
  connected: "Connected",
  quota: "Allowance reached",
  expired: "Sign-in needed",
  disconnected: "Not connected",
};
/* Your personal AI connections (prefs.aiConnections), read where hooks can be called. */
function usePrefsConnections() {
  return (usePrefs().aiConnections ?? {}) as Record<string, unknown>;
}

function WorkspaceScreen({ w }: { w: Workspace }) {
  const b = body(w);
  // Hosting: validate messages against the server-issued preview origin.
  const preview = useQuery(trpc.agents.livePreview.queryOptions({ workspaceId: w.id }));
  const compute = useComputeProfile().data;
  const me = useMe();
  const userId = me.data?.userId ?? "";
  const project = useProject(w.projectId);
  /* Live mode serves Veltic's own agent with one model for now; say so. Coding CLIs run the
     model you chose, on your plan, and report how much of it is used. */
  const cliAgent = b.engine === "live" && isCodingCli(b.aiAccess?.source) && Boolean(b.live?.cli);
  const servingModel = b.live?.modelCall?.model ?? "DeepSeek V4.1 Flash";
  const servedBy = b.engine === "live" && !cliAgent && w.model !== servingModel ? servingModel : null;
  const limits = cliAgent ? b.live?.cli?.limits : undefined;
  const planUse =
    limits && (limits.fiveHour !== undefined || limits.week !== undefined)
      ? [
          limits.fiveHour !== undefined ? `${Math.round(limits.fiveHour * 100)}% of 5 hours` : "",
          limits.week !== undefined ? `${Math.round(limits.week * 100)}% of the week` : "",
        ]
          .filter(Boolean)
          .join(", ")
      : null;
  const modelLine = servedBy
    ? `${w.model} · via ${servedBy}`
    : cliAgent
      ? `${w.model} · ${SOURCES[b.aiAccess!.source]?.tool ?? ""}${planUse ? ` · plan used: ${planUse}` : ""}`
      : w.model;
  const navigate = useNavigate();
  const notify = useNotify();
  const events = useEvents(w.id);
  const focusedQuestion = useRef("");
  useEffect(() => {
    const match = /^#question-(\d+)$/.exec(window.location.hash);
    const identity = `${w.id}:${match?.[1]}`;
    if (!match || !events.data || focusedQuestion.current === identity) return;
    const target = document.getElementById(`question-${match[1]}`);
    target?.scrollIntoView({ block: "center" });
    target?.focus({ preventScroll: true });
    if (target) focusedQuestion.current = identity;
  }, [events.data, w.id]);
  const changesQuery = useChanges(w.id, w.updatedAt);
  const changes = changesQuery.data?.changes ?? [];
  const peers = useQuery(trpc.agents.listMine.queryOptions({ projectId: w.projectId })).data ?? [];
  const tasks = useQuery(trpc.board.listTasks.queryOptions({ projectId: w.projectId })).data ?? [];
  const task = tasks.find((t) => t.id === w.taskId);
  const nativeState = useNativeState(w);
  const nativeConnected = b.engine === "live" && nativeState.data?.available === true;
  const hasNativeProject = nativeConnected && Boolean(nativeState.data?.projects.length);
  const native = hasNativeProject || Boolean(b.mobileTargets?.length);
  const { layout, update, reset } = useLayout(`${userId}:${w.id}`, native);
  const grid = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const lifecycle = useLifecycle(w.id, undefined);
  const capacity = useCapacityDialog(w.id);
  useCapacityPrompt(w);
  const workflow = useWorkflowDialogs(w.id);
  const shareApp = useShareApp(w.id);
  const shareChanges = useShareChanges();
  const aiAccess = useAiAccess();
  const openSettings = useOpenSettings();
  const keyMetadata = useSecrets(undefined, w.id);
  const keysQuestion = latestKeysQuestion(events.data);
  const requestedKeys = secretRequests(keysQuestion);
  const missingKeys = requestedKeys.filter(
    (request) => !keyMetadata.data?.some((secret) => secret.name === request.name && secret.effective),
  );
  const keysPending = Boolean(keysQuestion && b.answered?.[String(keysQuestion.seq)] === undefined);
  const [keysOpen, setKeysOpen] = useState(false);
  const showKeys = useCallback(() => {
    setKeysOpen(true);
    setMobilePanel("preview");
    update({ chatOnly: false });
  }, [update]);
  const closeKeys = () => {
    setKeysOpen(false);
    setMobilePanel("preview");
    setInspection({ panel: "preview" });
  };
  const keysTab = missingKeys.length > 0 && (keysPending || keysOpen);
  useEffect(() => {
    if (!keysQuestion || !keysPending || !missingKeys.length) return;
    const preference = `veltic:keys-shown:${w.id}`;
    if (sessionStorage.getItem(preference) === String(keysQuestion.seq)) return;
    sessionStorage.setItem(preference, String(keysQuestion.seq));
    setKeysOpen(true);
    update({ chatOnly: false });
  }, [keysQuestion, keysPending, missingKeys.length, update, w.id]);
  useEffect(() => {
    const open = (event: Event) => {
      if ((event as CustomEvent<string>).detail === w.id) showKeys();
    };
    window.addEventListener("veltic:open-keys", open);
    return () => window.removeEventListener("veltic:open-keys", open);
  }, [w.id, showKeys]);
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>("activity");
  const [inspection, setInspectionState] = useState<InspectionState>(() => ({
    panel: b.terminals.some(isFrontend) || native ? "preview" : "changes",
    file: null,
    repo: null,
    service: null,
    device: "desktop",
    native: null,
  }));
  const setInspection = (patch: Partial<InspectionState>) => setInspectionState((s) => ({ ...s, ...patch }));
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string; repo: string; file: string }>).detail;
      if (detail.workspaceId !== w.id) return;
      setKeysOpen(false);
      setInspectionState((state) => ({ ...state, panel: "changes", file: `${detail.repo}:${detail.file}` }));
      setMobilePanel("changes");
    };
    window.addEventListener("veltic:open-secret-file", open);
    return () => window.removeEventListener("veltic:open-secret-file", open);
  }, [w.id]);
  const [terminal, setTerminal] = useState<string | null>(
    () => b.terminals.find(isFrontend)?.id ?? b.terminals[0]?.id ?? null,
  );
  const streamConnected = useRealtimeConnection();
  const [offline, setOfflineState] = useState<{ at: number } | null>(null);
  const startWeb = useAgentMutation("process", { done: "Web process running." });
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceId: string; service: string }>).detail;
      if (detail.workspaceId !== w.id) return;
      update({ closedPreviewServices: layout.closedPreviewServices.filter((id) => id !== detail.service) });
      setInspection({ panel: "preview", service: detail.service });
      setMobilePanel("preview");
      update({ chatOnly: false, collapsed: false });
    };
    window.addEventListener("veltic:preview-service", open);
    return () => window.removeEventListener("veltic:preview-service", open);
  }, [w.id, update, layout.closedPreviewServices]);
  const recover = useAgentMutation("recover");
  const [modelClock, setModelClock] = useState(Date.now);
  const modelCallId = b.live?.modelCall?.id;
  useEffect(() => {
    if (!modelCallId) return;
    setModelClock(Date.now());
    const timer = setInterval(() => setModelClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [modelCallId]);

  /* Agents without a frontend open on Changes, or Files when nothing changed. */
  const decided = useRef(false);
  const loadedChanges = changesQuery.data?.changes;
  useEffect(() => {
    if (decided.current || !loadedChanges) return;
    decided.current = true;
    if (!b.terminals.some(isFrontend) && !native && !loadedChanges.length) setInspection({ panel: "files" });
  }, [loadedChanges, b.terminals, native]);

  /* When an app starts serving (a live agent starts its dev server), show its preview. */
  const hasFrontend = b.terminals.some(isFrontend);
  const hadFrontend = useRef(hasFrontend);
  useEffect(() => {
    if (hasFrontend && !hadFrontend.current) setInspection({ panel: "preview" });
    hadFrontend.current = hasFrontend;
  }, [hasFrontend]);
  const hadNativeRunner = useRef(hasNativeProject);
  useEffect(() => {
    if (hasNativeProject && !hadNativeRunner.current) setInspection({ panel: "preview" });
    hadNativeRunner.current = hasNativeProject;
  }, [hasNativeProject]);

  const lastSeq = events.data?.at(-1)?.seq;
  useMarkSeen(w.id, offline ? undefined : lastSeq, b.seen?.[userId] ?? 0);

  useEffect(() => {
    document.title = `${project ? `${project.name} · ` : ""}${w.name} · Veltic`;
  }, [project, w.name]);

  /* Simulated connection loss from Checkpoints → Explore recovery: this view stops following
     the workspace until you reconnect; the work itself continues on the server. */
  useEffect(() => {
    const onLost = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== w.id) return;
      setOffline(w.id, true);
      setOfflineState({ at: events.data?.length ?? 0 });
    };
    window.addEventListener("veltic:connection-lost", onLost);
    return () => window.removeEventListener("veltic:connection-lost", onLost);
  }, [w.id, events.data?.length]);
  useEffect(
    () => () => {
      setOffline(w.id, false);
      forgetVisit(w.id);
    },
    [w.id],
  );
  /* Feedback sent from inside the preview (mockups-mvp/workspace.js mvp-preview-feedback). */
  useEffect(() => {
    const onMessage = (e: MessageEvent<{ type?: string; destination?: string }>) => {
      const fromPreview = (() => {
        try {
          return preview.data?.url && new URL(preview.data.url, location.origin).origin === e.origin;
        } catch {
          return false;
        }
      })();
      if ((e.origin !== location.origin && !fromPreview) || e.data?.type !== "mvp-preview-feedback") return;
      refreshWorkspace(w.id);
      notify(e.data.destination === "agent" ? "Feedback sent to your agent." : "Feedback saved in Share app.");
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [w.id, notify, preview.data?.url]);
  const reconnect = () => {
    if (!streamConnected) reconnectRealtime();
    if (offline && events.data) markAwaySince(w.id, events.data, offline.at);
    setOffline(w.id, false);
    setOfflineState(null);
    notify("Reconnected to saved progress.");
  };

  const nav: WorkspaceNav = useMemo(
    () => ({
      show: (panel) => {
        setKeysOpen(false);
        if (panel === "conversation") {
          setMobilePanel("activity");
          requestAnimationFrame(() => composer.current?.focus());
        } else if (panel === "terminals") setMobilePanel("terminal");
        else {
          setInspection({ panel });
          setMobilePanel(panel);
        }
      },
      usage: lifecycle.usage,
      checks: workflow.checks,
      history: workflow.history,
      aiAccess: () => aiAccess(w.id),
      startWorkspace: lifecycle.start,
      reconnect,
      recover: () => recover.mutate({ workspaceId: w.id, expectedRevision: revisionOf(w.id) }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [w.id, lifecycle, workflow],
  );
  const menu = useLifecycle(w.id, nav).menu;

  /* ?do= from an Ask Veltic handoff opens that decision's dialog once, then leaves the URL. */
  const decision = useRouterState({ select: (s) => (s.location.search as { do?: string }).do });
  const handedOff = useRef(false);
  const changesLoaded = changesQuery.isSuccess;
  useEffect(() => {
    if (!decision) {
      handedOff.current = false;
      return;
    }
    if (handedOff.current || !changesLoaded) return;
    handedOff.current = true;
    const open: Record<string, () => void> = {
      discard: lifecycle.discard,
      delete: lifecycle.remove,
      usage: lifecycle.usage,
      "share-app": shareApp,
      "share-changes": () => shareChanges(w.id),
      workspace: menu,
      keys: showKeys,
    };
    void navigate({ to: "/agents/$agentId", params: { agentId: w.id }, replace: true } as never);
    setTimeout(() => {
      open[decision]?.();
      if (decision !== "keys" && !document.querySelector("dialog[open]"))
        notify("Nothing is waiting for that decision any more.", { tone: "info" });
    }, 80);
  }, [decision, changesLoaded, lifecycle, menu, navigate, notify, shareApp, shareChanges, showKeys, w.id]);

  const web = frontendTerm(w, inspection.service);
  const limit = limitPause(w);
  const noRoom = capacityBlocked(w);
  const line = statusLine(w, modelClock);
  const waitingForModel =
    ["running", "starting"].includes(w.status) && Boolean(modelCallStatus(b.live?.modelCall, modelClock));
  const source = b.aiAccess?.source ?? "veltic";
  const connections = usePrefsConnections();
  const connection =
    source === "veltic"
      ? "connected"
      : String((connections[source] as { status?: string } | undefined)?.status ?? "disconnected");
  const role = b.role && b.role.id !== "starter-builder" ? b.role : null;
  const panelTabs: Array<[MobilePanel, string]> = [
    ...(keysTab ? [["keys", "Keys"] as [MobilePanel, string]] : []),
    ["activity", "Chat"],
    ["preview", "Preview"],
    ["files", "Files"],
    ["changes", "Changes"],
    ["terminal", "Terminals"],
  ];
  const tabs: Array<["keys" | "preview" | "files" | "changes", string, "globe" | "file" | "branch" | "key"]> = [
    ...(keysTab ? [["keys", "Keys", "key"] as ["keys", string, "key"]] : []),
    ["preview", "Preview", "globe"],
    ["files", "Files", "file"],
    ["changes", "Changes", "branch"],
  ];
  return (
    <section className="workspace">
      <header className="workspace-top">
        <div className="workspace-title">
          <h1>{w.name}</h1>
          <p>
            <StatePill
              status={b.live?.stopPending || limit || waitingForModel ? "waiting" : w.status}
              label={
                b.live?.stopPending
                  ? "Stop pending"
                  : limit
                    ? limitBadge[limit]
                    : b.live?.cli?.signin
                      ? "Sign-in needed"
                      : waitingForModel
                        ? "Waiting for model"
                        : statusLabel[w.status]
              }
            />
            <span className="sep workspace-model">·</span>
            <span className="workspace-model" title={servedBy ? `Served by ${servedBy} for now` : undefined}>
              {w.model}
              {servedBy ? ` · via ${servedBy}` : ""}
            </span>
            {b.hostName && (
              <>
                <span className="sep">·</span>
                <span className="workspace-host-location">on {b.hostName}</span>
              </>
            )}
            {role && (
              <>
                <span className="sep ro-sep" aria-hidden="true">
                  ·
                </span>
                <button
                  type="button"
                  className="ro-agent-chip"
                  aria-label={`${role.name} role`}
                  onClick={() => openSettings({ scope: "agent", id: w.id, section: "role" })}
                >
                  <Glyph project={{ color: role.color, icon: role.icon, mark: role.name.charAt(0) }} size="small" />
                  <span>{role.name}</span>
                </button>
              </>
            )}
            {task && (
              <>
                <span className="sep">·</span>
                <button
                  className="task-chip"
                  title={`Open ${task.key}`}
                  onClick={() =>
                    void navigate({
                      to: "/projects/$projectId",
                      params: { projectId: w.projectId },
                      search: { task: task.id } as never,
                    })
                  }
                >
                  <span className="mono">{task.key}</span>
                  <span>{task.title}</span>
                </button>
              </>
            )}
            <span className="sep">·</span>
            <button className="pr-source-chip" onClick={() => aiAccess(w.id)}>
              {SOURCES[source]?.name ?? "Unavailable source"}
            </button>
          </p>
        </div>
        <div className="actions" role="group" aria-label="Workspace actions">
          <UsageMeter w={w} onOpen={lifecycle.usage} />
          <LifecycleButton w={w} lifecycle={lifecycle} />
          <button className="button share-changes-button" onClick={() => shareChanges(w.id)}>
            <Icon name="branch" size={13} />
            Share changes
          </button>
          {web && (
            <button
              className={`button${w.status === "running" && b.terminals.some((service) => isFrontend(service) && service.status === "running") ? " primary" : ""}`}
              data-action="share-preview"
              aria-label="Share app"
              onClick={shareApp}
            >
              <Icon name="external" size={13} />
              <span>Share app</span>
            </button>
          )}
          <button
            className="icon-button"
            aria-label="Workspace options"
            title="Usage, stop, discard or delete"
            onClick={menu}
          >
            <Icon name="more" size={15} />
          </button>
        </div>
      </header>
      {(offline || !streamConnected) && (
        <div className="wf-recovery" role="status">
          <span>Connection interrupted. Cloud work can continue; this view may be behind.</span>
          <button className="button small" onClick={reconnect}>
            Reconnect
          </button>
        </div>
      )}
      {/* A coding CLI in live mode signs in inside its workspace, so there's no connection. */}
      {source !== "veltic" && connection !== "connected" && !cliAgent && (
        <div className="pr-attention">
          <span>
            {SOURCES[source]?.name ?? "Unavailable source"} · {CONNECTION_LABELS[connection] ?? "Not connected"}
          </span>
          <button type="button" className="button small" onClick={() => aiAccess(w.id)}>
            Review options
          </button>
        </div>
      )}
      {b.recovery && (
        <div className="wf-recovery" role="status">
          <span>
            {b.recovery === "pending"
              ? "Restoring worker from retained files and app data…"
              : "Worker interrupted. Your files, checkpoints and app data are retained."}
          </span>
          {b.recovery !== "pending" && (
            <button
              className="button small"
              onClick={() => recover.mutate({ workspaceId: w.id, expectedRevision: revisionOf(w.id) })}
            >
              Restore worker
            </button>
          )}
        </div>
      )}
      <nav
        className="mobile-work-tabs"
        role="tablist"
        aria-label="Workspace panels"
        onKeyDown={(e) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
          const i = panelTabs.findIndex(([id]) => id === mobilePanel);
          const next =
            e.key === "Home"
              ? 0
              : e.key === "End"
                ? panelTabs.length - 1
                : (i + (e.key === "ArrowRight" ? 1 : -1) + panelTabs.length) % panelTabs.length;
          e.preventDefault();
          const id = panelTabs[next]![0];
          setKeysOpen(id === "keys");
          setMobilePanel(id === "keys" ? "preview" : id);
          if (id === "preview" || id === "files" || id === "changes") setInspection({ panel: id });
          const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]");
          requestAnimationFrame(() => buttons[next]?.focus());
        }}
      >
        {panelTabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={keysOpen ? id === "keys" : mobilePanel === id}
            onClick={() => {
              setKeysOpen(id === "keys");
              setMobilePanel(id === "keys" ? "preview" : id);
              if (id === "preview" || id === "files" || id === "changes") setInspection({ panel: id });
            }}
          >
            {id === "keys" && <Icon name="key" size={12} />}
            {label}
            {id === "keys" && <span className="keys-count">{missingKeys.length}</span>}
            {(keysOpen ? id === "keys" : mobilePanel === id) && <TabIndicator />}
          </button>
        ))}
      </nav>
      <div
        className={`workspace-grid ${layout.collapsed ? "progress-collapsed" : ""}${layout.chatOnly ? " chat-only" : ""}`}
        style={
          {
            "--progress-width": `${layout.progressWidth}px`,
            "--terminal-height": `${layout.terminalHeight}px`,
          } as React.CSSProperties
        }
        data-mobile-panel={keysOpen ? "preview" : mobilePanel}
        id="workspace-grid"
        ref={grid}
      >
        <aside className="activity-pane conversation-pane" aria-label="Agent conversation">
          <header className="conversation-heading">
            <div>
              <h2>{w.name}</h2>
              <p>{modelLine}</p>
            </div>
            <div className="conversation-tools">
              <span
                className="conversation-private"
                title="Private conversation"
                role="img"
                aria-label="Private conversation"
              >
                <Icon name="lock" size={13} />
              </span>
              <button
                type="button"
                className="icon-button conversation-width"
                aria-pressed={layout.chatOnly}
                aria-label={layout.chatOnly ? "Show the preview beside the chat" : "Full-width chat"}
                title={layout.chatOnly ? "Show the preview beside the chat" : "Full-width chat"}
                onClick={() => update({ chatOnly: !layout.chatOnly, collapsed: false })}
              >
                <Icon name={layout.chatOnly ? "sidebar" : "maximize"} size={14} />
              </button>
            </div>
          </header>
          <div className={`conversation-status ${limit ? "limit" : ""}`} role="status" aria-label="Current work">
            <span className={`dot ${limit ? "failed" : waitingForModel || noRoom ? "waiting" : w.status}`} />
            <span title={line} className={["running", "starting"].includes(w.status) ? "shimmer" : ""}>
              {line}
            </span>
            {noRoom && (
              <button type="button" className="text-button" onClick={capacity}>
                See what's using memory
              </button>
            )}
          </div>
          <Cooperation w={w} peers={peers} />
          <Conversation
            w={w}
            events={offline ? events.data?.slice(0, offline.at) : events.data}
            userId={userId}
            peers={peers}
            composerRef={composer}
          />
          <Composer w={w} events={events.data} inputRef={composer} />
        </aside>
        <Divider axis="progress" layout={layout} update={update} native={native} grid={grid} />
        <div
          className={`workbench ${layout.expanded ? "terminal-expanded" : ""}${keysOpen ? " keys-open" : ""}`}
          id="workbench"
        >
          <section className="inspection">
            <div className="inspection-bar">
              <div
                className="inspection-tabs"
                role="tablist"
                aria-label="Inspect workspace"
                onKeyDown={(e) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
                  const i = tabs.findIndex(([id]) => (keysOpen ? id === "keys" : id === inspection.panel));
                  const next =
                    e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? tabs.length - 1
                        : (i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                  e.preventDefault();
                  const chosen = tabs[next]![0];
                  setKeysOpen(chosen === "keys");
                  if (chosen !== "keys") setInspection({ panel: chosen });
                  const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]");
                  requestAnimationFrame(() => buttons[next]?.focus());
                }}
              >
                {tabs.map(([id, label, icon]) => (
                  <button
                    key={id}
                    role="tab"
                    aria-selected={keysOpen ? id === "keys" : inspection.panel === id}
                    onClick={() => {
                      setKeysOpen(id === "keys");
                      if (id !== "keys") {
                        setInspection({ panel: id });
                        setMobilePanel(id);
                      }
                    }}
                  >
                    {(keysOpen ? id === "keys" : inspection.panel === id) && <TabIndicator />}
                    <Icon name={icon} size={13} />
                    {label}
                    {id === "keys" && <span className="keys-count">{missingKeys.length}</span>}
                    {id === "changes" && <span className="change-count">{changes.length}</span>}
                  </button>
                ))}
              </div>
              <div className="layout-tools">
                <button
                  className="icon-button"
                  aria-label={layout.collapsed ? "Show conversation" : "Hide conversation"}
                  title={layout.collapsed ? "Show conversation" : "Hide conversation"}
                  aria-expanded={!layout.collapsed}
                  onClick={() => update({ collapsed: !layout.collapsed, chatOnly: false })}
                >
                  <Icon name="sidebar" size={14} />
                </button>
                <button
                  className="icon-button"
                  aria-label="Reset workspace layout"
                  title="Reset workspace layout"
                  onClick={() => {
                    reset();
                    notify("Workspace layout reset.");
                  }}
                >
                  <Icon name="refresh" size={13} />
                </button>
              </div>
            </div>
            <div className="inspection-body" id="inspection-body">
              {keysOpen && keysQuestion ? (
                <KeysPanel key={keysQuestion.seq} w={w} question={keysQuestion} onClose={closeKeys} />
              ) : (
                <Inspection
                  w={w}
                  changes={changes}
                  warnings={changesQuery.data?.warnings ?? []}
                  state={inspection}
                  setState={setInspection}
                  closedServices={layout.closedPreviewServices}
                  onCloseService={(id, neighbour) => {
                    update({ closedPreviewServices: [...layout.closedPreviewServices, id] });
                    setInspection({ service: neighbour });
                  }}
                  onOpenService={(id) => {
                    update({ closedPreviewServices: layout.closedPreviewServices.filter((closed) => closed !== id) });
                    setInspection({ service: id });
                  }}
                  missingKeys={missingKeys.length}
                  onKeys={showKeys}
                  onStart={lifecycle.start}
                  onStartWeb={() =>
                    web &&
                    startWeb.mutate({
                      workspaceId: w.id,
                      expectedRevision: revisionOf(w.id),
                      terminalId: web.id,
                      action: "start",
                    })
                  }
                />
              )}
            </div>
          </section>
          <Divider axis="terminal" layout={layout} update={update} native={native} grid={grid} />
          <section className="terminal-pane" aria-label="Workspace terminals" id="terminal-pane">
            <Terminals
              w={w}
              selected={terminal}
              onSelect={setTerminal}
              expanded={layout.expanded}
              onExpand={() => update({ expanded: !layout.expanded })}
            />
          </section>
        </div>
      </div>
      <footer className="workspace-footer" aria-label="Workspace status">
        <span>
          <Icon name="branch" size={11} /> {b.branch}
        </span>
        {native && (
          <span>
            {nativeConnected
              ? w.status === "stopped"
                ? "Native workspace stopped"
                : "Mac with Xcode connected"
              : "Native runtime not connected"}
          </span>
        )}
        <span>Files and app data retained</span>
        <button
          className="if-location-button"
          onClick={() => openSettings({ scope: "agent", id: w.id, section: "runtime" })}
        >
          <Icon name="layers" size={12} />{" "}
          {b.hostName
            ? `on ${b.hostName}`
            : computeTargetOf(b).kind === "host"
              ? "Your machine"
              : computeTargetOf(b).kind === "managed"
                ? computeName(compute)
                : compute?.concepts === false
                  ? "Simulated target, unavailable in live mode"
                  : computeTargetOf(b).kind === "cloud"
                    ? "Your cloud"
                    : "Your machine"}
        </button>
      </footer>
    </section>
  );
}
