import { useQuery } from "@tanstack/react-query";
import {
  CM_FLY_REGIONS,
  CM_FLY_SIZES,
  CM_HETZNER_LOCATIONS,
  CM_HETZNER_TYPES,
  CM_PROVIDERS,
  CM_SAMPLE_TOKENS,
  isolationLabel,
  type BuiltInCompute,
  type ComputeKind,
  type ComputeProvider,
  type Target,
} from "@veltic/shared";
import { useEffect } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { computeLine, computeName, useComputeProfile } from "./compute-data.ts";
import { call, errorMessage, useOrg, useTargets } from "./data.ts";
import { HostComputeDevices, openInstallHost, useHostConnection } from "./host-compute.tsx";
import { useInstanceAccess } from "./instance-data.ts";
import { openSettingsAt } from "./nav.ts";
import { StField, useExpired } from "./parts.tsx";
import { openTargetDetails } from "./infrastructure.tsx";
import { signal, type DialogApiLike } from "./signal.ts";

/* Compute: this server's built-in sandboxes as they are really configured, your Veltic Host
   devices, and how to bring your own server. Cloud and server connection flows are simulated
   concepts that exist only in mock mode. */
export const kindInfo = (
  kind: ComputeKind,
  compute: BuiltInCompute | undefined,
): { name: string; icon: IconName; copy: string } =>
  kind === "managed"
    ? { name: computeName(compute), icon: "globe", copy: compute ? compute.operatorLabel : "This server's sandboxes" }
    : kind === "cloud"
      ? { name: "Your cloud", icon: "building", copy: "Simulated Fly.io or Hetzner connection (mock mode only)" }
      : { name: "Your machine", icon: "monitor", copy: "A device you pair with Veltic Host" };
export const IF_KINDS: Record<ComputeKind, string> = {
  managed: "Built in",
  cloud: "Your cloud (simulated)",
  machine: "Your machine (simulated)",
};
export const IfNotice = () => (
  <p className="if-demo">
    Cloud and server connect flows are concepts. Nothing is installed or contacted through them.
  </p>
);
export const providerIcon = (t: Pick<Target, "kind" | "provider">): IconName =>
  t.kind === "managed"
    ? "globe"
    : ((CM_PROVIDERS[t.provider as ComputeProvider]?.icon as IconName | undefined) ??
      (t.kind === "cloud" ? "building" : "monitor"));
export const stateLabel = (t: Pick<Target, "status">) =>
  t.status === "online" ? "Online" : t.status === "revoked" ? "Revoked" : "Offline · state unconfirmed";
export function targetLine(t: Target) {
  if (t.kind === "managed") return `${t.location} · ${t.rate}`;
  if (!t.labels) return `${IF_KINDS[t.kind]} · ${t.location}`;
  return [t.labels.os, t.labels.arch, t.labels.gpu || "no GPU", t.rate].filter(Boolean).join(" · ");
}
export const added = (t: Target) => ["online", "offline", "revoked"].includes(t.status);

const RESTART_RUNNER = "cd /opt/veltic && sudo docker compose restart runner";
const INSTALL_COMMANDS = [
  "curl -fsSL https://raw.githubusercontent.com/veltic-dev/veltic/v0.1.0/install.sh -o /tmp/veltic-install.sh",
  "sudo bash /tmp/veltic-install.sh --domain veltic.example.com --email you@example.com --version v0.1.0",
];

export const computeStatusLabel = (compute: BuiltInCompute) =>
  ({
    configured: compute.mode === "mock" ? "Simulated" : "Configured",
    connected: "Connected",
    offline: "Runner offline",
    not_configured: "Runner not enrolled",
    revoked: "Runner revoked",
  })[compute.status];
const computeState = (compute: BuiltInCompute) =>
  ["configured", "connected"].includes(compute.status) ? "online" : "offline";

