import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { idlePolicy, type WorkspaceEstimate } from "@veltic/shared";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { StatePill } from "../../lib/ui.tsx";
import { stale } from "./data.ts";
import { IdleSetting } from "./idle-field.tsx";
import type { RepoActions } from "./open.tsx";

/* Your usage and a workspace's idle policy (mockups-mvp/environment.js envAccountDialog and
   envPolicyDialog). Only your own workspaces; the server computes every figure. In live mode
   a live workspace shows what the gateway metered, the tokens an official CLI reported (its
   plan pays, so no dollars) and its sandbox's placement, priced only where the provider
   publishes a rate; scripted workspaces are marked simulated and left out of the totals. In
   mock mode every figure is illustrative. */
const tokens = (n: number) => Math.round(n).toLocaleString("en-US");
const PLACEMENT: Record<string, string> = {
  fly: "Fly Machine",
  docker: "Local Docker",
  runner: "Self-hosted runner",
  host: "Veltic Host",
  none: "No sandbox yet",
  scripted: "Scripted demo",
};

function workspaceSpend(w: WorkspaceEstimate, live: boolean) {
  if (!live) return `${money(w.recorded)} illustrative`;
  if (w.simulated) return `${money(w.recorded)} simulated, not counted`;
  if (w.unmetered) return "Official CLI · no usage reported";
  if (w.harness) return `${tokens(w.harness.input + w.harness.output)} tokens reported · your plan pays`;
  return `${money(w.model)} metered model spend`;
}

function workspaceCompute(w: WorkspaceEstimate, live: boolean) {
  if (w.external) return "retained on your target; external compute/storage costs unknown";
  if (!live || w.simulated) return `${w.storageGB} GB in workspace storage`;
  if (w.placement === "fly") return `${w.storageGB} GB · Fly list prices`;
  return `${PLACEMENT[w.placement] ?? w.placement} · cost not measured here`;
}

export function UsageBody({ actions }: { actions: RepoActions }) {
  const usage = useQuery(trpc.repos.usage.queryOptions({})).data;
  const dialog = useDialog();
  if (!usage) return null;
  const live = usage.mode === "live";
  const reported = usage.harness.input + usage.harness.output;
  return (
    <>
      <p>Your usage across {usage.projectCount} projects. Private workspace details are visible only to you.</p>
      <div className="usage-rows">
        <div className="usage-row">
          <span>{live ? "Metered model spend" : "Illustrative model + compute usage"}</span>
          <strong data-testid="usage-total">{money(usage.total)}</strong>
        </div>
        {live && reported > 0 && (
          <div className="usage-row">
            <span>Tokens official CLIs reported · paid by your own plans</span>
            <strong>{tokens(reported)}</strong>
          </div>
        )}
        <div className="usage-row">
          <span>{live ? "Running sandboxes at provider list prices" : "Current illustrative compute"}</span>
          <strong>{money(usage.hourly)}/hour</strong>
        </div>
        <div className="usage-row">
          <span>{live ? "Same rate over 24 hours" : "Illustrative compute over 24 hours"}</span>
          <strong>{money(usage.hourly * 24)}</strong>
        </div>
        <div className="usage-row">
          <span>{live ? "Sandbox storage at provider list prices" : "Illustrative retained storage"}</span>
          <strong>{money(usage.storage)}/month</strong>
        </div>
        {usage.external > 0 && (
          <div className="usage-row">
            <span>
              External infrastructure · {usage.external} {usage.external === 1 ? "workspace" : "workspaces"}
            </span>
            <span>Not measured here</span>
          </div>
        )}
        {live && usage.simulated > 0 && (
          <div className="usage-row">
            <span>Scripted demo agents · simulated, not counted</span>
            <span>{money(usage.simulated)}</span>
          </div>
        )}
      </div>
      <p className="meta">
        Hosted project records, Git/history storage and backups are separate from workspace storage and not itemized
        here.
      </p>
      <div className="env-cost-list" role="list" aria-label="Your infrastructure estimates">
        {usage.workspaces.length ? (
          usage.workspaces.map((w) => (
            <div key={w.workspaceId} className="env-cost-row" role="listitem">
              <div>
                <a
                  href={`/agents/${w.workspaceId}`}
                  onClick={(e) => {
                    e.preventDefault();
                    dialog.close();
                    actions.nav.agent(w.workspaceId);
                  }}
                >
                  {w.name}
                </a>
                <small>
                  {w.projectName} · {w.source}
                </small>
                <small>{workspaceSpend(w, live)}</small>
                <small>{workspaceCompute(w, live)}</small>
              </div>
              <span>
                {money(w.hourly)}/hr<small>{live && !w.simulated ? (PLACEMENT[w.placement] ?? w.placement) : "Veltic"}</small>
              </span>
              <button
                type="button"
                className="button small ghost"
                aria-label={`Idle policy for ${w.name}`}
                onClick={() => actions.idlePolicy(w.workspaceId)}
              >
                Idle policy
              </button>
            </div>
          ))
        ) : (
          <p>No private workspaces yet.</p>
        )}
      </div>
      <p className="meta">
        {live
          ? "Not an invoice: paid Veltic billing isn't connected. Model spend is what the gateway metered at provider list prices; compute is priced only where the provider publishes a rate, and past sandbox run time isn't recorded. Provider bills and hardware costs remain separate."
          : "Mock mode: illustrative demo rates, not a pricing offer or bill. No Veltic runner charge does not mean your machine or cloud account is free; provider bills and hardware costs remain separate."}
      </p>
    </>
  );
}

