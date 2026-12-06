import { INTERACTIVE_ONLY, OPEN_POLICY, SOURCES, isCodingCli, modelAllowed, sourceIds } from "@veltic/shared";
import { useEffect, useState } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { liveMode as runtimeLiveMode, workspaceSignIn } from "../../lib/runtime.ts";
import {
  blockedDefault,
  company,
  connectionStatus,
  connectionsOf,
  defaultChoice,
  hosted,
  known,
  labCount,
  sourceSpec,
  statusLabel,
  usePrefsWhilePending,
} from "./ai.ts";
import { computeName, useComputeProfile } from "./compute-data.ts";
import { call, errorMessage, useOrg, usePolicy } from "./data.ts";
import { LabMark, ModelField } from "./models.tsx";
import { openSettingsAt } from "./nav.ts";
import { StField, useStForm } from "./parts.tsx";
import type { DialogApiLike } from "./signal.ts";
import { MODEL_KEY_PROVIDERS, openProviderKey, ProviderKeysSettings, useProviderKeys } from "./provider-keys.tsx";

/* Personal coding-tool connections retain their provider sign-in flow. Model provider
   credentials are managed by provider-keys.tsx through the metered gateway. */
const watching = new Map<string, string>();
/* Toasts when a connection finishes (the server's job flips it from pending to connected). */
export function useConnectToasts() {
  const prefs = usePrefsWhilePending();
  const notify = useNotify();
  useEffect(() => {
    for (const [source, message] of watching)
      if (connectionStatus(prefs, source) === "connected") {
        watching.delete(source);
        notify(message);
      }
  });
}
export async function connectInline(
  source: string,
  notify: ReturnType<typeof useNotify>,
  liveMode = runtimeLiveMode(),
) {
  const spec = SOURCES[source];
  if (!spec || connectionStatus({}, source) === "connected") return;
  if (liveMode) {
    notify(
      isCodingCli(source)
        ? `Sign in to ${spec.name} when you first run an agent. The official CLI opens sign-in in its workspace.`
        : "Sample connections are unavailable in live mode.",
    );
    return;
  }
  watching.set(
    source,
    spec.kind === "api"
      ? `${spec.name} saved. Sample key only; nothing was sent to a provider.`
      : `${spec.name} connected. Sample sign-in; no provider was contacted.`,
  );
  try {
    await call("connectAi", { source, ...(spec.kind === "api" && spec.sample ? { key: spec.sample } : {}) });
  } catch (error) {
    watching.delete(source);
    notify(errorMessage(error), { tone: "warn" });
  }
}
const sectionFor = (source: string) => (SOURCES[source]?.kind === "api" ? "keys" : "subscriptions");
const backTo = (source: string) => openSettingsAt({ scope: "personal", section: sectionFor(source) });

function PlanRow({
  id,
  onConnect,
}: {
  id: string;
  onConnect: (source: string, stage: "manage" | "authorize") => void;
}) {
  const prefs = usePrefsWhilePending();
  const policy = usePolicy().data?.models ?? OPEN_POLICY;
  const org = useOrg().data;
  const notify = useNotify();
  const spec = SOURCES[id]!;
  const tool = spec.kind === "tool";
  const liveTool = useMe().data?.runtime?.mode === "live" && tool;
  const connection = connectionsOf(prefs)[id];
  const status = connectionStatus(prefs, id);
  const pending = !liveTool && status === "pending";
  const profile = !liveTool && connection && !pending ? connection : null;
  const title = tool ? spec.plan : company(spec.company).name;
  const tier = tool ? spec.tier : id === "google" ? "AI Studio" : "";
  const line = tool
    ? `Runs in ${spec.tool} · ${spec.models.join(", ")}`
    : id === "openrouter"
      ? `${spec.models.length} models from ${labCount(spec.models)} labs with one key`
      : spec.models.join(", ");
  const off = !spec.models.some((m) => modelAllowed(id, m, policy));
  const offBadge = <span className="pr-plan-state off">Off in {org?.name}</span>;
  const badge = liveTool ? (
    <span className="pr-plan-state">{isCodingCli(id) ? "Sign in on first run" : "Not available yet"}</span>
  ) : pending ? (
    <span className="pr-plan-state pending" role="status">
      <span className="boot-spinner" aria-hidden="true" />
      {tool ? "Signing in…" : "Saving key…"}
    </span>
  ) : profile ? (
    off ? (
      offBadge
    ) : (
      <span className={`pr-plan-state ${status}`}>
        <Icon name={status === "connected" ? "check" : "alert"} size={12} />
        {status === "connected" ? profile.label || "Connected" : statusLabel(prefs, id)}
      </span>
    )
  ) : null;
  const action = pending ? null : profile ? (
    <button
      type="button"
      className="button small"
      aria-label={`Manage ${spec.name}`}
      onClick={() => onConnect(id, "manage")}
    >
      Manage
    </button>
  ) : off ? (
    offBadge
  ) : liveTool ? (
    <button
      type="button"
      className="button small"
      aria-label={`Sign-in details for ${spec.name}`}
      onClick={() => onConnect(id, "authorize")}
    >
      Sign-in details
    </button>
  ) : tool ? (
    <button
      type="button"
      className="button small"
      aria-label={`Connect ${spec.name}`}
      onClick={() => void connectInline(id, notify, liveTool)}
    >
      Connect
    </button>
  ) : (
    <button
      type="button"
      className="button small"
      aria-label={`Add ${spec.name}`}
      onClick={() => onConnect(id, "authorize")}
    >
      Add key
    </button>
  );
  return (
    <li className={`pr-plan${profile ? " is-connected" : ""}${off ? " is-off" : ""}`} data-source={id}>
      <LabMark id={spec.company} />
      <div className="pr-plan-copy">
        <strong>
          {title}
          {tier && <span className="pr-plan-tier">{tier}</span>}
          {!hosted(id) && <span className="md-tag">Your compute only</span>}
        </strong>
        <small>{line}</small>
      </div>
      <div className="pr-plan-side">
        {badge}
        {action}
      </div>
    </li>
  );
}
const warn = (text: string) => (
  <p className="pr-status warn">
    <Icon name="alert" size={13} />
    <span>{text}</span>
  </p>
);
const listSentence = (items: string[]) => items.join(", ").replace(/, ([^,]*)$/, " and $1");

