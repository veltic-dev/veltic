import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  integrationCredential,
  type ExternalItem,
  type IntegrationCredential,
  type IntegrationInstall,
  type IntegrationProviderId,
  type IntegrationScope,
  type ProviderInfo,
} from "@veltic/shared";
import { ConfirmInline } from "../../components/actions.tsx";
import { idempotencyKey, isCode } from "../../lib/api.ts";
import { relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { StatePill } from "../../lib/ui.tsx";
import { ValueField } from "../secrets/fields.tsx";
import { errorMessage } from "../settings/data.ts";
import { StField, useNow } from "../settings/parts.tsx";
import {
  connectWithCredential,
  rotateCredential,
  useConnectionChange,
  useImportItems,
  useIntegrationItems,
} from "./data.ts";
import "./live-integrations.css";

/* A real connection made with a credential the person supplies: an API key, an API
   token or an incoming webhook URL. Veltic checks it with the provider, keeps it
   encrypted and never shows it again. */

const credentialLabel: Record<IntegrationProviderId, string> = {
  linear: "Personal API key",
  jira: "API token",
  notion: "Internal integration token",
  slack: "Incoming webhook URL",
  teams: "Workflow webhook URL",
};
const where: Record<IntegrationProviderId, string> = {
  linear: "In Linear, open Settings → Account → Security & access and create a personal API key.",
  jira: "Create an API token at id.atlassian.com → Security → API tokens, for the account with access to the issues. A token with scopes needs read:jira-user, read:jira-work and write:jira-work.",
  notion:
    "Create an internal connection in Notion's developer portal (app.notion.com/developers/connections) with Read content, then share the pages or databases with it (••• → Add connections).",
  slack: "In Slack, create an app with Incoming Webhooks at api.slack.com/apps and add a webhook for the channel.",
  teams:
    "In the Teams channel, open ••• → Workflows → Send webhook alerts to a channel, let anyone trigger it, then copy the webhook link.",
};
const importLabel: Record<string, string> = { linear: "Import issues", jira: "Import issues", notion: "Import pages" };
const hintPrefix: Record<IntegrationProviderId, string> = {
  linear: "Key",
  jira: "Token for",
  notion: "Token",
  slack: "Webhook",
  teams: "Workflow",
};

function CredentialForm({
  provider,
  replacing,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  provider: ProviderInfo;
  replacing: boolean;
  busy: boolean;
  error: string;
  onSubmit: (credential: IntegrationCredential) => void;
  onCancel: () => void;
}) {
  const [secret, setSecret] = useState("");
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [invalid, setInvalid] = useState("");
  const errorRef = useRef<HTMLParagraphElement>(null);
  const shown = invalid || error;
  useEffect(() => {
    if (shown) errorRef.current?.focus();
  }, [shown]);
  const build = (): unknown => {
    switch (provider.id) {
      case "linear":
        return { provider: "linear", apiKey: secret };
      case "jira":
        return { provider: "jira", site, email, apiToken: secret };
      case "notion":
        return { provider: "notion", token: secret };
      default:
        return { provider: provider.id, webhookUrl: secret.trim() };
    }
  };
  const webhook = provider.capability === "notify";
  return (
    <form
      className="integration-inline credential-form"
      aria-label={`${replacing ? "Replace" : "Connect"} ${provider.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = integrationCredential.safeParse(build());
        if (!parsed.success) {
          setInvalid(parsed.error.issues[0]?.message ?? "Check the values and try again.");
          return;
        }
        setInvalid("");
        onSubmit(parsed.data);
        setSecret("");
      }}
    >
      <p>{where[provider.id]}</p>
      {provider.id === "jira" && (
        <div className="st-form-grid">
          <StField label="Jira site">
            <input
              value={site}
              required
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              placeholder="acme.atlassian.net"
              onChange={(e) => setSite(e.target.value)}
            />
          </StField>
          <StField label="Atlassian account email">
            <input
              type="email"
              value={email}
              required
              maxLength={200}
              autoComplete="off"
              onChange={(e) => setEmail(e.target.value)}
            />
          </StField>
        </div>
      )}
      <ValueField label={credentialLabel[provider.id]} value={secret} onChange={setSecret} allowFile={false} />
      <p className="st-help">
        {webhook
          ? "Veltic sends a test message to check it, then keeps the URL encrypted. It is never shown again."
          : "Veltic checks it with the provider, then keeps it encrypted. It is never shown again."}
      </p>
      {shown && (
        <p className="st-help" role="alert" tabIndex={-1} ref={errorRef}>
          {shown}
        </p>
      )}
      <div className="actions">
        <button type="button" className="button small" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button className="button small primary" disabled={busy || !secret.trim()}>
          {busy ? "Checking…" : replacing ? "Replace credential" : `Connect ${provider.name}`}
        </button>
      </div>
    </form>
  );
}

function ItemRow({
  item,
  checked,
  onToggle,
  onOpenTask,
  onOpenDatabase,
}: {
  item: ExternalItem;
  checked: boolean;
  onToggle: () => void;
  onOpenTask: (taskId: string) => void;
  onOpenDatabase: () => void;
}) {
  const id = useId();
  const database = item.kind === "database";
  return (
    <li className="integration-item">
      {!database && (
        <input
          id={id}
          type="checkbox"
          checked={checked || Boolean(item.taskId)}
          disabled={Boolean(item.taskId)}
          onChange={onToggle}
        />
      )}
      <label htmlFor={database ? undefined : id} className="integration-item-copy">
        <strong>{item.title}</strong>
        <small>
          {[item.kind === "issue" ? item.key : database ? "Database" : "Page", item.status].filter(Boolean).join(" · ")}
        </small>
      </label>
      {item.taskId ? (
        <button type="button" className="button ghost small" onClick={() => onOpenTask(item.taskId!)}>
          On the board as {item.taskKey}
        </button>
      ) : database ? (
        <button type="button" className="button ghost small" onClick={onOpenDatabase}>
          Show rows
        </button>
      ) : null}
      {item.url && (
        <a
          className="button ghost small"
          href={item.url}
          target="_blank"
          rel="noreferrer noopener"
          aria-label={`Open ${item.title} in a new tab`}
        >
          <Icon name="link" size={13} />
        </a>
      )}
    </li>
  );
}

export function ImportPicker({
  install,
  provider,
  projectId,
  onOpenTask,
}: {
  install: IntegrationInstall;
  provider: ProviderInfo;
  projectId: string;
  onOpenTask: (taskId: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [parent, setParent] = useState<{ id: string; title: string } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const items = useIntegrationItems(install.id, query, parent?.id);
  const importing = useImportItems(projectId);
  const notify = useNotify();
  const noun = provider.id === "notion" ? "pages" : "issues";
  return (
    <div className="integration-inline import-picker" role="group" aria-label={`Import from ${provider.name}`}>
      {parent ? (
        <div className="import-picker-parent">
          <button
            type="button"
            className="button ghost small"
            onClick={() => {
              setParent(null);
              setSelected([]);
            }}
          >
            <Icon name="arrowL" size={13} />
            All pages
          </button>
          <span>Rows in {parent.title}</span>
        </div>
      ) : (
        <form
          className="import-picker-search"
          role="search"
          onSubmit={(event) => {
            event.preventDefault();
            setQuery(draft.trim());
            setSelected([]);
          }}
        >
          <StField label={provider.id === "notion" ? "Search pages" : "Search open issues"}>
            <input
              value={draft}
              maxLength={200}
              placeholder={provider.id === "notion" ? "Page title" : "Title or key, for example ENG-12"}
              onChange={(e) => setDraft(e.target.value)}
            />
          </StField>
          <button className="button small">Search</button>
        </form>
      )}
      {items.isPending && (
        <p className="st-help" role="status">
          Loading {noun} from {provider.name}…
        </p>
      )}
      {items.isError && (
        <p className="st-help" role="alert">
          {errorMessage(items.error)}{" "}
          <button className="text-button" onClick={() => void items.refetch()}>
            Try again
          </button>
        </p>
      )}
      {items.data?.length === 0 && (
        <p className="st-help">
          {provider.id === "notion"
            ? "Nothing found. Share pages or databases with the integration in Notion first."
            : `No open ${noun} match.`}
        </p>
      )}
      {items.data && items.data.length > 0 && (
        <ul className="integration-items" aria-label={`${provider.name} ${noun}`}>
          {items.data.map((item) => (
            <ItemRow
              key={item.externalId}
              item={item}
              checked={selected.includes(item.externalId)}
              onToggle={() =>
                setSelected((now) =>
                  now.includes(item.externalId)
                    ? now.filter((value) => value !== item.externalId)
                    : [...now, item.externalId].slice(0, 20),
                )
              }
              onOpenTask={onOpenTask}
              onOpenDatabase={() => {
                setParent({ id: item.externalId, title: item.title });
                setSelected([]);
              }}
            />
          ))}
        </ul>
      )}
      {importing.error && (
        <p className="st-help" role="alert">
          {errorMessage(importing.error)}
        </p>
      )}
      <div className="actions">
        <p className="st-help">Imported {noun} become shared tasks on this project's board.</p>
        <button
          type="button"
          className="button small primary"
          disabled={!selected.length || importing.isPending}
          onClick={() =>
            importing.mutate(
              { installId: install.id, externalIds: selected },
              {
                onSuccess: (result) => {
                  setSelected([]);
                  const created = result.filter((row) => row.created).length;
                  notify(
                    created
                      ? `${created === 1 ? "1 task" : `${created} tasks`} added to the board from ${provider.name}.`
                      : "Already on the board.",
                  );
                },
              },
            )
          }
        >
          {importing.isPending
            ? "Importing…"
            : selected.length
              ? `Import ${selected.length} selected`
              : `Select ${noun} to import`}
        </button>
      </div>
    </div>
  );
}

export function CredentialConnection({
  provider,
  install,
  projectId,
  scope,
  canManage,
  canImport,
  onOpenTask,
  description,
  extraActions,
}: {
  provider: ProviderInfo;
  install: IntegrationInstall | undefined;
  projectId: string;
  scope: IntegrationScope;
  canManage: boolean;
  canImport: boolean;
  onOpenTask: (taskId: string) => void;
  description: string;
  extraActions?: ReactNode;
}) {
  const now = useNow();
  const notify = useNotify();
  const change = useConnectionChange(projectId);
  const [form, setForm] = useState<"connect" | "replace" | null>(null);
  const [picking, setPicking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestKey = useRef("");
  const active = install && install.status !== "disconnected" ? install : undefined;
  const importable = provider.capability === "import";
  const save = async (credential: IntegrationCredential) => {
    setBusy(true);
    setError("");
    requestKey.current ||= idempotencyKey();
    try {
      if (active)
        await rotateCredential(projectId, {
          installId: active.id,
          expectedRevision: active.revision,
          credential,
          idempotencyKey: requestKey.current,
        });
      else await connectWithCredential({ projectId, scope, credential, idempotencyKey: requestKey.current });
      setForm(null);
      notify(active ? `${provider.name} credential replaced.` : `${provider.name} connected.`);
    } catch (cause) {
      setError(errorMessage(cause));
      if (isCode(cause, "PRECONDITION_FAILED")) notify("This connection changed elsewhere. It now shows the latest.");
    } finally {
      requestKey.current = "";
      setBusy(false);
    }
  };
  return (
    <section className="integration-provider credential-connection" aria-label={`${provider.name} integration`}>
      <div className="st-row">
        <span className="integration-mark" aria-hidden="true">
          {provider.id === "teams" ? "T" : provider.name[0]}
        </span>
        <div className="integration-description">
          <strong>{provider.name}</strong>
          <p>{description}</p>
          {active ? (
            <>
              <p className="integration-status-line">
                <StatePill
                  status={active.status === "connected" ? "running" : "failed"}
                  label={active.status === "connected" ? "Connected" : "Needs a new credential"}
                />
                <span>
                  {active.externalWorkspaceName}
                  {active.credentialHint && ` · ${hintPrefix[provider.id]} ${active.credentialHint}`}
                </span>
              </p>
              {active.checkMessage && (
                <p className="integration-account-line">
                  {active.checkMessage}
                  {active.checkedAt && (
                    <>
                      {" "}
                      Checked{" "}
                      <time dateTime={active.checkedAt} title={new Date(active.checkedAt).toLocaleString()}>
                        {relativeTime(active.checkedAt, now)}
                      </time>
                      .
                    </>
                  )}
                </p>
              )}
            </>
          ) : (
            <p className="integration-account-line">Not connected</p>
          )}
        </div>
        <div className="integration-actions">
          {active && importable && canImport && active.status === "connected" && (
            <button
              type="button"
              className="button small"
              aria-expanded={picking}
              onClick={() => setPicking((value) => !value)}
            >
              {importLabel[provider.id]}
            </button>
          )}
          {!active && canManage && (
            <button
              type="button"
              className="button small"
              aria-expanded={form === "connect"}
              disabled={busy}
              onClick={() => {
                setError("");
                setForm(form ? null : "connect");
              }}
            >
              Connect
            </button>
          )}
          {!active && extraActions}
        </div>
      </div>
      <div className="integration-details">
        {form && (
          <CredentialForm
            provider={provider}
            replacing={form === "replace"}
            busy={busy}
            error={error}
            onSubmit={(credential) => void save(credential)}
            onCancel={() => {
              setForm(null);
              setError("");
            }}
          />
        )}
        {active && picking && (
          <ImportPicker install={active} provider={provider} projectId={projectId} onOpenTask={onOpenTask} />
        )}
        {active && canManage && !form && (
          <div className="actions integration-manage">
            <button
              type="button"
              className="button ghost small"
              disabled={change.isPending}
              onClick={() =>
                change.mutate(
                  { install: active, action: "check" },
                  {
                    onSuccess: (saved) =>
                      notify(
                        saved.status === "connected"
                          ? `${provider.name} connection works.`
                          : `${provider.name} needs a new credential.`,
                        saved.status === "connected" ? undefined : { tone: "warn" },
                      ),
                  },
                )
              }
            >
              {change.isPending && change.variables?.action === "check"
                ? "Checking…"
                : provider.capability === "notify"
                  ? "Send test message"
                  : "Check connection"}
            </button>
            <button
              type="button"
              className="button ghost small"
              onClick={() => {
                setError("");
                setForm("replace");
              }}
            >
              Replace credential
            </button>
            <button type="button" className="button ghost danger small" onClick={() => setConfirm(true)}>
              Disconnect
            </button>
          </div>
        )}
        {change.error && (
          <p className="st-help" role="alert">
            {errorMessage(change.error)}
          </p>
        )}
        {confirm && active && (
          <ConfirmInline
            question={`Disconnect ${provider.name}? Veltic erases the saved credential. Imported tasks stay on the board.`}
            safeLabel={`Keep ${provider.name}`}
            confirmLabel={`Disconnect ${provider.name}`}
            busy={change.isPending}
            onCancel={() => setConfirm(false)}
            onConfirm={() =>
              change.mutate(
                { install: active, action: "remove" },
                {
                  onSuccess: () => {
                    setConfirm(false);
                    setPicking(false);
                    notify(`${provider.name} disconnected.`);
                  },
                },
              )
            }
          />
        )}
      </div>
    </section>
  );
}