/* The policy being edited, saved as one value: a preset, custom minutes or always on. */
function PolicyForm({
  estimate,
  saving,
  onSave,
  children,
}: {
  estimate: WorkspaceEstimate;
  saving: boolean;
  onSave: (policy: WorkspaceEstimate["policy"]) => void;
  children: React.ReactNode;
}) {
  const [policy, setPolicy] = useState(estimate.policy);
  return (
    <form
      id="env-policy-form"
      onSubmit={(e) => {
        e.preventDefault();
        const parsed = idlePolicy.safeParse(policy);
        if (parsed.success && !saving) onSave(parsed.data);
      }}
    >
      <IdleSetting value={policy} onChange={setPolicy} runningHourly={estimate.runningHourly} />
      {children}
      <button className="button" type="submit">
        Save idle policy
      </button>
    </form>
  );
}

export function IdlePolicyBody({ workspaceId, actions }: { workspaceId: string; actions: RepoActions }) {
  const queryClient = useQueryClient();
  const notify = useNotify();
  const dialog = useDialog();
  const key = trpc.repos.idlePolicy.queryKey({ workspaceId });
  const estimate = useQuery(trpc.repos.idlePolicy.queryOptions({ workspaceId })).data;
  const settle = (next: WorkspaceEstimate) => {
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: trpc.repos.usage.queryKey() });
  };
  const save = useMutation({
    mutationFn: (v: { current: WorkspaceEstimate; policy: WorkspaceEstimate["policy"] }) =>
      trpcClient.repos.setIdlePolicy.mutate({
        workspaceId,
        policy: v.policy,
        expectedRevision: v.current.policyRevision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (next) => {
      settle(next);
      notify("Idle policy saved.");
    },
    onError: (error) => {
      if (stale(error)) void queryClient.invalidateQueries({ queryKey: key });
      notify(
        stale(error)
          ? "This idle policy changed in another tab. It now shows the latest."
          : "That didn’t save. Try again.",
        { tone: "warn" },
      );
    },
  });
  /* Live workspaces stop for real after their idle time; mock mode can apply the policy now. */
  const live = useMe().data?.runtime?.mode === "live";
  const simulate = useMutation({
    mutationFn: () => trpcClient.repos.simulateIdle.mutate({ workspaceId, idempotencyKey: idempotencyKey() }),
    onSuccess: (next) => {
      settle(next);
      void queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() });
    },
    onError: () => notify("The simulation didn’t run. Try again.", { tone: "warn" }),
  });
  if (!estimate) return null;
  return (
    <>
      <div className="env-dialog-context">
        <strong>{estimate.name}</strong>
        <StatePill status={estimate.status} />
      </div>
      <p className="meta">Execution target: {estimate.source}</p>
      <div className="usage-rows">
        <div className="usage-row">
          <span>Veltic workspace compute</span>
          <span>
            {money(estimate.hourly)}/hour · {money(estimate.daily)}/24 hours
          </span>
        </div>
        <div className="usage-row">
          <span>Files and app data retained</span>
          <span>
            {estimate.storageGB} GB · {estimate.external ? "on your target" : `${money(estimate.storage)}/month`}
          </span>
        </div>
        {estimate.external && (
          <div className="usage-row">
            <span>External compute and storage</span>
            <span>Cost not measured here</span>
          </div>
        )}
      </div>
      {estimate.external ? (
        <p className="meta">
          No Veltic compute or workspace-storage charge for this target. Your cloud bill, hardware and local storage
          costs remain your responsibility. Hosted Veltic services and kept tester versions are separate.
        </p>
      ) : (
        <p className="meta">
          Managed execution and workspace-storage rates apply independently of where the Veltic service is installed.
        </p>
      )}
      <PolicyForm
        key={estimate.policyRevision}
        estimate={estimate}
        saving={save.isPending}
        onSave={(policy) => save.mutate({ current: estimate, policy })}
      >
        <p className="meta">
          Idle means no agent activity, no page loads in the preview and no terminal commands; a working or starting
          agent is never stopped. Stopping keeps files and app data, and live preview links are offline until the
          workspace starts again.
          {estimate.external
            ? " The host stays on; cloud resources can keep costing even after its workspace containers stop."
            : ""}
        </p>
      </PolicyForm>
      <div className="env-simulation">
        {!live && (
          <>
            <p className="meta">Try the policy without waiting. The simulation uses the saved setting.</p>
            <button
              type="button"
              className="button small"
              disabled={simulate.isPending}
              onClick={() => simulate.mutate()}
            >
              Simulate idle timeout
            </button>
          </>
        )}
        {live && estimate.status === "stopped" && (
          <p className="meta">Compute is stopped. Files and app data are retained.</p>
        )}
        {estimate.status === "stopped" && (
          <button
            type="button"
            className="button small"
            onClick={() => {
              dialog.close();
              actions.nav.agent(workspaceId);
            }}
          >
            Restart workspace
          </button>
        )}
        <p role="status" id="env-idle-result">
          {estimate.idleResult}
        </p>
      </div>
    </>
  );
}