export function SubscriptionsSettings({ formKey, onSaved }: { formKey: string; onSaved: () => void }) {
  useProviderKeys();
  const prefs = usePrefsWhilePending();
  const policy = usePolicy().data;
  const org = useOrg().data;
  const notify = useNotify();
  const dialog = useDialog();
  useConnectToasts();
  const models = policy?.models ?? OPEN_POLICY;
  const choice = policy ? defaultChoice(prefs, models, policy.defaults.model) : undefined;
  const form = useStForm(formKey, choice);
  if (!form.values) return null;
  const saved = prefs.aiDefault ?? null;
  const blocked = blockedDefault(prefs, models);
  const retired = saved && !known(saved.source);
  const submit = async () => {
    const { source, model } = form.values!;
    if (!known(source) || !SOURCES[source]?.models.includes(model))
      return notify("Choose an available model before saving your default.", { tone: "warn" });
    if (!modelAllowed(source, model, models))
      return notify(`${org?.name} doesn’t allow ${model}. Choose another default.`, { tone: "warn" });
    if (source !== (saved?.source ?? "veltic") && !["connected", "workspace"].includes(connectionStatus(prefs, source)))
      return notify(`Connect ${SOURCES[source]?.name} before making it your default.`, { tone: "warn" });
    try {
      await call("setAiDefault", { source, model });
      form.saved({ source, model });
      onSaved();
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <form
      id="st-form"
      data-scope="personal"
      data-section="subscriptions"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <fieldset>
        <p className="st-intro">
          Run agents on the coding plans you already pay for. Each company bills you and its plan limits apply. Veltic
          never turns a subscription into an API key.
        </p>
        <div className="pr-default">
          <ModelField
            source={form.values.source}
            model={form.values.model}
            label="Default model for new agents"
            onChange={(source, model) => form.update({ source, model })}
          />
          {retired
            ? warn(
                `Your default, ${sourceSpec(saved.source).name}, is no longer offered. New agents wait until you choose another.`,
              )
            : blocked
              ? warn(
                  `Your default, ${blocked.model} through ${sourceSpec(blocked.source).name}, isn’t allowed in ${org?.name}. New agents wait until you choose another.`,
                )
              : null}
          <p className="st-help">
            Only your new agents start with it, including guided examples. Existing agents and teammates keep their
            choices. If it becomes unavailable, new agents wait for you; nothing switches to paid AI.
            {workspaceSignIn(form.values.source) && (
              <> New workspaces start with {sourceSpec(form.values.source).name}'s own sign-in.</>
            )}
          </p>
        </div>
        <ul className="pr-plans" aria-label="Subscriptions">
          {sourceIds("tool").map((id) => (
            <PlanRow key={id} id={id} onConnect={(s, stage) => openConnect(dialog, s, stage)} />
          ))}
        </ul>
        <p className="st-help pr-plans-note">
          <strong>Your compute only</strong> means the company hasn’t confirmed its plan may run on a hosted platform,
          so agents using it run on your own cloud or machines. {listSentence(INTERACTIVE_ONLY)} coding plans allow only
          interactive use, so agents use those models through Veltic AI or your own key.{" "}
          {runtimeLiveMode()
            ? "Supported coding tools sign in through their provider inside each workspace."
            : "Sign-in is simulated here; no provider is contacted."}
        </p>
      </fieldset>
    </form>
  );
}

export const KeysSettings = ProviderKeysSettings;

/* ---------- Connect dialog ---------- */
function ConnectBody({ source, stage }: { source: string; stage: "manage" | "authorize" }) {
  const spec = SOURCES[source]!;
  const tool = spec.kind === "tool";
  const me = useMe().data;
  const liveTool = me?.runtime?.mode === "live" && tool;
  const builtIn = computeName(useComputeProfile().data);
  const prefs = usePrefsWhilePending();
  const notify = useNotify();
  const dialog = useDialog();
  const profile = liveTool ? undefined : connectionsOf(prefs)[source];
  const existing = Boolean(profile);
  const companyName = company(spec.company).name;
  const [label, setLabel] = useState(
    existing ? (profile?.label ?? "") : tool ? `${me?.name ?? "Your"}’s ${spec.plan}` : `My ${spec.name}`,
  );
  const [key, setKey] = useState("");
  const [shown, setShown] = useState(false);
  const scenario = async (status: "quota" | "expired" | "connected") => {
    try {
      await call("setAiConnection", { source, status });
      openConnect(dialog, source, "manage");
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const submitTool = async () => {
    if (me?.runtime?.mode === "live") {
      notify(`Sign in to ${spec.name} when you first run an agent. The official CLI opens sign-in in its workspace.`);
      return;
    }
    try {
      await call("connectAi", { source, label: label.trim() });
      backTo(source);
      notify("Sample connection saved. No provider was contacted.");
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const submitKey = async () => {
    const pasted = key.trim();
    if (pasted !== spec.sample) {
      setKey("");
      setShown(false);
      document.getElementById("pr-key")?.focus();
      return notify(
        pasted
          ? "This prototype accepts only the sample key. Nothing was sent anywhere."
          : "Paste a key, or use the sample key.",
        {
          tone: "warn",
        },
      );
    }
    try {
      await call("connectAi", { source, key: pasted, label: label.trim() || `Sample ${spec.name}` });
      backTo(source);
      notify(`${spec.name} saved. Sample key only; nothing was sent to a provider.`);
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const nameField = (
    <StField label="Connection name">
      <input
        name="label"
        value={label}
        required
        maxLength={60}
        autoFocus={tool}
        onChange={(e) => setLabel(e.target.value)}
      />
    </StField>
  );
  return (
    <div className="pr-content">
      <header className="pr-connect-head">
        <LabMark id={spec.company} />
        <div>
          <strong>{tool ? `${spec.plan} ${spec.tier}` : spec.name}</strong>
          <p>{spec.detail}</p>
        </div>
      </header>
      <dl className="pr-facts">
        <div>
          <dt>Billed by</dt>
          <dd>
            {companyName} · {spec.billing.replace(/^Your/, "your")}
          </dd>
        </div>
        <div>
          <dt>Models</dt>
          <dd>
            {spec.models.length > 4
              ? `${spec.models.length} models from ${labCount(spec.models)} labs`
              : spec.models.join(", ")}
          </dd>
        </div>
        {tool && (
          <div>
            <dt>Runs on</dt>
            <dd>
              {hosted(source)
                ? `${builtIn}, your cloud or your machines`
                : `Your cloud or machines only, until ${companyName} confirms hosted use`}
            </dd>
          </div>
        )}
        <div>
          <dt>Status</dt>
          <dd>
            {liveTool
              ? isCodingCli(source)
                ? "Sign in on first run"
                : "Not available yet"
              : existing
                ? `${statusLabel(prefs, source)}${profile?.label ? ` · ${profile.label}` : ""}`
                : "Not connected"}
          </dd>
        </div>
      </dl>
      {stage === "authorize" ? (
        tool ? (
          liveTool ? (
            <div className="pr-auth">
              <strong>{isCodingCli(source) ? "Sign in on first run" : "Sign-in is not available yet"}</strong>
              <p>
                {isCodingCli(source)
                  ? `Choose ${spec.name} when starting an agent. ${spec.tool} opens its official sign-in in that workspace; follow the instructions in the conversation. Veltic does not record a connection until that sign-in happens.`
                  : `${spec.name} is not supported by this installation's live runner yet. Choose Claude Code, Codex, Grok Build or Muse Code.`}
              </p>
            </div>
          ) : (
            <div className="pr-auth">
              <strong>Continue in {companyName}’s sign-in</strong>
              <p>
                In the product, {spec.tool} handles sign-in on your runner. Veltic never sees your password or turns
                your plan into an API key.
              </p>
              <p className="meta">This preview uses a sample connection. Do not enter a real key or password.</p>
              <form
                id="pr-connect-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void submitTool();
                }}
              >
                {nameField}
              </form>
            </div>
          )
        ) : (
          <div className="pr-auth">
            <form
              id="pr-key-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitKey();
              }}
            >
              <StField label="API key">
                <input
                  name="key"
                  id="pr-key"
                  type={shown ? "text" : "password"}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Paste a key"
                  autoFocus
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </StField>
              <div className="pr-key-actions">
                <button
                  type="button"
                  className="button small"
                  onClick={() => {
                    setKey(spec.sample ?? "");
                    setShown(true);
                    document.getElementById("pr-key")?.focus();
                  }}
                >
                  Use sample key
                </button>
                <span className="meta">
                  Do not enter a real key. This prototype accepts only the sample key and sends nothing anywhere.
                </span>
              </div>
              {nameField}
            </form>
            <p className="meta">
              In the product, your key goes into an encrypted credential store with a revocable reference. Agents reach
              it only through Veltic’s gateway.
            </p>
          </div>
        )
      ) : (
        <>
          <p className="meta">
            {tool
              ? "Allowance and model access follow your plan. Exact remaining quota may be unavailable; it is never converted to a fictional dollar balance."
              : "Provider charges are external to Veltic. Usage estimates do not replace your provider’s bill or account limits."}
          </p>
          {existing && (
            <details className="pr-details">
              <summary>Connection scenarios</summary>
              <div className="pr-actions">
                <button type="button" className="button" onClick={() => void scenario("quota")}>
                  Allowance reached
                </button>
                <button type="button" className="button" onClick={() => void scenario("expired")}>
                  Session expired
                </button>
                <button type="button" className="button" onClick={() => void scenario("connected")}>
                  Available again
                </button>
              </div>
            </details>
          )}
        </>
      )}
      <p className="meta">
        Credentials stay with {me?.name}’s tool or secret store. They are never pooled across teammates.
      </p>
    </div>
  );
}
function ConnectFooter({ source, stage }: { source: string; stage: "manage" | "authorize" }) {
  const spec = SOURCES[source]!;
  const tool = spec.kind === "tool";
  const me = useMe().data;
  const prefs = me?.prefs ?? {};
  const liveTool = me?.runtime?.mode === "live" && tool;
  const existing = Boolean(connectionsOf(prefs)[source]);
  const dialog = useDialog();
  const notify = useNotify();
  if (liveTool)
    return (
      <button type="button" className="button primary" onClick={() => backTo(source)}>
        Done
      </button>
    );
  return (
    <>
      <button type="button" className="button" onClick={() => backTo(source)}>
        Back
      </button>
      {existing && stage === "manage" && (
        <button
          type="button"
          className="button danger"
          onClick={async () => {
            try {
              await call("setAiConnection", { source, status: "disconnected" });
              backTo(source);
              notify(`${spec.name} disconnected. Agents using it wait for you; nothing switches to paid AI.`);
            } catch (error) {
              notify(errorMessage(error), { tone: "warn" });
            }
          }}
        >
          Disconnect
        </button>
      )}
      {stage === "authorize" ? (
        <button key="submit" type="submit" className="button primary" form={tool ? "pr-connect-form" : "pr-key-form"}>
          {tool ? "Complete demo connection" : "Save key"}
        </button>
      ) : (
        <button
          key="authorize"
          type="button"
          className="button primary"
          onClick={() => openConnect(dialog, source, "authorize")}
        >
          {tool ? (existing ? "Reconnect demo" : "Try sign-in flow") : existing ? "Replace key" : "Add key"}
        </button>
      )}
    </>
  );
}
export function openConnect(dialog: DialogApiLike, source: string, stage: "manage" | "authorize" = "manage") {
  const spec = SOURCES[source];
  if (!spec || source === "veltic") return;
  if (MODEL_KEY_PROVIDERS.includes(source as (typeof MODEL_KEY_PROVIDERS)[number])) {
    openProviderKey(dialog, source as (typeof MODEL_KEY_PROVIDERS)[number]);
    return;
  }
  if (spec.kind === "api") return;
  dialog.open({
    title: spec.name,
    className: "pr-dialog",
    body: <ConnectBody key={`${source}:${stage}`} source={source} stage={stage} />,
    footer: <ConnectFooter source={source} stage={stage} />,
  });
}
export function useOpenConnections() {
  return (section: "subscriptions" | "keys" = "subscriptions") => openSettingsAt({ scope: "personal", section });
}
