import { useMutation, useQuery } from "@tanstack/react-query";
import { IDLE_POLICIES, type CapacityView, type CapacityWorkspace, type Workspace } from "@veltic/shared";
import { useEffect, useId } from "react";
import { idempotencyKey, queryClient, trpc, trpcClient } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { plural, relativeTime, timeUntil } from "../../../lib/format.ts";
import { Icon } from "../../../lib/icons.tsx";
import { useNotify } from "../../../lib/toast.tsx";
import { useOpenSettings } from "../../settings/open.tsx";
import { body, revisionOf, useAgentMutation, useWorkspace } from "../hooks.ts";
import { useStartAgent } from "../open.tsx";
import { mb, runningUsing } from "./capacity-format.ts";
import "./capacity.css";

/* When the instance runner has no room to start a workspace, this dialog shows what holds the
   server's memory and lets the owner choose what to stop. Nothing is stopped automatically: an
   idle-looking workspace may serve an app that testers use through a share link. Other members'
   workspaces appear only as a count and a total (invariant 4). */

export const capacityBlocked = (w: Workspace) => w.status === "stopped" && Boolean(body(w).live?.capacity);

export function useCapacityDialog(id: string) {
  const dialog = useDialog();
  return () =>
    dialog.open({
      title: "Not enough memory to start",
      className: "capacity-dialog",
      body: <CapacityBody id={id} />,
      footer: (
        <button className="button" onClick={dialog.close}>
          Close
        </button>
      ),
    });
}

