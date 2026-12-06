import { useQuery } from "@tanstack/react-query";
/* cleanup area */
import { SOURCES, computeTargetOf, agentModel, type ModelKeyProvider } from "@veltic/shared";
import { useState, type FormEvent } from "react";
import { trpc } from "../../../lib/api.ts";
import { useDialog } from "../../../lib/dialog.tsx";
import { Icon } from "../../../lib/icons.tsx";
import { usePrefs } from "../../../lib/prefs.ts";
import { useNotify } from "../../../lib/toast.tsx";
import { computeName, useComputeProfile } from "../../settings/compute-data.ts";
import { useOpenSettings } from "../../settings/open.tsx";
import { body, useAgentMutation } from "../hooks.ts";
import { money, usageOf } from "../util.ts";
import { providerName, useProviderKeys } from "../../settings/provider-keys.tsx";
import { company, connection, hosted, known, spec, statusLabel, type Choice } from "./choices.ts";
import { ModelPicker, useConnectInPlace, usePendingConnection } from "./model-picker.tsx";

/* AI access & billing for one of your agents (mockups-mvp/providers.js prOpen): choose the
   model and who bills for it. Changing it starts a compatible session for future
   instructions; nothing switches to paid AI on its own. */
export function useAiAccess() {
  const dialog = useDialog();
  const openSettings = useOpenSettings();
  return (workspaceId: string) =>
    dialog.open({
      title: "AI access & billing",
      className: "pr-dialog",
      body: (
        <AiAccess
          workspaceId={workspaceId}
          onSubscriptions={() => openSettings({ scope: "personal", section: "subscriptions" })}
        />
      ),
      footer: (
        <>
          <button className="button" onClick={dialog.close}>
            Close
          </button>
          <button className="button primary" type="submit" form="pr-agent-form">
            Save AI source
          </button>
        </>
      ),
    });
}

function AiAccess({ workspaceId, onSubscriptions }: { workspaceId: string; onSubscriptions: () => void }) {
  const prefs = usePrefs();
  const keys = useProviderKeys();
  const notify = useNotify();
  const connect = useConnectInPlace();
  const pendingSource = usePendingConnection();
  const builtIn = computeName(useComputeProfile().data);
  const workspace = useQuery(trpc.agents.get.queryOptions({ workspaceId }));
  const w = workspace.data;
  const b = body(w);
  const saved: Choice = { source: b.aiAccess?.source ?? "veltic", model: w?.model ?? "" };
  const [picked, setPicked] = useState<Choice | null>(null);
  const choice = picked ?? saved;
  const save = useAgentMutation("setAiAccess", {
    done: "AI source saved for future instructions. Resume explicitly when ready.",
    onDone: () => setPicked(null),
  });
  if (!w) return null;
  const u = usageOf(b);
  const s = spec(choice.source);
  const hasKey = keys.data?.availableProviders.includes(choice.source as ModelKeyProvider);
  const status = s.kind === "api" ? (hasKey ? "connected" : "disconnected") : connection(prefs, choice.source).status;
  const managed = computeTargetOf(b).kind === "managed";
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const warn = (message: string) => notify(message, { tone: "warn" });
    if (s.kind !== "tool" && !agentModel(choice.source, choice.model))
      return warn(`${choice.model} is not available through ${s.name}. Choose an available model.`);
    if (s.kind === "api" && !hasKey) return warn(`Add your ${providerName(choice.source)} key in Personal → API keys.`);
    if (
      !known(choice.source) ||
      !SOURCES[choice.source]!.models.includes(choice.model) ||
      !["connected", "workspace"].includes(status)
    )
      return warn("This source needs a connection or available allowance.");
    if (!hosted(choice.source) && managed)
      return warn(`${s.name} can’t run on ${builtIn} yet. Move this workspace to your own compute first.`);
    save.mutate({ workspaceId, expectedRevision: w.revision, source: choice.source, model: choice.model });
  };
  const warn = (text: string, action?: React.ReactNode) => (
    <p className="pr-status warn">
      <Icon name="alert" size={13} />
      <span>{text}</span>
      {action}
    </p>
  );
  return (
    <div className="pr-content">
      <p className="st-intro">{w.name} · only you. Choose the model and who bills for it.</p>
      <form id="pr-agent-form" onSubmit={submit}>
        <ModelPicker value={choice} onChange={setPicked} />
        <div className="pr-model-status" aria-live="polite">
          {pendingSource === choice.source ? (
            <p className="pr-status pending" role="status">
              <span className="boot-spinner" aria-hidden="true" />
              <span>{s.kind === "tool" ? `Signing in to ${s.name}…` : "Saving the sample key…"}</span>
            </p>
          ) : (
            <>
              {status === "disconnected" &&
                (s.kind === "tool"
                  ? warn(
                      `${s.name} isn’t connected.`,
                      <button
                        type="button"
                        className="button small"
                        aria-label={`Connect ${s.name}`}
                        onClick={() => connect(choice.source)}
                      >
                        Connect
                      </button>,
                    )
                  : warn(
                      `Add your ${providerName(choice.source)} key in Personal → API keys.`,
                      <a className="button small" href="/settings/personal/keys" target="_blank" rel="noreferrer">
                        API keys
                      </a>,
                    ))}
              {status !== "connected" &&
                status !== "workspace" &&
                status !== "disconnected" &&
                warn(
                  `${s.name}: ${statusLabel(prefs, choice.source)}. Wait, reconnect or choose another model. Nothing switches to paid AI.`,
                )}
              {status === "workspace" && (
                <p className="meta">Sign in to {s.name} inside this workspace when it starts.</p>
              )}
              {s.kind === "tool" &&
                !hosted(choice.source) &&
                managed &&
                warn(
                  `${s.name} runs on compute you control until ${company(s.company).name} confirms hosted use. This workspace runs on ${builtIn}.`,
                )}
            </>
          )}
        </div>
        <p className="pr-source-note meta">
          {s.billing}. {s.detail}
        </p>
        <div className="pr-note">
          Changing tool or model starts a compatible session with selected task context. Working files stay in place.
          Provider caches do not transfer.
        </div>
        <p className="meta">
          Completed work is not replayed. A paused step continues through your selected tool after you resume. Veltic
          usage remains capped at {money(u.limit)} for this workspace. Your provider determines which models your key
          can reach.
        </p>
      </form>
      <div className="pr-billing">
        <div>
          <span>Veltic AI, recorded</span>
          <strong>{money(u.model)}</strong>
        </div>
        <div>
          <span>Compute, recorded</span>
          <strong>{money(u.compute)}</strong>
        </div>
        <div>
          <span>External AI account</span>
          <strong>{saved.source === "veltic" ? "Not in use" : "Provider-managed"}</strong>
        </div>
      </div>
      {saved.source !== "veltic" && (
        <p className="meta">
          Provider allowance: {statusLabel(prefs, saved.source)} · the provider doesn’t report an exact quota. A Veltic
          dollar limit cannot cap your subscription allowance.
        </p>
      )}
      <div className="pr-actions">
        <button type="button" className="button " onClick={onSubscriptions}>
          Manage subscriptions
        </button>
      </div>
      <p className="meta">
        No automatic paid fallback. Switching to Veltic AI always requires a choice and an explicit spending cap.
      </p>
    </div>
  );
}