/* This server's built-in execution target, from the server's real configuration. */
export function BuiltInComputeCard({ allowed }: { allowed: boolean }) {
  const compute = useComputeProfile();
  const dialog = useDialog();
  if (compute.isPending)
    return (
      <p className="st-help" role="status">
        Checking this server's compute…
      </p>
    );
  if (compute.error)
    return (
      <p className="form-error" role="alert">
        {errorMessage(compute.error)}
      </p>
    );
  const c = compute.data;
  return (
    <section className="cm-mine cm-builtin" aria-labelledby="cm-builtin-h" data-driver={c.driver}>
      <header>
        <div>
          <h3 id="cm-builtin-h">{c.name}</h3>
          <p className="st-help">{c.operatorLabel}</p>
        </div>
        <span className={`if-state ${computeState(c)}`}>{computeStatusLabel(c)}</span>
      </header>
      <dl className="if-facts cm-builtin-facts">
        <div>
          <dt>Where</dt>
          <dd>{c.location}</dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd>
            {c.cost.label}
            <small>{c.cost.note}</small>
          </dd>
        </div>
        <div>
          <dt>Isolation</dt>
          <dd>{c.mode === "mock" ? "Simulated, nothing runs" : isolationLabel(c.isolation)}</dd>
        </div>
      </dl>
      {c.driver === "runner" && <RunnerEnrollment compute={c} />}
      {!allowed && <p className="st-help">Turned off for new agents in this organization.</p>}
      {c.mode === "mock" && (
        <p className="st-help">
          Mock mode simulates agent work. Set MODEL_MODE=live with a sandbox driver to run real workspaces.
        </p>
      )}
      <button type="button" className="link-button" onClick={() => openOwnServer(dialog)}>
        How to run Veltic on your own server
      </button>
    </section>
  );
}

function RunnerEnrollment({ compute }: { compute: BuiltInCompute }) {
  const access = useInstanceAccess();
  const operator = Boolean(access.data?.operator);
  return (
    <div className="cm-runner">
      <p className="st-help">
        {compute.status === "connected"
          ? "The runner is enrolled and connected. Every member's workspaces run here, each in its own container."
          : compute.status === "offline"
            ? "The runner is enrolled but not connected. Workspaces wait until it reconnects."
            : compute.status === "revoked"
              ? "The runner's enrollment was revoked or rotated. Restart it to enroll again."
              : "No runner enrollment is configured on this server."}
      </p>
      {operator ? (
        <>
          <p className="st-help">
            Enrollment stays on the shared runner volume and is never shown in the browser. After revoking or rotating
            it in Organization → Instance, restart the runner on the server:
          </p>
          <Command text={RESTART_RUNNER} label="runner restart command" />
          <button
            type="button"
            className="button small"
            onClick={() => openSettingsAt({ scope: "organization", section: "instance" })}
          >
            Open Instance
          </button>
        </>
      ) : (
        <p className="st-help">This server's administrator manages the runner.</p>
      )}
    </div>
  );
}

function OwnServer() {
  const compute = useComputeProfile().data;
  return (
    <div className="cm-flow" id="cm-own-server">
      <p className="if-intro">
        A server you control runs its own Veltic installation, with a Docker runner that executes workspaces in
        containers. Runners attach to the installation on the same server; they can&apos;t yet join another Veltic
        instance.
      </p>
      <ol className="cm-steps">
        <li>
          <strong>Prepare a Linux server and a domain</strong>
          <p>
            Ubuntu 22.04+ or Debian 12+, 2 vCPU and 4 GB RAM or more, with DNS for your domain and{" "}
            <code>*.preview</code> under it pointing at the server.
          </p>
        </li>
        <li>
          <strong>Download, inspect and run the installer</strong>
          {INSTALL_COMMANDS.map((text, i) => (
            <Command key={text} text={text} label={i ? "install command" : "download command"} />
          ))}
          <p className="st-help">
            Replace the domain and email. The installer needs the published v0.1.0 release images. SELF_HOST.md in the
            Veltic repository covers verification, backups and gVisor isolation.
          </p>
        </li>
        <li>
          <strong>Finish setup</strong>
          <p>
            Read the one-time setup code with <code>sudo docker compose logs veltic | grep -m1 setup</code>, then open{" "}
            <code>/setup</code> on your domain. The runner enrolls itself from the shared enrollment volume.
          </p>
        </li>
      </ol>
      <p className="st-help">
        Self-hosted compute has no Veltic charge. Model usage is billed by the provider you configure.
        {compute?.driver === "runner" ? " This server already runs that way." : ""}
      </p>
    </div>
  );
}
export function openOwnServer(dialog: DialogApiLike) {
  dialog.open({
    title: "Run Veltic on your own server",
    body: <OwnServer />,
    footer: (
      <button type="button" className="button" onClick={dialog.close}>
        Done
      </button>
    ),
  });
}