/* Opens the dialog once for each refused start, so returning to the workspace doesn't nag. */
export function useCapacityPrompt(w: Workspace | undefined) {
  const open = useCapacityDialog(w?.id ?? "");
  const at = w && capacityBlocked(w) ? body(w).live?.capacity?.at : undefined;
  useEffect(() => {
    if (!w || !at) return;
    const key = `veltic.capacity.${w.id}`;
    if (sessionStorage.getItem(key) === at) return;
    sessionStorage.setItem(key, at);
    open();
    // The dialog opens once per refusal time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [w?.id, at]);
}

const ago = (value: string) => {
  const r = relativeTime(value);
  return r === "now" ? "just now" : /(min|h)$/.test(r) ? `${r} ago` : `on ${r}`;
};
const policyLabel = (policy: string) =>
  IDLE_POLICIES[policy] ?? (policy === "keep" ? "Keep running" : `Stop after ${policy} minutes idle`);

function CapacityBody({ id }: { id: string }) {
  const w = useWorkspace(id).data;
  const view = useQuery({ ...trpc.agents.capacity.queryOptions({ workspaceId: id }), refetchInterval: 5000 });
  const dialog = useDialog();
  const start = useAgentMutation("startWorkspace", {
    done: "Starting your workspace…",
    onDone: () => dialog.close(),
  });
  if (!w) return null;
  if (view.isPending) return <p className="meta">Reading this server's memory…</p>;
  if (view.isError || !view.data)
    return (
      <p className="form-error" role="alert">
        Couldn't read what's using memory. Close this and try again.
      </p>
    );
  const data = view.data;
  const blocked = data.blocked;
  const fits = data.server?.admit ?? false;
  return (
    <div className="capacity">
      <p className="capacity-lead">
        {fits ? (
          <>There is room for {w.name} now.</>
        ) : blocked?.reason === "count" ? (
          <>
            {w.name} didn't start: this server already runs its maximum of {data.server?.maxWorkspaces ?? "its"}{" "}
            workspaces. Nothing was lost, and your request is kept.
          </>
        ) : (
          <>
            {w.name} didn't start: this server doesn't have enough free memory for another workspace
            {data.server
              ? ` (it needs about ${mb(data.server.reserveMb)}; ${mb(data.server.shortMb)} more must be freed)`
              : ""}
            . Nothing was lost, and your request is kept.
          </>
        )}
      </p>
      {fits && (
        <button
          className="button primary"
          disabled={start.isPending}
          onClick={() => start.mutate({ workspaceId: id, expectedRevision: revisionOf(id) })}
        >
          <Icon name="play" size={13} />
          Start {w.name}
        </button>
      )}
      <h3 className="menu-group">What's using this server's memory</h3>
      <Memory data={data} />
      <h3 className="menu-group">Your running workspaces</h3>
      {data.mine.length ? (
        <div className="lifecycle-list capacity-rows">
          {data.mine.map((row) => (
            <MineRow key={row.workspaceId} row={row} target={w} />
          ))}
        </div>
      ) : (
        <p className="meta">None of your workspaces is running on this server.</p>
      )}
      <h3 className="menu-group">Other ways forward</h3>
      <Alternatives data={data} w={w} />
    </div>
  );
}

function Memory({ data }: { data: CapacityView }) {
  const server = data.server;
  const yours = data.mine.reduce((sum, w) => sum + (w.usedMb ?? 0), 0);
  if (!server)
    return (
      <p className="meta">
        The runner's memory reading isn't available right now, so only your own running workspaces are listed.
      </p>
    );
  return (
    <dl className="capacity-memory">
      <div>
        <dt>This server</dt>
        <dd>
          {mb(server.availableMb)} free of {mb(server.totalMb)}
        </dd>
      </div>
      <div>
        <dt>Veltic's own services</dt>
        <dd>{server.servicesMb === null ? "Not measured" : mb(server.servicesMb)}</dd>
      </div>
      <div>
        <dt>Your workspaces</dt>
        <dd>{runningUsing(data.mine.length, yours)}</dd>
      </div>
      {data.others.count > 0 && (
        <div>
          <dt>Other members' workspaces</dt>
          <dd>{runningUsing(data.others.count, data.others.usedMb)}</dd>
        </div>
      )}
      <div>
        <dt>Kept free for Veltic</dt>
        <dd>{mb(server.headroomMb)}</dd>
      </div>
    </dl>
  );
}

function MineRow({ row, target }: { row: CapacityWorkspace; target: Workspace }) {
  const policyId = useId();
  const dialog = useDialog();
  const notify = useNotify();
  const stop = useAgentMutation("stop", { done: `Stopping ${row.name}. Files and app data are kept.` });
  const startAfter = useAgentMutation("startAfterStopping", {
    done: `Stopping ${row.name}, then starting ${target.name}.`,
    onDone: () => dialog.close(),
  });
  const policy = useMutation({
    mutationFn: (value: string) =>
      trpcClient.repos.setIdlePolicy.mutate({
        workspaceId: row.workspaceId,
        policy: value,
        expectedRevision: row.policyRevision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: () => {
      notify(`Idle policy saved for ${row.name}.`);
      void queryClient.invalidateQueries({ queryKey: trpc.agents.capacity.queryKey({ workspaceId: target.id }) });
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const facts = [
    row.stopPending
      ? "Stopping now"
      : row.working
        ? "Working now: stopping interrupts its current request"
        : row.idleSince
          ? `Idle, last activity ${ago(row.idleSince)}`
          : "Idle",
    row.appsRunning.length ? `App running: ${row.appsRunning.join(", ")}` : "No app running",
    row.activeLinks
      ? `${plural(row.activeLinks, "active share link")}, last opened ${row.linkOpenedAt ? ago(row.linkOpenedAt) : "not recorded"}`
      : "No active share links",
    row.lastUsedAt ? `You last used it ${ago(row.lastUsedAt)}` : "Your last use not recorded",
    row.usedMb === null ? "Memory use not measured" : `Uses ${mb(row.usedMb)}, frees about ${mb(row.releasesMb)}`,
  ];
  const own = row.stopsAt
    ? `Stops on its own ${timeUntil(row.stopsAt)}`
    : row.idleMinutes
      ? `Stops after ${row.idleMinutes} minutes idle`
      : "Keeps running";
  return (
    <div className="lifecycle-row capacity-row" role="group" aria-label={row.name}>
      <div>
        <strong>
          {row.name} <span className="muted">· {row.projectName}</span>
        </strong>
        <p>{facts.join(" · ")}</p>
        <div className="capacity-idle">
          <span id={policyId}>{own}. When idle:</span>
          <select
            aria-labelledby={policyId}
            value={row.idlePolicy}
            disabled={policy.isPending}
            onChange={(e) => policy.mutate(e.target.value)}
          >
            {[...new Set([...Object.keys(IDLE_POLICIES), row.idlePolicy])].map((value) => (
              <option key={value} value={value}>
                {policyLabel(value)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="capacity-actions">
        <button
          className="button primary capacity-start"
          aria-label={`Stop it and start ${target.name}`}
          title={`Stop it and start ${target.name}`}
          disabled={row.stopPending || startAfter.isPending}
          onClick={() =>
            startAfter.mutate({
              workspaceId: target.id,
              expectedRevision: revisionOf(target.id),
              stop: [{ workspaceId: row.workspaceId, expectedRevision: row.revision }],
            })
          }
        >
          <span>Stop it and start</span>
          <span className="capacity-start-name">{target.name}</span>
        </button>
        <button
          className="button"
          disabled={row.stopPending || stop.isPending}
          onClick={() => stop.mutate({ workspaceId: row.workspaceId, expectedRevision: row.revision })}
        >
          Stop compute only
        </button>
      </div>
    </div>
  );
}

function Alternatives({ data, w }: { data: CapacityView; w: Workspace }) {
  const settings = useOpenSettings();
  const startAgent = useStartAgent();
  const dialog = useDialog();
  const online = data.devices.filter((d) => d.status === "online");
  const short = data.server?.shortMb ?? data.blocked?.shortMb ?? 0;
  return (
    <ul className="capacity-ways">
      {data.others.count > 0 && (
        <li>
          Other members' workspaces also use this server. Only they can stop them; ask the instance operator if this
          keeps happening.
        </li>
      )}
      {data.hostsEnabled && online.length > 0 && (
        <li>
          Run a new agent on {online.map((d) => d.name).join(" or ")}, your own computer: choose it under Where should
          this run?{" "}
          <button
            className="text-button"
            onClick={() => {
              dialog.close();
              startAgent({ projectId: w.projectId, prompt: body(w).firstPrompt });
            }}
          >
            Start an agent there
          </button>
        </li>
      )}
      {data.hostsEnabled && online.length === 0 && (
        <li>
          {data.devices.length
            ? `Your paired ${data.devices.length === 1 ? "computer is" : "computers are"} offline. Open Veltic Host on one to run agents there.`
            : "Add your own machine: pair a computer with Veltic Host and run agents on it instead of this server."}{" "}
          <button className="text-button" onClick={() => settings({ scope: "organization", section: "compute" })}>
            Open Compute
          </button>
        </li>
      )}
      {data.operator && !data.server ? (
        <li>
          You operate this server. Its runner isn't reporting memory right now; check that it is connected.{" "}
          <button className="text-button" onClick={() => settings({ scope: "organization", section: "instance" })}>
            Open Instance
          </button>
        </li>
      ) : data.operator && data.server ? (
        <li>
          You operate this server.{" "}
          {data.server.reason === "count" ? (
            <>
              Raise <code>RUNNER_MAX_WORKSPACES</code> (now {data.server.maxWorkspaces}) in{" "}
              <code>/opt/veltic/.env</code> if memory allows, then restart the runner.{" "}
            </>
          ) : data.server.reason === "budget" ? (
            <>
              The <code>RUNNER_MEMORY_MB</code> budget ({mb(data.server.budgetMb)}) is what's short; raise it in{" "}
              <code>/opt/veltic/.env</code> only if the server has the memory, then restart the runner.{" "}
            </>
          ) : (
            <>
              Add at least {mb(Math.max(short, 256))} of memory to this server, or, if your agents stay light, lower{" "}
              <code>SANDBOX_RESERVE_MB</code> (now {mb(data.server.reserveMb)}) in <code>/opt/veltic/.env</code> and
              restart the runner.{" "}
            </>
          )}
          <button className="text-button" onClick={() => settings({ scope: "organization", section: "instance" })}>
            Open Instance
          </button>
        </li>
      ) : (
        <li>Ask the instance operator to add memory to this server.</li>
      )}
    </ul>
  );
}
