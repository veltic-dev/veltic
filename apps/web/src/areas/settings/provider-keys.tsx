import { useQuery } from "@tanstack/react-query";
import { COMPANIES, SOURCES, type ModelKeyProvider, type ProviderKey } from "@veltic/shared";
import { useState } from "react";
import { ConfirmInline, TestResult } from "../../components/actions.tsx";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { queryClient, trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { call, errorMessage } from "./data.ts";
import { openSettingsAt } from "./nav.ts";
import { signal, type DialogApiLike } from "./signal.ts";

export const MODEL_KEY_PROVIDERS: ModelKeyProvider[] = ["anthropic", "openai", "google", "openrouter", "fireworks"];
export const useProviderKeys = (enabled = true) =>
  useQuery({ ...trpc.settings.providerKeys.queryOptions({}), enabled });
export const providerName = (provider: string) =>
  provider === "google"
    ? "Google"
    : provider === "openrouter"
      ? "OpenRouter"
      : provider === "fireworks"
        ? "Fireworks"
        : (SOURCES[provider]?.name.replace(/ API key$/, "") ?? provider);

function LabMark({ id }: { id: string }) {
  const company = COMPANIES[id];
  return (
    <span className="md-mark" style={{ "--md-hue": company?.hue ?? 0 } as React.CSSProperties} aria-hidden="true">
      {company?.mark ?? "?"}
    </span>
  );
}

type Scope = "personal" | "organization";
const backToKeys = () => openSettingsAt({ scope: "personal", section: "keys" });

export function ProviderKeyEntry({
  provider,
  scope = "personal",
  onDone,
  formId,
  working,
}: {
  provider: ModelKeyProvider;
  scope?: Scope;
  onDone: () => void;
  formId?: string;
  working?: ReturnType<typeof signal<boolean>>;
}) {
  const keys = useProviderKeys();
  const existing = keys.data?.[scope].find((item) => item.provider === provider);
  const [value, setValue] = useState("");
  const [enabled, setEnabled] = useState(existing?.enabled ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const notify = useNotify();
  const save = async () => {
    if (busy) return;
    if (!value.trim() && !existing) return setError("Paste your API key to continue.");
    setBusy(true);
    working?.set(true);
    setError("");
    try {
      await call("saveProviderKey", {
        provider,
        scope,
        ...(value.trim() ? { key: value.trim() } : {}),
        ...(scope === "organization" ? { enabled } : {}),
        expectedRevision: existing?.revision ?? 0,
        expectedKeyId: existing?.id ?? null,
      });
      setValue("");
      notify(`${providerName(provider)} key saved.`);
      onDone();
    } catch (problem) {
      setError(errorMessage(problem));
      await queryClient.invalidateQueries({ queryKey: trpc.settings.providerKeys.queryKey({}) });
    } finally {
      setBusy(false);
      working?.set(false);
    }
  };
  return (
    <form
      id={formId}
      className="pr-content byok-entry"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void save();
      }}
    >
      <header className="pr-connect-head">
        <LabMark id={SOURCES[provider]?.company ?? provider} />
        <div>
          <strong>{providerName(provider)}</strong>
          <p>{scope === "personal" ? "Only your agents use this key." : "Owners and Admins manage this key."}</p>
        </div>
      </header>
      <fieldset disabled={busy}>
        {existing ? (
          <SavedSecret label="API key" value={value} onChange={setValue} hint={existing.keyHint} />
        ) : (
          <ValueField label="API key" value={value} onChange={setValue} allowFile={false} autoFocus />
        )}
        {scope === "organization" && (
          <label className="hs-switch observability-capture">
            <span>Members' agents may use the organization's key</span>
            <input
              type="checkbox"
              role="switch"
              checked={enabled}
              disabled={busy}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <span className="hs-switch-track" aria-hidden="true" />
          </label>
        )}
      </fieldset>
      <p className="st-help">
        Veltic encrypts your key and uses it through the metered gateway. Your provider bills you; your Veltic spending
        limits still apply. The key stays out of workspace files and terminals.
      </p>
      {error && (
        <p className="pr-status warn" role="alert">
          {error}
        </p>
      )}
      {!formId && (
        <div className="byok-entry-actions">
          <button type="button" className="button" disabled={busy} onClick={onDone}>
            Back to models
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? "Saving…" : "Save key"}
          </button>
        </div>
      )}
    </form>
  );
}

function KeyFooter({ working }: { working: ReturnType<typeof signal<boolean>> }) {
  const busy = working.use();
  return (
    <>
      <button type="button" className="button" disabled={busy} onClick={backToKeys}>
        Cancel
      </button>
      <button type="submit" className="button primary" form="provider-key-form" disabled={busy}>
        {busy ? "Saving…" : "Save key"}
      </button>
    </>
  );
}
export function openProviderKey(dialog: DialogApiLike, provider: ModelKeyProvider, scope: Scope = "personal") {
  const working = signal(false);
  dialog.open({
    title: `${providerName(provider)} API key`,
    className: "pr-dialog",
    body: (
      <ProviderKeyEntry
        provider={provider}
        scope={scope}
        formId="provider-key-form"
        working={working}
        onDone={backToKeys}
      />
    ),
    footer: <KeyFooter working={working} />,
  });
}

