import { secretBrokerValue, secretName, secretValue, type SecretMetadata, type SecretMode } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { isCode } from "../../lib/api.ts";
import { relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { usePeople, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { useOrg } from "../settings/data.ts";
import { useNow } from "../settings/parts.tsx";
import { useDeleteSecret, useSecrets, useSecretUses, useSetSecret } from "./data.ts";
import { isSecretStandIn, ModeFields, secretSuggestion, ValueField } from "./fields.tsx";
import { type SecretTarget, useSecretScopes } from "./scopes.ts";
import "./edit.css";

type SecretEditorProps = {
  target: SecretTarget;
  projectId?: string;
  secret?: SecretMetadata;
  initialName?: string;
  initialValue?: string;
  extraHost?: string;
  fixedScope?: boolean;
  onClose: () => void;
  onSaved?: () => void;
};

const rank = (secret: Pick<SecretMetadata, "scope" | "projectId">) =>
  secret.scope === "personal" ? (secret.projectId ? 4 : 3) : secret.scope === "project" ? 2 : 1;

function SecretUses({ secret }: { secret: SecretMetadata }) {
  const uses = useSecretUses(secret.id);
  const { person } = usePeople();
  const now = useNow();
  const byHost = new Map<
    string,
    { host: string; sent: number; blocked: number; lastDay: string; lastUsedAt: string | null }
  >();
  const since = now - 14 * 86_400_000;
  for (const row of uses.data ?? []) {
    if (Date.parse(row.day) < since) continue;
    const previous = byHost.get(row.host);
    byHost.set(row.host, {
      host: row.host,
      sent: (previous?.sent ?? 0) + row.injected,
      blocked: (previous?.blocked ?? 0) + row.blocked,
      lastDay: previous && previous.lastDay > row.day ? previous.lastDay : row.day,
      lastUsedAt:
        previous?.lastUsedAt && previous.lastUsedAt > (row.lastUsedAt ?? "")
          ? previous.lastUsedAt
          : (row.lastUsedAt ?? null),
    });
  }
  const hosts = [...byHost.values()].sort((a, b) => a.host.localeCompare(b.host));
  const actor = person(secret.updatedBy)?.name ?? person(secret.createdBy)?.name ?? "a teammate";
  return (
    <section className="secret-uses" aria-labelledby="secret-uses-title">
      <h3 id="secret-uses-title">Uses</h3>
      {secret.mode === "app" ? (
        <p className="st-help">Veltic can't see when your app reads this value, so uses aren't counted.</p>
      ) : (
        <>
          <p className="st-help">Last 14 days</p>
          {uses.isPending && (
            <p className="st-help" role="status">
              Loading uses…
            </p>
          )}
          {uses.isError && (
            <p className="st-help" role="alert">
              Uses could not load.{" "}
              <button className="secret-text-link" type="button" onClick={() => void uses.refetch()}>
                Try again
              </button>
            </p>
          )}
          {uses.isSuccess && !hosts.length && <p className="st-help">Not used yet</p>}
          {hosts.map((host) => (
            <p className="secret-use-row" key={host.host}>
              <span className="mono">{host.host}</span>
              <span> · {host.sent} sent · </span>
              <span className={host.blocked ? "secret-warning" : undefined}>{host.blocked} blocked</span>
              <span>
                {" "}
                · last{" "}
                {host.lastUsedAt && host.lastUsedAt.slice(0, 10) >= host.lastDay
                  ? relativeTime(host.lastUsedAt, now)
                  : host.lastDay}
              </span>
            </p>
          ))}
          {hosts.some((host) => host.blocked > 0) && (
            <p className="st-help">Blocked: the stand-in was sent to a host this secret isn't for. Nothing was sent.</p>
          )}
        </>
      )}
      <p className="st-help">
        Revision {secret.revision} · changed by {actor}
        {secret.updatedAt && <> · {relativeTime(secret.updatedAt)}</>}
      </p>
    </section>
  );
}

export function SecretEditor({
  target: initialTarget,
  projectId,
  secret,
  initialName = "",
  initialValue = "",
  extraHost,
  fixedScope = false,
  onClose,
  onSaved,
}: SecretEditorProps) {
  const [selectedTarget, setTarget] = useState(initialTarget);
  const [scopeTouched, setScopeTouched] = useState(false);
  const [current, setCurrent] = useState(secret);
  const [name, setName] = useState(secret?.name ?? initialName);
  const [value, setValue] = useState(initialValue);
  const suggested = secretSuggestion(name, value);
  const [mode, setMode] = useState<SecretMode>(secret?.mode ?? suggested.mode);
  const [hosts, setHosts] = useState(() => [
    ...new Set([...(secret?.hosts ?? suggested.hosts), ...(extraHost ? [extraHost] : [])]),
  ]);
  const [modeTouched, setModeTouched] = useState(Boolean(secret || extraHost));
  const [nameError, setNameError] = useState("");
  const [valueError, setValueError] = useState("");
  const [hostError, setHostError] = useState("");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const safeButton = useRef<HTMLButtonElement>(null);
  const scopes = useSecretScopes(projectId);
  const target = !fixedScope && !current && !scopeTouched ? scopes.defaultTarget : selectedTarget;
  const metadata = useSecrets(target.projectId ?? projectId);
  const projects = useProjects().data ?? [];
  const org = useOrg().data;
  const { person } = usePeople();
  const save = useSetSecret();
  const remove = useDeleteSecret();
  const notify = useNotify();
  const busy = save.isPending || remove.isPending;
  const editing = Boolean(current);
  const permitted = scopes.options.some((option) => option.key === scopes.key(target));
  const disabled = busy || !permitted;
  const projectName = projects.find((project) => project.id === target.projectId)?.name ?? "this project";
  const scopeName =
    target.scope === "organization"
      ? (org?.name ?? "your organization")
      : target.scope === "project"
        ? projectName
        : target.projectId
          ? `your secrets in ${projectName}`
          : "your secrets";
  const broader =
    current &&
    (metadata.data ?? [])
      .filter((row) => row.name === current.name && row.id !== current.id && rank(row) < rank(current))
      .sort((a, b) => rank(b) - rank(a))[0];
  const broaderNote =
    broader?.scope === "organization"
      ? `${org?.name ?? "Your organization"}'s value applies again.`
      : broader?.scope === "project"
        ? `${projects.find((project) => project.id === broader.projectId)?.name ?? "The project"}'s value applies again.`
        : broader
          ? "Your value for every project applies again."
          : "";

  useEffect(() => {
    if (confirmDelete) safeButton.current?.focus();
  }, [confirmDelete]);

  const focus = (selector: string) => {
    requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>(selector)?.focus());
  };

  const changeValue = (next: string) => {
    setValue(next);
    setValueError("");
    const suggestion = secretSuggestion(name, next);
    if (!modeTouched || suggestion.neverBrokered) {
      setMode(suggestion.mode);
      setHosts(suggestion.hosts);
    }
  };

  const changeName = (next: string) => {
    const normalized = next.toUpperCase().replace(/[\s-]/g, "_");
    setName(normalized);
    setNameError("");
    const suggestion = secretSuggestion(normalized, value);
    if (!modeTouched || suggestion.neverBrokered) {
      setMode(suggestion.mode);
      setHosts(suggestion.hosts);
    }
  };

  const showConflict = async () => {
    const latest = await metadata.refetch();
    const replacement = latest.data?.find(
      (row) => row.name === name && row.scope === target.scope && (row.projectId ?? undefined) === target.projectId,
    );
    if (!replacement) {
      setError("This secret changed while you were editing. Close this dialog and try again.");
      return;
    }
    setCurrent(replacement);
    setName(replacement.name);
    setMode(replacement.mode ?? "app");
    setHosts(replacement.hosts ?? []);
    setModeTouched(true);
    const actor = person(replacement.updatedBy)?.name ?? "A teammate";
    setError(
      `${actor} changed this secret first. Their version is shown and your value wasn't saved. Save again to replace it.`,
    );
    setConfirmDelete(false);
  };

  const submit = async () => {
    if (disabled || current?.canManage === false) return;
    const cleanValue = value.trim();
    if (cleanValue !== value) setValue(cleanValue);
    setNameError("");
    setValueError("");
    setHostError("");
    setError("");
    if (!secretName.safeParse(name).success) {
      setNameError("Start with a letter or _, then use capital letters, digits and _.");
      focus('[name="secret-name"]');
      return;
    }
    if (isSecretStandIn(cleanValue) || !secretValue.safeParse(cleanValue).success || (!editing && !cleanValue)) {
      setValueError(
        isSecretStandIn(cleanValue)
          ? ""
          : !cleanValue
            ? "Add a value."
            : "Use a value up to 64 KB without null characters.",
      );
      focus('[name="value"]');
      return;
    }
    if (mode === "brokered" && cleanValue && !secretBrokerValue.safeParse(cleanValue).success) {
      setValueError(
        "Secrets sent only to hosts need 8 to 16384 printable characters. Choose Visible to the app for this value.",
      );
      focus('[name="value"], .secret-value-summary button');
      return;
    }
    if (mode === "brokered" && !hosts.length) {
      setHostError("Add a host, or choose Visible to the app.");
      focus('[name="hosts"]');
      return;
    }
    try {
      await save.mutateAsync({
        ...target,
        name,
        ...(editing && !cleanValue ? {} : { value: cleanValue }),
        mode,
        hosts,
        ...(current ? { expectedRevision: current.revision } : {}),
      });
      setValue("");
      notify(`${name} saved. Agents get it on their next step.`);
      onSaved?.();
      onClose();
    } catch (caught) {
      if (isCode(caught, "PRECONDITION_FAILED")) await showConflict();
      else setError("The secret wasn't saved. Try again.");
    }
  };

  const deleteSecret = async () => {
    if (!current || disabled || !current.canManage) return;
    setError("");
    try {
      await remove.mutateAsync({ id: current.id, expectedRevision: current.revision });
      setValue("");
      notify(`${name} deleted.`);
      onSaved?.();
      onClose();
    } catch (caught) {
      if (isCode(caught, "PRECONDITION_FAILED")) await showConflict();
      else setError("The secret wasn't deleted. Try again.");
    }
  };

  return (
    <form
      ref={formRef}
      className="secret-editor"
      aria-label={editing ? `Edit ${name}` : "Add a secret"}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          if (!confirmDelete) void submit();
        }
      }}
    >
      <div className="secret-editor-fields">
        {fixedScope || editing ? (
          <p className="secret-scope-line">
            <Icon name="lock" size={14} />
            <span>{scopes.label(target)}</span>
          </p>
        ) : (
          <label className="field">
            <span>Save to</span>
            <select
              aria-label="Save to"
              value={scopes.key(target)}
              onChange={(event) => {
                const option = scopes.options.find((candidate) => candidate.key === event.target.value);
                if (option) {
                  setTarget(option.target);
                  setScopeTouched(true);
                }
              }}
              disabled={busy}
            >
              {scopes.options.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Name</span>
          <input
            className="mono"
            name="secret-name"
            aria-label="Name"
            value={name}
            readOnly={editing}
            disabled={disabled}
            data-autofocus={!editing && !initialName ? true : undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            onChange={(event) => changeName(event.target.value)}
            aria-invalid={Boolean(nameError)}
            aria-describedby="secret-name-help"
          />
          <span id="secret-name-help" className="st-help">
            {editing ? "To rename it, add a new secret and delete this one." : "Capital letters, digits and _."}
          </span>
        </label>
        {nameError && (
          <p className="secret-error" role="alert">
            {nameError}
          </p>
        )}
        {suggested.provider && <p className="st-help secret-provider-hint">{suggested.reason}</p>}
        <fieldset className="secret-editor-value" disabled={disabled}>
          <legend className="sr-only">Secret value</legend>
          <ValueField
            value={value}
            onChange={changeValue}
            editingHint={current ? (current.hint ?? "") : undefined}
            autoFocus={!editing && Boolean(initialName)}
            provider={suggested.provider}
            error={valueError}
          />
        </fieldset>
        <fieldset className="secret-editor-mode" disabled={disabled}>
          <legend className="sr-only">Secret access</legend>
          <ModeFields
            name={name}
            value={value}
            mode={mode}
            hosts={hosts}
            onMode={(next) => {
              setMode(next);
              setModeTouched(true);
              setHostError("");
              setValueError("");
            }}
            onHosts={(next) => {
              setHosts(next);
              setModeTouched(true);
              setHostError("");
            }}
          />
        </fieldset>
        {hostError && (
          <p className="secret-error" role="alert">
            {hostError}
          </p>
        )}
        {current && <SecretUses secret={{ ...current, mode }} />}
        {error && (
          <p className="secret-error secret-save-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className={`secret-footer${confirmDelete ? " secret-delete-confirmation" : ""}`}>
        {confirmDelete ? (
          <>
            <p>
              Delete <span className="mono">{name}</span> from {scopeName}? Agents lose it on their next step. Apps that
              already read it keep it until they restart. {broaderNote}
            </p>
            <div className="secret-footer-actions">
              <button
                ref={safeButton}
                className="button"
                type="button"
                disabled={disabled}
                onClick={() => setConfirmDelete(false)}
              >
                Keep secret
              </button>
              <button className="button danger" type="button" disabled={disabled} onClick={() => void deleteSecret()}>
                {remove.isPending ? "Deleting…" : "Delete secret"}
              </button>
            </div>
          </>
        ) : (
          <>
            {editing && current?.canManage && (
              <button
                className="button ghost danger secret-delete"
                type="button"
                disabled={disabled}
                onClick={() => setConfirmDelete(true)}
              >
                Delete
              </button>
            )}
            <div className="secret-footer-actions">
              <button
                className="button ghost"
                type="button"
                disabled={busy}
                onClick={() => {
                  setValue("");
                  onClose();
                }}
              >
                Cancel
              </button>
              <button
                className="button primary"
                type="submit"
                disabled={disabled || isSecretStandIn(value) || current?.canManage === false}
              >
                {save.isPending ? "Saving…" : editing ? "Save changes" : "Save secret"}
              </button>
            </div>
          </>
        )}
      </footer>
    </form>
  );
}
