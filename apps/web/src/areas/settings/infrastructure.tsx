import { useQuery } from "@tanstack/react-query";
import { isolationLabel, type InfrastructureView, type Target } from "@veltic/shared";
import { useState } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { IF_KINDS, IfNotice, added, computeStatusLabel, openChooser, openOwnServer, openRepair } from "./compute.tsx";
import { computeLine, computeName, useComputeProfile, useInfrastructure } from "./compute-data.ts";
import { call, errorMessage, useAgentSettings, useOrg, useTargets } from "./data.ts";
import { openInstallHost } from "./host-compute.tsx";
import { openSettingsAt } from "./nav.ts";
import { StField, StRow } from "./parts.tsx";
import { go } from "./routing.ts";
import { signal, type DialogApiLike } from "./signal.ts";

/* Infrastructure, from the server's real configuration: this instance's control plane, the
   built-in sandboxes and their runner health, your paired devices and your own workspaces by
   placement. Everything is content-free and limited to your own resources (invariant 4).
   Simulated cloud and server targets appear only in mock mode. Nothing here powers off or
   deletes a host. */
interface Context {
  projectId?: string | undefined;
  agentId?: string | undefined;
}
const context = signal<Context>({});
const short = (t: Pick<Target, "status">) =>
  t.status === "online" ? "Online" : t.status === "revoked" ? "Revoked" : "Offline";
const deviceState = { online: "Online", offline: "Offline", paused: "Hosting paused", revoked: "Removed" } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "Not yet connected");

function TargetOptions({ targets }: { targets: Target[] }) {
  return (
    <>
      {targets.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
          {t.status === "online" ? "" : ` · ${t.status === "revoked" ? "Revoked" : "Offline"}`}
        </option>
      ))}
    </>
  );
}

function DataLocations({ view, execution }: { view: InfrastructureView; execution: string }) {
  const service = view.controlPlane.name;
  const managed = view.compute.operator === "veltic";
  const rows: Array<[string, string]> = [
    ["Project records, published Git and saved conversations", service],
    ["Working files and application databases", execution],
    [
      "Backups",
      managed
        ? "Workspace backups managed by Veltic"
        : "Workspace backups on this installation; back up its database and data volume separately",
    ],
    ["Preview access", `App services on ${execution}; access authorized through ${service}`],
    ["Phone and notifications", `Phone connects to ${service} over HTTPS. Optional notifications use push services.`],
    [
      "Model requests",
      "Your selected AI provider receives the context you authorize, independently of workspace location",
    ],
  ];
  return (
    <details className="if-details">
      <summary>Data locations</summary>
      <dl className="if-facts">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="meta">
        The operator of this installation, and of any device you pair, can access data stored there. Self-hosting Veltic
        does not make remote model inference local.
      </p>
    </details>
  );
}

function Runner({ view }: { view: InfrastructureView }) {
  const runner = view.runner;
  if (!runner) return null;
  return (
    <dl className="if-facts" aria-label="Runner health">
      <div>
        <dt>Runner</dt>
        <dd>{computeStatusLabel(view.compute)}</dd>
      </div>
      <div>
        <dt>Last seen</dt>
        <dd>{when(runner.lastSeenAt)}</dd>
      </div>
      <div>
        <dt>Isolation</dt>
        <dd>{isolationLabel(runner.isolation)}</dd>
      </div>
      {view.controlPlane.operator && (
        <>
          <div>
            <dt>Workspaces on the runner</dt>
            <dd>{runner.workspaceCount ?? "Not reported"}</dd>
          </div>
          <div>
            <dt>Sandbox image</dt>
            <dd>{runner.sandboxImageDigest ? <code>{runner.sandboxImageDigest}</code> : "Not reported"}</dd>
          </div>
        </>
      )}
    </dl>
  );
}

