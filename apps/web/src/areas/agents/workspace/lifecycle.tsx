import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
/* cleanup area */
import { SOURCES, computeTargetOf, type AgentEvent, type Workspace } from "@veltic/shared";
import { LimitInput } from "../../../lib/limit-input.tsx";
import { queryClient, trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { StatePill } from "../../../lib/ui.tsx";
import { useBoardDialog } from "../../board/shared.tsx";
import { useShareChangesDialog } from "../../board/share.tsx";
import { useShareChanges } from "../../board/open.tsx";
import { useIdlePolicy } from "../../repos/open.tsx";
import { useOpenSettings } from "../../settings/open.tsx";
import { useAiAccess } from "../start/ai-access.tsx";
import { body, isFrontend, revisionOf, useEvents, useAgentMutation, useChanges, useWorkspace } from "../hooks.ts";
import { money, usageLevel, usageOf } from "../util.ts";
import { limitBadge, limitPause } from "../limit-state.ts";
import { useCatchUp } from "./continuity.tsx";
import { useDelegation } from "./delegation.tsx";
import type { WorkspaceNav } from "./nav.ts";
import { useWorkflowDialogs } from "./workflow.tsx";

/* Usage, limits and the Workspace menu, where pausing, stopping compute, discarding work and
   deleting stay separate operations that say what is retained (mockups-mvp/lifecycle.js). */

/* Workspace compute and storage (environment.js envCost), as the server computes them: a live
   sandbox at its provider's list prices where one is published, a scripted one at
   illustrative rates. */
function useComputeCost(w: Workspace) {
  const estimate = useQuery(trpc.repos.idlePolicy.queryOptions({ workspaceId: w.id })).data;
  const external = computeTargetOf(body(w)).kind !== "managed";
  return {
    hourly: estimate?.hourly ?? 0,
    storage: estimate?.storage ?? 0,
    external,
    simulated: estimate?.simulated ?? body(w).engine !== "live",
    placement: estimate?.placement ?? "",
    harness: estimate?.harness ?? null,
  };
}
const tokenCount = (n: number) => Math.round(n).toLocaleString("en-US");

export function UsageMeter({ w, onOpen }: { w: Workspace; onOpen: () => void }) {
  const u = usageOf(body(w));
  const pct = Math.min(100, Math.round((u.total / u.limit) * 100));
  return (
    <button
      className={`usage-meter ${usageLevel(body(w))}`}
      aria-label={`Usage ${money(u.total)} of ${money(u.limit)} limit`}
      title="Model and compute usage"
      onClick={onOpen}
    >
      <span className="usage-bar" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="usage-text">
        {money(u.total)}
        <span className="muted"> / {money(u.limit)}</span>
      </span>
    </button>
  );
}

function UsageBody({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  return w ? <UsageDetails w={w} id={id} /> : null;
}

function UsageDetails({ w, id }: { w: Workspace; id: string }) {
  const idlePolicy = useIdlePolicy();
  const dialog = useDialog();
  const notify = useNotify();
  const setLimit = useAgentMutation("setLimit", { onDone: () => dialog.close() });
  const b = body(w);
  const u = usageOf(b);
  const level = usageLevel(b);
  const shortfall = limitPause(w) === "shortfall";
  const source = SOURCES[b.aiAccess?.source ?? "veltic"];
  const cost = useComputeCost(w);
  return (
    <>
      <div className="pr-note">
        AI source: {source?.name ?? "Unavailable source"} · {source?.billing ?? "No longer offered"}. Recorded dollars
        below are Veltic usage.
        {b.aiAccess?.source && b.aiAccess.source !== "veltic"
          ? " External provider usage is separate; exact allowance is unavailable."
          : ""}
      </div>
      <div className="usage-summary">
        <div>
          <strong>{money(u.total)}</strong>
          <span>
            of {money(u.limit)} limit for {w.name}
          </span>
        </div>
        <StatePill
          status={level || shortfall ? "waiting" : "running"}
          label={
            level === "limit"
              ? limitBadge.reached
              : shortfall
                ? limitBadge.shortfall
                : level === "warn"
                  ? "Near limit"
                  : "Within limit"
          }
        />
      </div>
      <div className="usage-rows" aria-label="Usage breakdown">
        <div className="usage-row">
          <span>
            <Icon name="sparkles" size={13} />
            Model calls · {w.model}
          </span>
          <span>{money(u.model)}</span>
        </div>
        {cost.harness && (
          <div className="usage-row">
            <span>
              <Icon name="sparkles" size={13} />
              Tokens the CLI reported · its plan pays
            </span>
            <span>{tokenCount(cost.harness.input + cost.harness.output)}</span>
          </div>
        )}
        <div className="usage-row">
          <span>
            <Icon name="cpu" size={13} />
            Recorded compute · historical charges
          </span>
          <span>{money(u.compute)}</span>
        </div>
        <div className="usage-row">
          <span>
            <Icon name="database" size={13} />
            Files and app data · retained
          </span>
          <span>
            {cost.external
              ? "On your target · external cost unknown"
              : cost.simulated
                ? `${money(cost.storage)}/month illustrative`
                : cost.placement === "fly"
                  ? `${money(cost.storage)}/month at Fly list prices`
                  : "Cost not measured here"}
          </span>
        </div>
      </div>
      <form
        id="limit-form"
        onSubmit={(e) => {
          e.preventDefault();
          const limit = Number(new FormData(e.currentTarget).get("limit"));
          if (!limit) return;
          const wasLimit = w.status === "paused" && b.pauseReason === "limit";
          setLimit.mutate(
            { workspaceId: id, expectedRevision: revisionOf(id), limit },
            {
              onSuccess: (after) =>
                notify(
                  after.status === "paused" && body(after).pauseReason === "limit" && !wasLimit
                    ? `Limit set to ${money(limit)}. Usage already exceeds it, so the agent is paused.`
                    : wasLimit && after.status !== "paused"
                      ? `Limit raised to ${money(limit)}. Agent resumed.`
                      : `Spending limit set to ${money(limit)}.`,
                ),
            },
          );
        }}
      >
        <label className="field">
          <span>Spending limit</span>
          <LimitInput defaultValue={u.limit} />
        </label>
        <p className="meta">
          The agent pauses when the limit is reached. App processes keep running until you stop the workspace.
        </p>
      </form>
      <p className="meta">
        Veltic AI and hosting are metered separately from your provider subscriptions and API accounts.
      </p>
      <p className="env-usage-note">
        <span>
          {cost.simulated
            ? `Illustrative workspace compute: ${money(cost.hourly)}/hour.`
            : cost.placement === "fly"
              ? `Sandbox compute: ${money(cost.hourly)}/hour at Fly list prices.`
              : "Sandbox compute cost is not measured here."}
          {cost.external ? " Your host/cloud costs are not measured here." : ""}
        </span>{" "}
        <button type="button" className="button small ghost" onClick={() => idlePolicy(id)}>
          Idle policy
        </button>
      </p>
    </>
  );
}

/* Rendered in the dialog, outside the router: its actions come from the workspace screen. */
function MenuBody({ id, nav, lifecycle }: { id: string; nav: WorkspaceNav; lifecycle: Lifecycle }) {
  const w = useWorkspace(id).data;
  const changes = useChanges(id, w?.updatedAt).data?.changes ?? [];
  const grants = useQuery(trpc.agents.previewGrants.queryOptions({ workspaceId: id })).data ?? [];
  const workflow = useWorkflowDialogs(id);
  const catchUp = useCatchUp(nav);
  const delegation = useDelegation();
  const aiAccess = useAiAccess();
  const shareChanges = useShareChanges();
  const handoff = useShareChangesDialog();
  const openSettings = useOpenSettings();
  const idlePolicy = useIdlePolicy();
  if (!w) return null;
  const stopped = w.status === "stopped";
  const u = usageOf(body(w));
  const pinned = grants.filter((g) => g.mode === "pinned" && liveGrant(g)).length;
  return (
    <>
      <div className="lifecycle-list" data-grouped="true">
        <h3 className="menu-group">Work</h3>
        <div className="lifecycle-row">
          <div>
            <strong>Pick up your work</strong>
            <p>Recent changes, saved decisions and one useful next action.</p>
          </div>
          <button type="button" className="button small" onClick={() => catchUp(id)}>
            Catch up
          </button>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Context and checkpoints</strong>
            <p>Private context for the next instruction, and restore points for code and app data.</p>
          </div>
          <div className="wf-actions">
            <button className="button small" onClick={workflow.context}>
              Context
            </button>
            <button className="button small" onClick={workflow.history}>
              Checkpoints
            </button>
          </div>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Instructions</strong>
            <p>Rules from your organization, project, repositories and you. See exactly what this agent receives.</p>
          </div>
          <button className="button small" onClick={() => openSettings({ scope: "agent", id, section: "context" })}>
            View
          </button>
        </div>
        <div className="lifecycle-row mobile-only">
          <div>
            <strong>Share changes for review</strong>
            <p>Publish selected files as a snapshot on a project task.</p>
          </div>
          <button className="button" disabled={!changes.length} onClick={() => shareChanges(id)}>
            Share…
          </button>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Hand off to a teammate</strong>
            <p>Share selected files and a summary so they can start their own agent.</p>
          </div>
          <button className="button small" disabled={!changes.length} onClick={() => handoff(id, true)}>
            Hand off to a teammate…
          </button>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Usage and AI access</strong>
            <p>
              {money(u.total)} of {money(u.limit)} limit · {w.model}
            </p>
          </div>
          <div className="wf-actions">
            <button type="button" className="button small" onClick={() => aiAccess(id)}>
              AI access &amp; billing
            </button>
            <button className="button small" onClick={lifecycle.usage}>
              Details
            </button>
          </div>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Schedule and triggers</strong>
            <p>Run this agent on a schedule or when something happens, with a limit per run.</p>
          </div>
          <button
            className="button"
            aria-label="Set up schedule and triggers"
            onClick={() => openSettings({ scope: "agent", id, section: "automations" })}
          >
            Set up
          </button>
        </div>
        <h3 className="menu-group">Workspace settings</h3>
        <div className="lifecycle-row">
          <div>
            <strong>Environment</strong>
            <p>App setup, ongoing compute and idle policy.</p>
          </div>
          <button type="button" className="button " onClick={() => idlePolicy(id)}>
            Settings
          </button>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Delegation &amp; context</strong>
            <p>Your connected agents in this project, the handoffs between them and each one&apos;s model use.</p>
          </div>
          <button type="button" className="button small" onClick={() => delegation(id)}>
            Open delegation
          </button>
        </div>
        <h3 className="menu-group">Stop, discard or delete</h3>
        <div className="lifecycle-row">
          <div>
            <strong>{stopped ? "Start workspace" : "Stop workspace"}</strong>
            <p>
              {stopped
                ? "Restores compute for the agent and its app processes. Files, changes and app data are already retained."
                : "Stops the agent and every app process. Files, working changes and app data stay retained. No workspace compute cost while stopped."}
            </p>
          </div>
          {stopped ? (
            <button className="button primary" onClick={lifecycle.start}>
              Start
            </button>
          ) : (
            <button className="button" disabled={w.status === "starting"} onClick={lifecycle.stop}>
              Stop
            </button>
          )}
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Discard working changes</strong>
            <p>
              Resets {changes.length} changed {changes.length === 1 ? "file" : "files"} to project main. Snapshots
              already shared on tasks are unaffected.
            </p>
          </div>
          <button className="button" disabled={!changes.length} onClick={lifecycle.discard}>
            Discard…
          </button>
        </div>
        <div className="lifecycle-row">
          <div>
            <strong>Delete workspace</strong>
            <p>
              Removes this workspace, its terminals, unshared changes and app data, and revokes its app links. Shared
              and merged snapshots stay on their tasks.
            </p>
          </div>
          <button className="button danger" onClick={lifecycle.remove}>
            Delete…
          </button>
        </div>
      </div>
      {pinned > 0 && (
        <div className="notice">
          {pinned} kept tester version{pinned === 1 ? "" : "s"} continue on simulated hosting when this workspace stops.
          Revoke those links in Share app to end them.
        </div>
      )}
      <p className="meta">Pausing the agent is separate: it stops new model calls and nothing else.</p>
    </>
  );
}

function DiscardBody({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const changes = useChanges(id, w?.updatedAt).data?.changes ?? [];
  return (
    <>
      <p>
        {changes.length} changed {changes.length === 1 ? "file" : "files"} will be reset to project main. A checkpoint
        preserves this attempt so you can restore it later. Snapshots you already shared stay on their tasks.
      </p>
      <ul className="plain-list">
        {changes.map((c) => (
          <li key={`${c.repo}/${c.file}`}>
            <Icon name="file" size={12} />
            <span>
              {c.repo} / {c.file}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function useLifecycle(id: string, nav?: WorkspaceNav) {
  const dialog = useBoardDialog();
  const notify = useNotify();
  const navigate = useNavigate();
  const w = useWorkspace(id).data;
  const changes = useChanges(id, w?.updatedAt).data?.changes ?? [];
  const grants = useQuery(trpc.agents.previewGrants.queryOptions({ workspaceId: id })).data ?? [];
  const pause = useAgentMutation("pause", { done: "Agent paused. Web and API processes are still running." });
  const resume = useAgentMutation("resume", { done: "Agent resumed." });
  const stop = useAgentMutation("stop", {
    done: "Workspace stopped. Files and app data are retained; no compute is running.",
    onDone: () => dialog.close(),
  });
  const start = useAgentMutation("startWorkspace", { done: "Restoring your workspace…", onDone: () => dialog.close() });
  const discard = useAgentMutation("discard", {
    done: "Working changes discarded. Files match project main.",
    onDone: () => dialog.close(),
  });
  const remove = useAgentMutation("delete", {
    onDone: (result) => {
      dialog.close();
      void navigate({ to: "/projects/$projectId/agents", params: { projectId: result.projectId } });
    },
  });

  const usage = () =>
    dialog.open({
      title: "Usage and spending limit",
      body: <UsageBody id={id} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Close
          </button>
          <button className="button primary" type="submit" form="limit-form">
            Update limit
          </button>
        </>
      ),
    });

  const menu = () =>
    dialog.open({
      title: "Workspace",
      body: <MenuBody id={id} nav={nav ?? noNav} lifecycle={api} />,
      footer: (
        <button className="button primary" onClick={dialog.close}>
          Done
        </button>
      ),
    });

  const confirmDiscard = () => {
    if (!changes.length) return;
    dialog.open({
      title: "Discard working changes?",
      body: <DiscardBody id={id} />,
      footer: (
        <>
          <button className="button" onClick={dialog.close} autoFocus>
            Keep changes
          </button>
          <button
            className="button danger"
            onClick={() => discard.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
          >
            Discard {changes.length} {changes.length === 1 ? "file" : "files"}
          </button>
        </>
      ),
    });
  };

  const confirmDelete = () => {
    if (!w) return;
    const links = grants.filter(liveGrant).length;
    dialog.open({
      title: `Delete ${w.name}?`,
      body: (
        <p>
          <strong>{w.name}</strong> and its terminals, unshared changes and app data will be removed.
          {links ? ` ${links} active app ${links === 1 ? "link" : "links"} will stop working.` : ""} Snapshots already
          shared or merged stay on their tasks. This cannot be undone.
        </p>
      ),
      footer: (
        <>
          <button className="button" onClick={dialog.close} autoFocus>
            Keep workspace
          </button>
          <button
            className="button danger"
            onClick={() => remove.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
          >
            Delete workspace
          </button>
        </>
      ),
    });
  };

  const pauseOrResume = () => {
    const current = queryWorkspace(id);
    if (!current || current.status === "stopped" || current.status === "starting" || current.status === "done") return;
    if (current.status === "paused") {
      const u = usageOf(body(current));
      if (u.total >= u.limit) {
        usage();
        notify("Raise the spending limit to resume this agent.", { tone: "warn" });
        return;
      }
      resume.mutate({ workspaceId: id, expectedRevision: revisionOf(id) });
    } else pause.mutate({ workspaceId: id, expectedRevision: revisionOf(id) });
  };

  const api = {
    usage,
    menu,
    discard: confirmDiscard,
    remove: confirmDelete,
    stop: () => stop.mutate({ workspaceId: id, expectedRevision: revisionOf(id) }),
    start: () => start.mutate({ workspaceId: id, expectedRevision: revisionOf(id) }),
    pauseOrResume,
    pending: pause.isPending || resume.isPending || stop.isPending || start.isPending,
  };
  return api;
}
type Lifecycle = ReturnType<typeof useLifecycle>;

const liveGrant = (g: { revokedAt: string | null; expiresAt: string }) =>
  !g.revokedAt && new Date(g.expiresAt).getTime() > Date.now();
const queryWorkspace = (id: string) => queryClient.getQueryData(trpc.agents.get.queryKey({ workspaceId: id }));
const noNav: WorkspaceNav = {
  show: () => undefined,
  usage: () => undefined,
  checks: () => undefined,
  history: () => undefined,
  aiAccess: () => undefined,
  startWorkspace: () => undefined,
  reconnect: () => undefined,
  recover: () => undefined,
};

export function queuedAtLimit(w: Workspace, events: AgentEvent[] | undefined) {
  const blocked = events?.findLast((event) => event.data.workspaceStartBlocked);
  if (w.status !== "stopped" || blocked?.data.action !== "limit") return false;
  return !blocked.text.includes("The spending limit has been reached.") || usageLevel(body(w)) === "limit";
}

/* The header's lifecycle control: Start workspace, Starting…, Raise limit, or Pause/Resume. */
export function LifecycleButton({ w, lifecycle }: { w: Workspace; lifecycle: ReturnType<typeof useLifecycle> }) {
  const events = useEvents(w.id).data;
  const limitQueued = queuedAtLimit(w, events);
  if (body(w).live?.stopPending)
    return (
      <button className="button ghost" disabled>
        Stopping workspace…
      </button>
    );
  if (w.status === "done") return null;
  if (limitQueued)
    return (
      <button className="button primary" onClick={lifecycle.usage}>
        <Icon name="alert" size={13} />
        Raise limit
      </button>
    );
  if (w.status === "stopped")
    return (
      <button className="button primary" onClick={lifecycle.start}>
        <Icon name="play" size={13} />
        Start workspace
      </button>
    );
  if (w.status === "starting")
    return (
      <button className="button ghost" disabled>
        <Icon name="clock" size={13} />
        Starting…
      </button>
    );
  if (w.status === "paused" && body(w).pauseReason === "limit")
    return (
      <button className="button" onClick={lifecycle.usage}>
        <Icon name="alert" size={13} />
        Raise limit
      </button>
    );
  const paused = w.status === "paused";
  return (
    <button
      className="button ghost"
      data-action="pause"
      aria-label={paused ? "Resume agent" : "Pause agent"}
      disabled={lifecycle.pending || w.status === "failed"}
      onClick={lifecycle.pauseOrResume}
    >
      <Icon name={paused ? "play" : "pause"} size={13} />
      <span>{paused ? "Resume agent" : "Pause agent"}</span>
    </button>
  );
}
export const hasFrontend = (w: Workspace) => body(w).terminals.some(isFrontend);