export function ComputeFields({
  allowed,
  owner,
  orgName,
  onChange,
  onDetails,
}: {
  allowed: ComputeKind[];
  owner: boolean;
  orgName: string;
  onChange: (next: ComputeKind[]) => void;
  onDetails: (targetId: string) => void;
}) {
  const targets = useTargets().data ?? [];
  const compute = useComputeProfile().data;
  const dialog = useDialog();
  const concepts = compute?.concepts ?? false;
  const mine = concepts ? targets.filter((t) => t.mine && added(t)) : [];
  const kinds = (["managed", "cloud", "machine"] as const).filter((kind) => kind !== "cloud" || concepts);
  return (
    <>
      <p className="st-intro">
        Where your agents can run. Workspaces keep the same experience on every target; only where code executes
        changes.
      </p>
      <fieldset className="cm-policy" disabled={!owner}>
        <legend>Allowed in {orgName}</legend>
        {kinds.map((kind) => {
          const k = kindInfo(kind, compute);
          return (
            <label key={kind} className="cm-policy-option">
              <input
                type="checkbox"
                name={`allow-${kind}`}
                checked={allowed.includes(kind)}
                onChange={(e) => onChange(e.target.checked ? [...allowed, kind] : allowed.filter((x) => x !== kind))}
              />
              <span className="cm-kind-mark" aria-hidden="true">
                <Icon name={k.icon} size={14} />
              </span>
              <span>
                <strong>{k.name}</strong>
                <small>{k.copy}</small>
              </span>
            </label>
          );
        })}
        <p className="st-help">
          {owner
            ? "Turning a kind off hides it when starting agents. Existing workspaces keep their target."
            : "The organization owner sets which kinds are allowed."}
        </p>
      </fieldset>
      <BuiltInComputeCard allowed={allowed.includes("managed")} />
      <HostComputeDevices allowed={allowed.includes("machine")} />
      {concepts && (
        <section className="cm-mine" aria-labelledby="cm-mine-h">
          <header>
            <div>
              <h3 id="cm-mine-h">Cloud and server concepts</h3>
              <p className="st-help">
                <Icon name="lock" size={11} /> Private to you. Simulated in mock mode; unavailable in live mode.
              </p>
            </div>
            <button type="button" className="button small" onClick={() => openChooser(dialog)}>
              <Icon name="plus" size={13} />
              Connect compute
            </button>
          </header>
          {mine.length ? (
            <ul className="cm-targets">
              {mine.map((t) => (
                <li key={t.id}>
                  <span className="cm-kind-mark" aria-hidden="true">
                    <Icon name={providerIcon(t)} size={14} />
                  </span>
                  <div>
                    <strong>{t.name}</strong>
                    <small>Concept target</small>
                    <small>{targetLine(t)}</small>
                  </div>
                  <span className={`if-state ${t.status}`}>{stateLabel(t)}</span>
                  <button
                    type="button"
                    className="button small ghost"
                    aria-label={`Details for ${t.name}`}
                    onClick={() => onDetails(t.id)}
                  >
                    Details
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="cm-empty">
              <p>
                Explore the planned cloud and server connection flows. These targets simulate their checks and state.
              </p>
              <div className="cm-empty-options">
                {(Object.entries(CM_PROVIDERS) as Array<[ComputeProvider, (typeof CM_PROVIDERS)[ComputeProvider]]>)
                  .filter(([id]) => id !== "laptop")
                  .map(([id, p]) => (
                    <button
                      key={id}
                      type="button"
                      className="cm-empty-option"
                      disabled={!allowed.includes(p.kind as ComputeKind)}
                      onClick={() => startFlow(dialog, id)}
                    >
                      <Icon name={p.icon as IconName} size={14} />
                      <span>{p.name}</span>
                    </button>
                  ))}
              </div>
            </div>
          )}
        </section>
      )}
      {!concepts && (
        <div className="cm-own">
          <button type="button" className="button small" onClick={() => openChooser(dialog)}>
            <Icon name="plus" size={13} />
            Add your own machine
          </button>
        </div>
      )}
      <p className="st-help">
        Veltic never powers off your device. Offline devices keep their workspace folders, and work waits until they
        reconnect.
      </p>
    </>
  );
}

/* ---------- Connect compute ---------- */
function Chooser() {
  const org = useOrg().data;
  const compute = useComputeProfile().data;
  const hosts = useHostConnection().data;
  const dialog = useDialog();
  const allowed = org?.compute.allowed ?? ["managed", "cloud", "machine"];
  const concepts = compute?.concepts ?? false;
  const machine = allowed.includes("machine");
  return (
    <>
      <p className="if-intro">
        Pair a device you use with Veltic Host, or run Veltic and its runner on a server you control.
        {concepts ? " In mock mode you can also explore the simulated cloud and server flows." : ""}
      </p>
      <section className="cm-choose">
        <h3>Your machine</h3>
        <button type="button" className="cm-choice" disabled={!machine} onClick={() => openInstallHost(dialog)}>
          <span className="cm-kind-mark" aria-hidden="true">
            <Icon name="monitor" size={16} />
          </span>
          <span>
            <strong>Install Veltic Host</strong>
            <small>
              {!machine
                ? `Not allowed in ${org?.name}`
                : hosts?.enabled === false
                  ? "Devices aren't enabled on this instance"
                  : "Pair your Mac, Windows PC or Linux machine · runs as you, without a sandbox"}
            </small>
          </span>
          <Icon name="chevronR" size={14} />
        </button>
        <button type="button" className="cm-choice" onClick={() => openOwnServer(dialog)}>
          <span className="cm-kind-mark" aria-hidden="true">
            <Icon name="terminal" size={16} />
          </span>
          <span>
            <strong>Run Veltic on your own server</strong>
            <small>Self-hosted installation with a Docker runner · no Veltic charge</small>
          </span>
          <Icon name="chevronR" size={14} />
        </button>
      </section>
      {concepts && (
        <>
          {(["cloud", "machine"] as const).map((kind) => (
            <section key={kind} className="cm-choose">
              <h3>{kind === "cloud" ? "Cloud concepts" : "Server concepts"}</h3>
              {(Object.entries(CM_PROVIDERS) as Array<[ComputeProvider, (typeof CM_PROVIDERS)[ComputeProvider]]>)
                .filter(([id, p]) => p.kind === kind && id !== "laptop")
                .map(([id, p]) => (
                  <button
                    key={id}
                    type="button"
                    className="cm-choice"
                    disabled={!allowed.includes(kind)}
                    onClick={() => startFlow(dialog, id)}
                  >
                    <span className="cm-kind-mark" aria-hidden="true">
                      <Icon name={p.icon as IconName} size={16} />
                    </span>
                    <span>
                      <strong>{p.name}</strong>
                      <small>{allowed.includes(kind) ? `Concept · ${p.blurb}` : `Not allowed in ${org?.name}`}</small>
                    </span>
                    <Icon name="chevronR" size={14} />
                  </button>
                ))}
            </section>
          ))}
          <button type="button" className="cm-choice cm-choice-other" onClick={() => openManualAdd(dialog)}>
            <span className="cm-kind-mark" aria-hidden="true">
              <Icon name="puzzle" size={16} />
            </span>
            <span>
              <strong>Another machine or cloud concept</strong>
              <small>Explore manual runner pairing</small>
            </span>
            <Icon name="chevronR" size={14} />
          </button>
          <IfNotice />
        </>
      )}
      {compute && (
        <p className="st-help">
          Built in: {computeName(compute)} · {computeLine(compute)}
        </p>
      )}
    </>
  );
}
export function openChooser(dialog: DialogApiLike) {
  flow.set(null);
  dialog.open({
    title: "Connect compute",
    body: <Chooser />,
    footer: (
      <button className="button" onClick={dialog.close}>
        Cancel
      </button>
    ),
  });
}

interface Flow {
  provider: ComputeProvider;
  code: string;
  expiresAt: number;
  values: { region: string; size: string; location: string; type: string; forget: boolean };
  token: string;
  tokenShown: boolean;
  targetId: string | null;
  name: string;
}
const flow = signal<Flow | null>(null);
const patchFlow = (patch: Partial<Flow>) => {
  const current = flow.get();
  if (current) flow.set({ ...current, ...patch });
};
function code() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const part = () => Array.from({ length: 4 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
  return `VLT-${part()}-${part()}`;
}
export function startFlow(dialog: DialogApiLike, provider: ComputeProvider) {
  if (provider === "laptop") return openInstallHost(dialog);
  flow.set({
    provider,
    code: code(),
    expiresAt: Date.now() + 15 * 60_000,
    values: { region: "fra", size: "shared-cpu-2x", location: "fsn1", type: "cx22", forget: true },
    token: "",
    tokenShown: false,
    targetId: null,
    name: "",
  });
  dialog.open({
    title: CM_PROVIDERS[provider].title,
    body: <FlowBody />,
    footer: <FlowFooter />,
  });
}
function useFlowTarget(targetId: string | null) {
  const targets = useQuery({
    ...trpc.settings.listTargets.queryOptions({}),
  });
  return targetId ? targets.data?.find((t) => t.id === targetId) : undefined;
}
function Command({ text, label }: { text: string; label: string }) {
  const notify = useNotify();
  return (
    <div className="cm-command">
      <code>{text}</code>
      <button
        type="button"
        className="icon-button"
        aria-label={`Copy ${label}`}
        title="Copy"
        onClick={() =>
          navigator.clipboard?.writeText(text).then(
            () => notify("Copied."),
            () => notify("Couldn’t copy. Select the command and copy it.", { tone: "warn" }),
          ) ?? notify("Couldn’t copy. Select the command and copy it.", { tone: "warn" })
        }
      >
        <Icon name="copy" size={14} />
      </button>
    </div>
  );
}
export function Checklist({ checks }: { checks: Target["checks"] }) {
  return (
    <ol className="cm-checklist" id="cm-checklist" aria-label="Connection checks">
      {checks.map((c) => (
        <li key={c.label} className={`is-${c.state}`}>
          <span className="cm-check-icon" aria-hidden="true">
            {c.state === "done" ? (
              <Icon name="check" size={12} />
            ) : c.state === "warn" ? (
              <Icon name="alert" size={12} />
            ) : null}
          </span>
          <div>
            <strong>{c.label}</strong>
            {c.detail && c.state !== "waiting" && <small>{c.detail}</small>}
          </div>
          <span className="sr-only">
            {c.state === "done"
              ? "done"
              : c.state === "active"
                ? "in progress"
                : c.state === "warn"
                  ? "needs attention"
                  : "waiting"}
          </span>
        </li>
      ))}
    </ol>
  );
}
function TokenField({ f }: { f: Flow }) {
  return (
    <label className="field cm-token">
      <span>{f.provider === "fly" ? "Fly.io organization token" : "Hetzner project API token"}</span>
      <div className="cm-token-row">
        <input
          id="cm-token"
          type={f.tokenShown ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          value={f.token}
          placeholder={f.provider === "fly" ? "FlyV1 …" : "Paste a token"}
          aria-describedby="cm-token-help"
          onChange={(e) => patchFlow({ token: e.target.value })}
        />
        <button
          type="button"
          className="button small"
          onClick={() => {
            patchFlow({ token: CM_SAMPLE_TOKENS[f.provider] ?? "", tokenShown: true });
            document.getElementById("cm-token")?.focus();
          }}
        >
          Use sample token
        </button>
      </div>
      <small id="cm-token-help" className="meta">
        This prototype accepts only the sample token. Never paste a real token here. In Veltic, the token stays with the
        provisioner and never reaches a workspace.
      </small>
    </label>
  );
}
function CodeMeta({ f }: { f: Flow }) {
  const expired = useExpired(f.expiresAt);
  return (
    <p className="cm-code-meta">
      {expired ? (
        <>
          <Icon name="alert" size={12} />
          This code expired.{" "}
          <button
            type="button"
            className="link-button"
            onClick={() => patchFlow({ code: code(), expiresAt: Date.now() + 15 * 60_000 })}
          >
            Get a new code
          </button>
        </>
      ) : (
        <>
          <Icon name="clock" size={12} />
          Works once, for you, for 15 minutes.
        </>
      )}
    </p>
  );
}
function FlowBody() {
  const f = flow.use();
  const target = useFlowTarget(f?.targetId ?? null);
  useEffect(() => {
    if (target?.status === "ready") {
      if (!f?.name) patchFlow({ name: target.name });
      document.getElementById("cm-name")?.focus();
      document.getElementById("dialog")?.querySelector(".dialog-body")?.scrollTo({ top: 1e6 });
      const announcer = document.getElementById("announcer");
      if (announcer && f) announcer.textContent = `${CM_PROVIDERS[f.provider].name} is ready. Name it and add it.`;
    }
    // Runs when the checks finish.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [target?.status]);
  if (!f) return null;
  const p = CM_PROVIDERS[f.provider];
  const checks = target?.checks.length ? <Checklist checks={target.checks} /> : null;
  const naming =
    target?.status === "ready" ? (
      <div className="cm-name">
        <StField label="Name">
          <input
            id="cm-name"
            value={f.name}
            maxLength={60}
            required
            onChange={(e) => patchFlow({ name: e.target.value })}
          />
        </StField>
        {target.labels && (
          <p className="cm-labels">
            {[target.labels.os, target.labels.arch, target.labels.gpu, target.location].filter(Boolean).map((l) => (
              <span key={l}>{l}</span>
            ))}
          </p>
        )}
      </div>
    ) : null;
  const header = (
    <div className="cm-flow-head">
      <span className="cm-kind-mark large" aria-hidden="true">
        <Icon name={p.icon as IconName} size={18} />
      </span>
      <div>
        <strong>{p.name}</strong>
        <small>
          {kindInfo(p.kind as ComputeKind, undefined).name} · {p.blurb}
        </small>
      </div>
    </div>
  );
  const waiting = (what: string) =>
    checks ?? (
      <p className="cm-waiting" role="status">
        <span className="ask-spinner" aria-hidden="true" />
        Waiting for {what} to connect…
      </p>
    );
  let body: React.ReactNode;
  if (f.provider === "fly") {
    const size = CM_FLY_SIZES[f.values.size]!;
    body = (
      <>
        {header}
        <ol className="cm-steps">
          <li>
            <strong>Create a dedicated Fly organization and token</strong>
            <p>A separate organization keeps Veltic’s apps away from your others. The token lasts 90 days.</p>
            <Command text="fly orgs create veltic-work" label="organization command" />
            <Command text="fly tokens create org -o veltic-work -x 2160h" label="token command" />
          </li>
          <li>
            <strong>Paste the token</strong>
            <TokenField f={f} />
          </li>
          <li>
            <strong>Choose region and size</strong>
            <div className="cm-grid">
              <StField label="Region">
                <select
                  id="cm-region"
                  value={f.values.region}
                  onChange={(e) => patchFlow({ values: { ...f.values, region: e.target.value } })}
                >
                  {Object.entries(CM_FLY_REGIONS).map(([id, n]) => (
                    <option key={id} value={id}>
                      {n} · {id}
                    </option>
                  ))}
                </select>
              </StField>
              <StField label="Machine size">
                <select
                  id="cm-size"
                  value={f.values.size}
                  onChange={(e) => patchFlow({ values: { ...f.values, size: e.target.value } })}
                >
                  {Object.entries(CM_FLY_SIZES).map(([id, s]) => (
                    <option key={id} value={id}>
                      {s.label} · {money(s.rate)}/h
                    </option>
                  ))}
                </select>
              </StField>
            </div>
            <p className="cm-cost">
              <Icon name="dollar" size={12} />
              <span>
                About <strong>{money(size.rate)}/hour</strong> per running workspace, billed by Fly.io. Fly has no
                spending cap, so Veltic stops idle workspaces using your idle policy.
              </span>
            </p>
          </li>
        </ol>
        {checks}
        {naming}
      </>
    );
  } else if (f.provider === "hetzner") {
    const type = CM_HETZNER_TYPES[f.values.type]!;
    body = (
      <>
        {header}
        <ol className="cm-steps">
          <li>
            <strong>Create a project API token in Hetzner Cloud</strong>
            <p>Console → your project → Security → API tokens, with read and write access.</p>
            <TokenField f={f} />
          </li>
          <li>
            <strong>Choose where and how big</strong>
            <div className="cm-grid">
              <StField label="Location">
                <select
                  id="cm-location"
                  value={f.values.location}
                  onChange={(e) => patchFlow({ values: { ...f.values, location: e.target.value } })}
                >
                  {Object.entries(CM_HETZNER_LOCATIONS).map(([id, n]) => (
                    <option key={id} value={id}>
                      {n} · {id}
                    </option>
                  ))}
                </select>
              </StField>
              <StField label="Server type">
                <select
                  id="cm-type"
                  value={f.values.type}
                  onChange={(e) => patchFlow({ values: { ...f.values, type: e.target.value } })}
                >
                  {Object.entries(CM_HETZNER_TYPES).map(([id, t]) => (
                    <option key={id} value={id}>
                      {t.label} · €{t.month.toFixed(2)}/mo
                    </option>
                  ))}
                </select>
              </StField>
            </div>
            <p className="cm-cost">
              <Icon name="shield" size={12} />
              <span>
                Firewall: <strong>nothing inbound</strong>. The runner connects out over WSS. About €
                {type.month.toFixed(2)}/month, billed by Hetzner whether or not agents run.
              </span>
            </p>
            <label className="check-option">
              <input
                type="checkbox"
                id="cm-forget"
                checked={f.values.forget}
                onChange={(e) => patchFlow({ values: { ...f.values, forget: e.target.checked } })}
              />
              <span>
                Forget the token once the server exists
                <small>
                  Veltic keeps only the runner’s own credential. You can delete the server from Hetzner at any time.
                </small>
              </span>
            </label>
          </li>
        </ol>
        {checks}
        {naming}
      </>
    );
  } else if (f.provider === "vps") {
    body = (
      <>
        {header}
        <ol className="cm-steps">
          <li>
            <strong>Run this on your server</strong>
            <p>
              Linux with Docker or Podman. It installs <code>veltic-runner</code> as an unprivileged <code>veltic</code>{" "}
              user with rootless containers.
            </p>
            <Command
              text={`curl -fsSL ${location.origin}/runner/install.sh | sudo sh -s -- --code ${f.code}`}
              label="install command"
            />
            <CodeMeta f={f} />
          </li>
          <li>
            <strong>Veltic checks the runner</strong>
            <p>It connects out, then checks isolation, disk, egress and clock before anything runs.</p>
          </li>
        </ol>
        {waiting("your server")}
        {naming}
      </>
    );
  } else body = null;
  return (
    <div className="cm-flow" id="cm-flow">
      {body}
      <IfNotice />
    </div>
  );
}
function FlowFooter() {
  const f = flow.use();
  const dialog = useDialog();
  const notify = useNotify();
  const target = useFlowTarget(f?.targetId ?? null);
  const expired = useExpired(f?.expiresAt ?? 0);
  if (!f) return null;
  const backButton = (
    <button
      className="button"
      onClick={async () => {
        if (target && ["checking", "ready"].includes(target.status))
          await call("updateTarget", {
            targetId: target.id,
            action: "cancel",
            expectedRevision: target.revision,
          }).catch(() => undefined);
        openChooser(dialog);
      }}
    >
      Back
    </button>
  );
  if (target?.status === "ready")
    return (
      <>
        {backButton}
        <button
          className="button primary"
          onClick={async () => {
            if (!f.name.trim()) return document.getElementById("cm-name")?.focus();
            try {
              const done = await call("updateTarget", {
                targetId: target.id,
                action: "finish",
                name: f.name.trim(),
                expectedRevision: target.revision,
              });
              flow.set(null);
              notify(`${done.name} concept added. No provider was connected.`);
              openSettingsAt({ scope: "organization", section: "compute" });
            } catch (error) {
              notify(errorMessage(error), { tone: "warn" });
            }
          }}
        >
          Add {f.provider === "laptop" ? "laptop" : "target"}
        </button>
      </>
    );
  if (target?.status === "checking")
    return (
      <>
        {backButton}
        <button className="button primary" disabled>
          Checking…
        </button>
      </>
    );
  const verify = async () => {
    if (f.provider === "fly" || f.provider === "hetzner") {
      const token = f.token.trim();
      if (!token) {
        document.getElementById("cm-token")?.focus();
        return notify("Paste the token, or use the sample token.", { tone: "warn" });
      }
      if (token !== CM_SAMPLE_TOKENS[f.provider]) {
        patchFlow({ token: "", tokenShown: false });
        document.getElementById("cm-token")?.focus();
        return notify("This prototype accepts only the sample token. Nothing was sent anywhere.", { tone: "warn" });
      }
    }
    if (expired) return;
    try {
      const started = await call("startTarget", {
        provider: f.provider,
        values: f.values,
        ...(f.provider === "fly" || f.provider === "hetzner" ? { token: f.token.trim() } : {}),
      });
      patchFlow({ targetId: started.id });
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <>
      {backButton}
      {f.provider === "vps" && !expired && (
        <button className="button ghost small" onClick={() => patchFlow({ expiresAt: 0 })}>
          Simulate expiry
        </button>
      )}
      <button className="button primary" disabled={f.provider === "vps" && expired} onClick={() => void verify()}>
        {f.provider === "fly"
          ? "Check token"
          : f.provider === "hetzner"
            ? "Create server"
            : f.provider === "vps"
              ? "Simulate running it"
              : "Simulate the app connecting"}
      </button>
    </>
  );
}

/* ---------- Another machine or cloud: manual pairing ---------- */
interface Manual {
  kind: "machine" | "cloud";
  name: string;
  location: string;
  code: string;
  expiresAt: number;
  checked: boolean;
  stage: "form" | "pair";
  repair?: Target;
}
const manual = signal<Manual>({
  kind: "machine",
  name: "",
  location: "",
  code: "",
  expiresAt: 0,
  checked: false,
  stage: "form",
});
const demoCode = () => `demo-${Math.random().toString(36).slice(2, 10)}`;
function ManualBody() {
  const m = manual.use();
  const dialog = useDialog();
  const expired = useExpired(m.expiresAt);
  if (m.stage === "pair") {
    return (
      <>
        <div className="if-overview">
          <strong>{m.name}</strong>
          <span>{IF_KINDS[m.kind]}</span>
        </div>
        <ol className="if-connection-steps">
          <li>
            <strong>Approve the target</strong>
            <p>
              {m.kind === "cloud"
                ? "The real flow would authorize a scoped cloud provisioner in your account. Cloud credentials stay with that provisioner."
                : "The real flow would pair the Veltic runner on your machine through an outbound connection."}
            </p>
          </li>
          <li>
            <strong>Pair this one-time session</strong>
            <p>
              Demo pairing ID <code>{m.code}</code>
            </p>
            <p>
              {expired
                ? "Pairing expired. Prepare a new session."
                : "Expires in 5 minutes; works for this demo identity only. This is not an installation command or credential."}
            </p>
          </li>
          <li>
            <strong>Check capabilities</strong>
            <p>
              Container isolation, web/API ports, retained data and workspace lifecycle. Native builds are not
              connected.
            </p>
          </li>
        </ol>
        {m.checked && (
          <p className="if-success" role="status">
            Demo checks passed. Ready to add this target.
          </p>
        )}
        <IfNotice />
      </>
    );
  }
  return (
    <>
      <p className="if-intro">Keep the hosted workspace experience while choosing where code runs.</p>
      <form
        id="if-enroll-form"
        onSubmit={(e) => {
          e.preventDefault();
          manual.set({
            ...manual.get(),
            stage: "pair",
            code: demoCode(),
            expiresAt: Date.now() + 300_000,
            checked: false,
          });
          openPairing(dialog);
        }}
      >
        <StField label="Target type">
          <select
            name="kind"
            value={m.kind}
            onChange={(e) => manual.set({ ...m, kind: e.target.value as Manual["kind"] })}
          >
            <option value="machine">Connect your machine</option>
            <option value="cloud">Use your cloud account</option>
          </select>
        </StField>
        <StField label="Target name">
          <input
            name="name"
            placeholder="e.g. Home development server"
            required
            maxLength={60}
            value={m.name}
            onChange={(e) => manual.set({ ...m, name: e.target.value })}
          />
        </StField>
        <StField label="Location">
          <input
            name="location"
            placeholder="e.g. Home lab or AWS eu-central-1"
            required
            maxLength={80}
            value={m.location}
            onChange={(e) => manual.set({ ...m, location: e.target.value })}
          />
        </StField>
        <p className="meta">
          The target is private to you. Only isolated workspace containers are managed; Veltic never powers off the
          host.
        </p>
      </form>
      <IfNotice />
    </>
  );
}
function ManualFooter() {
  const m = manual.use();
  const dialog = useDialog();
  const notify = useNotify();
  const expired = useExpired(m.expiresAt);
  const back = (
    <button className="button" onClick={() => openChooser(dialog)}>
      {m.stage === "pair" ? "Cancel" : "Back"}
    </button>
  );
  if (m.stage === "form")
    return (
      <>
        {back}
        <button className="button primary" form="if-enroll-form" type="submit">
          Prepare connection
        </button>
      </>
    );
  if (expired)
    return (
      <>
        {back}
        <button
          className="button primary"
          onClick={() => manual.set({ ...m, code: demoCode(), expiresAt: Date.now() + 300_000, checked: false })}
        >
          Prepare new session
        </button>
      </>
    );
  if (m.checked)
    return (
      <>
        {back}
        <button
          className="button primary"
          onClick={async () => {
            try {
              if (m.repair) {
                await call("updateTarget", {
                  targetId: m.repair.id,
                  action: "repair",
                  expectedRevision: m.repair.revision,
                });
                notify("Demo execution target connected.");
                return openTargetDetails(dialog, m.repair.id);
              }
              await call("startTarget", {
                provider: "manual",
                values: { kind: m.kind, name: m.name },
                location: m.location,
              });
              notify("Demo execution target connected.");
              openSettingsAt({ scope: "organization", section: "compute" });
            } catch (error) {
              notify(errorMessage(error), { tone: "warn" });
            }
          }}
        >
          Add connected target
        </button>
      </>
    );
  return (
    <>
      {back}
      <button className="button small ghost" onClick={() => manual.set({ ...m, expiresAt: 0 })}>
        Simulate expiry
      </button>
      <button className="button primary" onClick={() => manual.set({ ...m, checked: true })}>
        Simulate successful pairing
      </button>
    </>
  );
}
function openPairing(dialog: DialogApiLike) {
  dialog.open({
    title: "Connect execution target",
    className: "if-dialog",
    body: <ManualBody />,
    footer: <ManualFooter />,
  });
}
export function openRepair(dialog: DialogApiLike, target: Target) {
  manual.set({
    kind: target.kind === "cloud" ? "cloud" : "machine",
    name: target.name,
    location: target.location,
    code: demoCode(),
    expiresAt: Date.now() + 300_000,
    checked: false,
    stage: "pair",
    repair: target,
  });
  openPairing(dialog);
}
export function openManualAdd(dialog: DialogApiLike) {
  manual.set({ kind: "machine", name: "", location: "", code: "", expiresAt: 0, checked: false, stage: "form" });
  dialog.open({
    title: "Add execution target",
    className: "if-dialog",
    body: <ManualBody />,
    footer: <ManualFooter />,
  });
}