function PlacementForm({ ctx, view }: { ctx: Context; view: InfrastructureView }) {
  const projects = useProjects().data ?? [];
  const me = useMe().data;
  const targets = (useTargets().data ?? []).filter(added);
  const agent = useAgentSettings(ctx.agentId).data;
  const project = projects.find((p) => p.id === (agent?.projectId ?? ctx.projectId));
  const notify = useNotify();
  const defaults = (me?.prefs.targetDefaults ?? {}) as Record<string, string>;
  const projectDefault = project ? (defaults[project.id] ?? "managed") : "managed";
  const [choice, setChoice] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const selected = choice ?? (agent ? agent.target : projectDefault);
  const current = targets.find((t) => t.id === (agent ? agent.target : projectDefault));
  const provenance = current && (
    <p className="if-provenance">
      {current.name} · {IF_KINDS[current.kind]} · {current.location}
    </p>
  );
  /* Without simulated targets the only placements are the built-in sandboxes and your
     devices, chosen when starting an agent. */
  if (!view.compute.concepts)
    return (
      <p className="meta">
        {agent
          ? `This workspace runs on ${agent.target === "managed" ? view.compute.name : "a paired device"}.`
          : `New agents run on ${view.compute.name} unless you choose one of your paired devices when starting them.`}
      </p>
    );
  if (agent)
    return (
      <>
        <form
          id="if-agent-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (agent.status !== "stopped" || !confirmed) return;
            const target = targets.find((t) => t.id === selected);
            if (target?.status !== "online")
              return notify("The destination must be online before moving the workspace.", { tone: "warn" });
            try {
              await call("moveAgentTarget", {
                workspaceId: agent.id,
                targetId: selected,
                expectedRevision: agent.revision,
              });
              setChoice(null);
              notify("Workspace location saved. Start it when ready.");
            } catch (error) {
              notify(errorMessage(error), { tone: "warn" });
            }
          }}
        >
          <StField label="Run this workspace on">
            <select name="target" value={selected} onChange={(e) => setChoice(e.target.value)}>
              <TargetOptions targets={targets} />
            </select>
          </StField>
          <p className="meta">Captured for this private workspace. Changing project defaults does not move it.</p>
          {agent.status !== "stopped" ? (
            <p className="if-warning">
              Stop this workspace before moving its retained files and app data. Your physical machine stays on.
            </p>
          ) : (
            <label className="check-option">
              <input
                type="checkbox"
                name="confirmed"
                required
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>
                Move retained files and app data
                <small>Preview services will restart on the destination. The current checkpoint is retained.</small>
              </span>
            </label>
          )}
          <button className="button" type="submit" disabled={agent.status !== "stopped"}>
            Move workspace
          </button>
        </form>
        {provenance}
      </>
    );
  if (project)
    return (
      <>
        <form
          id="if-project-form"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await call("setTargetDefault", { projectId: project.id, targetId: selected });
              setChoice(null);
              notify("Your execution default is saved. Existing workspaces stay where they are.");
            } catch (error) {
              notify(errorMessage(error), { tone: "warn" });
            }
          }}
        >
          <StField label="Your default for new agents">
            <select name="target" value={selected} onChange={(e) => setChoice(e.target.value)}>
              <TargetOptions targets={targets} />
            </select>
          </StField>
          <p className="meta">
            Applies to your next agents in {project.name}. Teammates choose their own targets; existing workspaces keep
            theirs.
          </p>
          <button className="button" type="submit">
            Save execution default
          </button>
        </form>
        {provenance}
      </>
    );
  return <p className="meta">Choose where an agent runs when you start it, or set a default in project settings.</p>;
}