function ProviderRow({ provider, scope, saved }: { provider: ModelKeyProvider; scope: Scope; saved?: ProviderKey }) {
  const dialog = useDialog();
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const notify = useNotify();
  const action = async (kind: "check" | "remove") => {
    if (!saved || busy) return;
    setBusy(kind);
    setError("");
    try {
      const input = { provider, scope, expectedRevision: saved.revision, expectedKeyId: saved.id };
      if (kind === "check") await call("checkProviderKey", input);
      else {
        await call("deleteProviderKey", input);
        notify(`${providerName(provider)} key removed.`);
        setConfirm(false);
      }
    } catch (problem) {
      setError(errorMessage(problem));
      await queryClient.invalidateQueries({ queryKey: trpc.settings.providerKeys.queryKey({}) });
    } finally {
      setBusy("");
    }
  };
  return (
    <li className={`pr-plan${saved ? " is-connected" : ""}`} data-testid={`${scope}-${provider}-key`}>
      <LabMark id={SOURCES[provider]?.company ?? provider} />
      <div className="pr-plan-copy">
        <strong>
          {providerName(provider)}
          {provider === "google" && <span className="pr-plan-tier">AI Studio</span>}
        </strong>
        <small>
          {saved ? saved.keyHint : "No key saved"}
          {scope === "organization" && saved && ` · ${saved.enabled ? "Available to members' agents" : "Sharing off"}`}
        </small>
      </div>
      <div className="pr-plan-side byok-actions">
        {saved && (
          <button
            type="button"
            className="button small"
            disabled={Boolean(busy)}
            onClick={() => void action("check")}
            aria-label={`Check ${providerName(provider)} key`}
          >
            {busy === "check" ? "Checking…" : "Check"}
          </button>
        )}
        {error && <TestResult success={false}>{error}</TestResult>}
        {!error && saved?.checkStatus === "ok" && <TestResult success>Key works</TestResult>}
        {!error && saved?.checkStatus === "error" && <TestResult success={false}>{saved.checkMessage}</TestResult>}
        <button
          type="button"
          className="button small"
          disabled={Boolean(busy)}
          onClick={() => openProviderKey(dialog, provider, scope)}
          aria-label={`${saved ? "Manage" : "Add"} ${providerName(provider)} API key`}
        >
          {saved ? "Manage" : "Add key"}
        </button>
        {saved && (
          <button
            type="button"
            className="button ghost danger small"
            disabled={Boolean(busy)}
            onClick={() => setConfirm(true)}
            aria-label={`Remove ${providerName(provider)} key`}
          >
            {busy === "remove" ? "Removing…" : "Remove"}
          </button>
        )}
      </div>
      {confirm && saved && (
        <ConfirmInline
          question={`Remove ${providerName(provider)} key? Your agents stop using it on their next step.`}
          safeLabel="Keep key"
          confirmLabel="Remove key"
          busy={Boolean(busy)}
          onCancel={() => setConfirm(false)}
          onConfirm={() => void action("remove")}
        />
      )}
    </li>
  );
}

export function ProviderKeysSettings() {
  const keys = useProviderKeys();
  return (
    <form id="st-form" data-scope="personal" data-section="keys" onSubmit={(event) => event.preventDefault()}>
      <fieldset>
        <p className="st-intro">
          Use Anthropic, OpenAI, Google, OpenRouter or Fireworks with Veltic's own agents. Your provider bills you.
          Usage is marked Your key and counts against your spending limits.
        </p>
        {keys.isPending ? (
          <p className="st-help" role="status">
            Loading API keys…
          </p>
        ) : keys.isError ? (
          <p className="pr-status warn" role="alert">
            API keys could not load.{" "}
            <button type="button" className="button small" onClick={() => void keys.refetch()}>
              Try again
            </button>
          </p>
        ) : (
          <>
            <ul className="pr-plans" aria-label="API keys">
              {MODEL_KEY_PROVIDERS.map((provider) => (
                <ProviderRow
                  key={provider}
                  provider={provider}
                  scope="personal"
                  saved={keys.data?.personal.find((item) => item.provider === provider)}
                />
              ))}
            </ul>
            <p className="st-help">
              Keys are encrypted and write-only. Only the last four characters are shown. Claude Code, Codex and other
              coding tools keep their own sign-in under Subscriptions.
            </p>
            {keys.data?.canManageOrganization && (
              <details className="pr-details byok-organization">
                <summary>Organization API keys</summary>
                <p className="st-help">
                  Owners and Admins manage these. Sharing starts off. Your personal key takes priority for your agents.
                </p>
                <ul className="pr-plans" aria-label="Organization API keys">
                  {MODEL_KEY_PROVIDERS.map((provider) => (
                    <ProviderRow
                      key={provider}
                      provider={provider}
                      scope="organization"
                      saved={keys.data?.organization.find((item) => item.provider === provider)}
                    />
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </fieldset>
    </form>
  );
}