function ConceptTargets() {
  const targets = (useTargets().data ?? []).filter((t) => t.kind !== "managed" && added(t));
  const dialog = useDialog();
  return (
    <section className="if-section">
      <div className="if-section-heading">
        <div>
          <h3>Simulated targets</h3>
          <p>Mock-mode cloud and server concepts</p>
        </div>
        <button type="button" className="button small" onClick={() => openChooser(dialog)}>
          Add target
        </button>
      </div>
      {targets.length ? (
        <div className="if-targets" aria-label="Execution targets">
          {targets.map((t) => (
            <div key={t.id} className="if-target-row">
              <div>
                <strong>{t.name}</strong>
                <p>
                  {IF_KINDS[t.kind]} · {t.location}
                </p>
                <small>Private to you · simulated connection</small>
              </div>
              <span className={`if-state ${t.status}`}>{short(t)}</span>
              <button
                type="button"
                className="button small ghost"
                aria-label={`Details for ${t.name}`}
                onClick={() => openTargetDetails(dialog, t.id)}
              >
                Details
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="meta">No simulated targets.</p>
      )}
      <IfNotice />
    </section>
  );
}

function InfrastructureBody() {
  const ctx = context.use();
  const org = useOrg().data;
  const projects = useProjects().data ?? [];
  const agent = useAgentSettings(ctx.agentId).data;
  const project = projects.find((p) => p.id === (agent?.projectId ?? ctx.projectId));
  const infrastructure = useInfrastructure();
  const dialog = useDialog();
  if (infrastructure.isPending)
    return (
      <p className="meta" role="status">
        Loading infrastructure…
      </p>
    );
  if (infrastructure.error)
    return (
      <p className="form-error" role="alert">
        {errorMessage(infrastructure.error)}
      </p>
    );
  const view = infrastructure.data;
  const { controlPlane, compute, hosts } = view;
  const execution =
    agent && agent.target !== "managed"
      ? (view.placement.find((p) => p.id === agent.target)?.name ?? "Your device")
      : compute.name;
  return (
    <>
      <div className="if-overview">
        <span>{agent?.name ?? project?.name ?? org?.name}</span>
        <span>{agent || project ? "Your execution settings" : "This instance"}</span>
      </div>
      <section className="if-section" aria-labelledby="if-control-h">
        <div className="if-section-heading">
          <div>
            <h3 id="if-control-h">Where Veltic lives</h3>
            <p>
              {controlPlane.name} · {controlPlane.detail}
            </p>
          </div>
          {controlPlane.operator && (
            <button
              type="button"
              className="button small"
              onClick={() => openSettingsAt({ scope: "organization", section: "instance" })}
            >
              Instance
            </button>
          )}
        </div>
        <p className="meta">
          Version {controlPlane.version}. Project records, Git and saved history live on this installation; where code
          runs is separate.
        </p>
      </section>
      <section className="if-section" aria-labelledby="if-runs-h">
        <h3 id="if-runs-h">Where your code runs</h3>
        <PlacementForm ctx={ctx} view={view} />
      </section>
      <section className="if-section" aria-labelledby="if-builtin-h">
        <div className="if-section-heading">
          <div>
            <h3 id="if-builtin-h">{compute.name}</h3>
            <p>{compute.operatorLabel}</p>
          </div>
          <span className={`if-state ${["configured", "connected"].includes(compute.status) ? "online" : "offline"}`}>
            {computeStatusLabel(compute)}
          </span>
        </div>
        <dl className="if-facts">
          <div>
            <dt>Where</dt>
            <dd>{compute.location}</dd>
          </div>
          <div>
            <dt>Cost</dt>
            <dd>
              {compute.cost.label} · {compute.cost.note}
            </dd>
          </div>
          <div>
            <dt>Isolation</dt>
            <dd>{compute.mode === "mock" ? "Simulated, nothing runs" : isolationLabel(compute.isolation)}</dd>
          </div>
        </dl>
        <Runner view={view} />
      </section>
      <section className="if-section" aria-labelledby="if-devices-h">
        <div className="if-section-heading">
          <div>
            <h3 id="if-devices-h">Your devices</h3>
            <p>
              {hosts.enabled
                ? "Veltic Host devices paired to your account"
                : "Devices aren't enabled on this instance."}
            </p>
          </div>
          {hosts.enabled && (
            <button type="button" className="button small" onClick={() => openInstallHost(dialog)}>
              Install Veltic Host
            </button>
          )}
        </div>
        {hosts.devices.length ? (
          <div className="if-targets" aria-label="Your devices">
            {hosts.devices.map((device) => (
              <div key={device.id} className="if-target-row">
                <div>
                  <strong>{device.name}</strong>
                  <p>{isolationLabel(device.isolation ?? "none")}</p>
                  <small>Private to you · no Veltic compute charge</small>
                </div>
                <span className={`if-state ${device.status === "paused" ? "offline" : device.status}`}>
                  {deviceState[device.status]}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="meta">No paired devices.</p>
        )}
      </section>
      <section className="if-section" aria-labelledby="if-placement-h">
        <h3 id="if-placement-h">Your workspaces by placement</h3>
        <dl className="if-facts" aria-label="Your workspaces by placement">
          {view.placement.map((place) => (
            <div key={`${place.kind}:${place.id}`}>
              <dt>{place.name}</dt>
              <dd>
                {place.total} {place.total === 1 ? "workspace" : "workspaces"}
                {place.running ? ` · ${place.running} running` : ""}
              </dd>
            </div>
          ))}
        </dl>
        <p className="meta">Only your own workspaces are counted. Teammates' placements stay private to them.</p>
      </section>
      {compute.concepts && <ConceptTargets />}
      <DataLocations view={view} execution={execution} />
      <details className="if-details">
        <summary>AI accounts and subscriptions are separate</summary>
        <p>
          The execution target hosts files, app services and the coding tool. Choose the AI account and billing source
          separately. A connected machine does not provide an AI subscription.
        </p>
      </details>
      <button type="button" className="link-button" onClick={() => openOwnServer(dialog)}>
        How to run Veltic on your own server
      </button>
    </>
  );
}
export function openInfrastructure(dialog: DialogApiLike, ctx: Context = context.get()) {
  context.set(ctx);
  dialog.open({
    title: "Infrastructure",
    className: "if-dialog",
    body: <InfrastructureBody key={`${ctx.projectId}:${ctx.agentId}`} />,
    footer: (
      <button className="button primary" onClick={dialog.close}>
        Done
      </button>
    ),
  });
}

/* ---------- Execution target ---------- */
function TargetBody({ id }: { id: string }) {
  const targets = useQuery(trpc.settings.listTargets.queryOptions({})).data ?? [];
  const compute = useComputeProfile().data;
  const target = targets.find((t) => t.id === id);
  const dialog = useDialog();
  const notify = useNotify();
  if (!target) return <p className="meta">This target is not available to you.</p>;
  const builtIn = target.kind === "managed";
  const act = async (action: "offline" | "reconnect") => {
    try {
      await call("updateTarget", { targetId: target.id, action, expectedRevision: target.revision });
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <>
      <div className="if-overview">
        <strong>{target.name}</strong>
        <span className={`if-state ${target.status}`}>
          {builtIn && compute ? computeStatusLabel(compute) : short(target)}
        </span>
      </div>
      <p className="if-intro">{builtIn ? computeLine(compute) : `${IF_KINDS[target.kind]} · ${target.location}`}</p>
      <dl className="if-facts">
        <div>
          <dt>Access</dt>
          <dd>
            {builtIn
              ? "Organization members, each in private workspaces"
              : target.mine
                ? "Only you"
                : "Organization members"}
          </dd>
        </div>
        <div>
          <dt>Infrastructure billing</dt>
          <dd>{builtIn ? (compute ? `${compute.cost.label} · ${compute.cost.note}` : "Checking…") : "Simulated"}</dd>
        </div>
        <div>
          <dt>{builtIn ? "Operated by" : "Connection"}</dt>
          <dd>
            {builtIn
              ? (compute?.operatorLabel ?? "Checking…")
              : target.status === "online"
                ? "Demo heartbeat received now"
                : target.status === "revoked"
                  ? "Pairing revoked; enrollment required"
                  : "Unreachable; execution state is unconfirmed"}
          </dd>
        </div>
      </dl>
      <h3>Capabilities</h3>
      <ul className="if-capabilities">
        {target.capabilities.map((c) => (
          <li key={c}>
            <Icon name="check" size={13} />
            {c}
          </li>
        ))}
      </ul>
      <p className="meta">Native device builds are not connected. No host shutdown or deletion permission.</p>
      <div className="if-section">
        <h3>Your workspaces here</h3>
        {target.workspaces.length ? (
          target.workspaces.map((w) => (
            <a
              key={w.id}
              className="if-agent-link"
              href={`/agents/${w.id}`}
              onClick={(e) => {
                e.preventDefault();
                dialog.close();
                go(`/agents/${w.id}`);
              }}
            >
              {w.name}
              <span>{w.status === "failed" && target.status !== "online" ? "Connection needed" : w.status}</span>
            </a>
          ))
        ) : (
          <p className="meta">No workspaces assigned. Select this target when starting an agent.</p>
        )}
      </div>
      {!builtIn && (
        <>
          <details className="if-details" open>
            <summary>Explore connection recovery</summary>
            <p>
              Connection loss never confirms that the host has stopped. Reconnect and restart the workspace explicitly.
              Local files and app data remain in the demo.
            </p>
            <div className="if-actions">
              {target.status === "online" ? (
                <button type="button" className="button" onClick={() => void act("offline")}>
                  Simulate connection loss
                </button>
              ) : target.status === "offline" ? (
                <button type="button" className="button primary" onClick={() => void act("reconnect")}>
                  Reconnect target
                </button>
              ) : (
                <button type="button" className="button" onClick={() => openRepair(dialog, target)}>
                  Pair target again
                </button>
              )}
              {target.status !== "revoked" && (
                <button type="button" className="button danger" onClick={() => openRevoke(dialog, target)}>
                  Revoke connection…
                </button>
              )}
            </div>
          </details>
          <IfNotice />
        </>
      )}
    </>
  );
}
export function openTargetDetails(dialog: DialogApiLike, id: string) {
  dialog.open({
    title: "Execution target",
    className: "if-dialog",
    body: <TargetBody id={id} />,
    footer: (
      <button type="button" className="button" onClick={() => openInfrastructure(dialog)}>
        Back
      </button>
    ),
  });
}
function RevokeButton({ target }: { target: Target }) {
  const dialog = useDialog();
  const notify = useNotify();
  return (
    <button
      type="button"
      className="button danger"
      onClick={async () => {
        try {
          await call("updateTarget", { targetId: target.id, action: "revoke", expectedRevision: target.revision });
          openTargetDetails(dialog, target.id);
        } catch (error) {
          notify(errorMessage(error), { tone: "warn" });
        }
      }}
    >
      Revoke connection
    </button>
  );
}
function openRevoke(dialog: DialogApiLike, target: Target) {
  dialog.open({
    title: "Revoke execution connection",
    className: "if-dialog",
    body: (
      <>
        <p>
          Disconnect <strong>{target.name}</strong> from Veltic. New commands and previews will be unavailable until you
          pair it again.
        </p>
        <p className="if-warning">
          This does not stop or delete the machine, its files or app data. Work already running there may continue.
        </p>
        <IfNotice />
      </>
    ),
    footer: (
      <>
        <button type="button" className="button" autoFocus onClick={() => openTargetDetails(dialog, target.id)}>
          Keep connection
        </button>
        <RevokeButton target={target} />
      </>
    ),
  });
}

/* The Infrastructure row under some settings forms (infrastructure.js ifDialog). */
export function InfrastructureRow({ projectId, agentId }: Context) {
  const dialog = useDialog();
  const me = useMe().data;
  const targets = useTargets().data ?? [];
  const compute = useComputeProfile().data;
  const agent = useAgentSettings(agentId).data;
  const targetId = agent
    ? agent.target
    : projectId
      ? (((me?.prefs.targetDefaults ?? {}) as Record<string, string>)[projectId] ?? "managed")
      : null;
  const target = targetId ? targets.find((t) => t.id === targetId) : undefined;
  return (
    <div className="if-settings-link">
      <StRow
        title="Infrastructure"
        description={
          target
            ? `${target.kind === "managed" ? computeName(compute) : target.name} · ${target.kind === "managed" ? target.location : IF_KINDS[target.kind]}`
            : "This server, your devices and where your workspaces run."
        }
        action={
          <button
            type="button"
            className="button small"
            onClick={() => openInfrastructure(dialog, { projectId, agentId })}
          >
            Manage infrastructure
          </button>
        }
      />
    </div>
  );
}
