import {
  KNOWN_SECRET_PROVIDERS,
  neverBrokeredHost,
  parseSecretEnvReview,
  secretBindingIssue,
  secretBrokerValue,
  secretHosts,
  secretHostAllowed,
  suggestSecret,
  type SecretEnvParseProblem,
  type SecretEnvReviewEntry,
  type SecretMetadata,
  type SecretMode,
  type SecretFileDelivery,
  type SandboxEgressPolicy,
} from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { isCode, queryClient, trpc } from "../../lib/api.ts";
import { usePeople, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { useOrg } from "../settings/data.ts";
import { useSecrets, useSetManySecrets } from "./data.ts";
import { HostField } from "./fields.tsx";
import { useSecretScopes, type SecretTarget } from "./scopes.ts";
import "./import.css";

type ReviewRow = SecretEnvReviewEntry & { included: boolean; mode: SecretMode; hosts: string[] };
const publicName = /^(?:VITE_|NEXT_PUBLIC_|EXPO_PUBLIC_|PUBLIC_)/;
const isStandIn = (value: string) => /vsec_[a-z0-9]{24,}/i.test(value) || /^\[secret:[A-Z_][A-Z0-9_]*\]$/.test(value);
const sameTarget = (row: SecretTarget | SecretMetadata, target: SecretTarget) =>
  row.scope === target.scope && (row.projectId ?? undefined) === target.projectId;
const priority = (target: SecretTarget | SecretMetadata) =>
  target.scope === "organization" ? 0 : target.scope === "project" ? 1 : target.projectId ? 3 : 2;

function lockedReason(row: ReviewRow) {
  if (publicName.test(row.name)) return "Built into the browser app";
  if (suggestSecret(row.name, row.value).hosts.some(neverBrokeredHost))
    return "Model provider key · never sent only to hosts";
  if (row.value && !secretBrokerValue.safeParse(row.value).success) return "This value must be visible to the app";
  return null;
}
function skippedReason(row: ReviewRow) {
  if (!row.validName) return "Not a valid name";
  if (row.duplicate) return "Appears twice; the last one is used";
  if (!row.value) return "Empty in the file";
  if (isStandIn(row.value)) return "A Veltic stand-in, not a value";
  return null;
}
function why(row: ReviewRow) {
  const provider =
    KNOWN_SECRET_PROVIDERS.find((item) => item.names.test(row.name)) ??
    KNOWN_SECRET_PROVIDERS.find((item) => item.prefix?.test(row.value));
  if (!provider)
    return row.mode === "brokered" && row.hosts.length
      ? "Unknown name · sent only to the hosts you chose"
      : "Unknown name · visible to the app until you add a host";
  if (/^(?:postgres(?:ql)?|mysql|redis):\/\//.test(row.value) || /DATABASE|DB_URL/.test(row.name))
    return "Database URL";
  if (provider.name === "Stripe") {
    const prefix = /^(sk_live_|sk_test_|rk_live_|rk_test_)/.exec(row.value)?.[0];
    if (prefix) return `Stripe · from the ${prefix} prefix`;
  }
  return `${provider.name} · from the ${provider.names.test(row.name) ? "name" : "key prefix"}`;
}
function prepareRows(entries: SecretEnvReviewEntry[]): ReviewRow[] {
  return entries.map((entry) => {
    const suggestion = suggestSecret(entry.name, entry.value);
    const row = { ...entry, included: true, mode: suggestion.mode, hosts: suggestion.hosts };
    if (lockedReason(row)) row.mode = "app";
    row.included = !skippedReason(row);
    return row;
  });
}
function valueHint(value: string) {
  if (!value) return "Empty";
  if (value.includes("\n")) return `${value.split("\n").length} lines`;
  return value.length >= 16 ? `ends ${value.slice(-4)}` : "Value set";
}

export function SecretImportDialog({
  target: initialTarget,
  projectId,
  onClose,
  onSaved,
  requestedNames,
  requestedHosts,
  confirmedHosts,
  egressPolicy,
  requestedDeliveries,
}: {
  target: SecretTarget;
  projectId?: string;
  onClose: () => void;
  onSaved?: () => void;
  requestedNames?: string[];
  requestedHosts?: Record<string, string[]>;
  confirmedHosts?: Record<string, string[]>;
  egressPolicy?: SandboxEgressPolicy;
  requestedDeliveries?: Record<string, SecretFileDelivery>;
}) {
  const scopes = useSecretScopes(projectId ?? initialTarget.projectId);
  const [target, setTarget] = useState(initialTarget);
  const [text, setText] = useState(() => requestedNames?.map((name) => `${name}=`).join("\n") ?? "");
  const [rows, setRows] = useState<ReviewRow[] | null>(null);
  const [problems, setProblems] = useState<SecretEnvParseProblem[]>([]);
  const [baseline, setBaseline] = useState<SecretMetadata[] | null>(null);
  const [message, setMessage] = useState("");
  const [conflictName, setConflictName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const includeAll = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const metadata = useSecrets(target.projectId);
  const mutation = useSetManySecrets();
  const notify = useNotify();
  const { person } = usePeople();
  const projects = useProjects().data ?? [];
  const organization = useOrg().data;
  const selected = rows?.filter((row) => row.included && !skippedReason(row)) ?? [];
  const selectable = rows?.filter((row) => !skippedReason(row)) ?? [];
  const savedRows = baseline ?? [];
  const replacements = selected.filter((row) =>
    savedRows.some((item) => item.name === row.name && sameTarget(item, target)),
  );

  const reviewing = rows !== null;
  useEffect(() => {
    if (includeAll.current)
      includeAll.current.indeterminate = selected.length > 0 && selected.length < selectable.length;
  }, [selected.length, selectable.length]);
  useEffect(() => {
    if (reviewing) reviewHeading.current?.focus();
    else textarea.current?.focus();
  }, [reviewing]);

  const refreshBaseline = async (nextTarget: SecretTarget) => {
    try {
      const data = await queryClient.fetchQuery(
        trpc.secrets.list.queryOptions(nextTarget.projectId ? { projectId: nextTarget.projectId } : {}),
      );
      setBaseline(data);
    } catch {
      setMessage("Secrets could not load. Try again.");
    }
  };

  const update = (line: number, patch: Partial<ReviewRow>) => {
    setRows((current) => current?.map((row) => (row.line === line ? { ...row, ...patch } : row)) ?? null);
    setMessage("");
  };
  const review = () => {
    if (!text.trim()) {
      setMessage("Paste a .env file to review.");
      textarea.current?.focus();
      return;
    }
    if (text.length > 1048576) {
      setMessage("Choose a .env file up to 1 MB.");
      return;
    }
    const parsed = parseSecretEnvReview(text);
    setRows(
      prepareRows(parsed.entries)
        .map((row) => ({ ...row, hosts: requestedNames ? (confirmedHosts?.[row.name] ?? []) : row.hosts }))
        .map((row) => ({
          ...row,
          included: row.included && (!requestedNames || requestedNames.includes(row.name)),
        })),
    );
    setProblems(parsed.problems);
    setBaseline(metadata.isSuccess && !metadata.isFetching ? metadata.data : null);
    setText("");
    setMessage("");
    if (fileInput.current) fileInput.current.value = "";
    if (!metadata.isSuccess || metadata.isFetching) void refreshBaseline(target);
  };
  const fixName = (line: number) => {
    setRows((current) => {
      if (!current) return current;
      const fixed = current.map((row) =>
        row.line === line && row.suggestedName
          ? {
              ...row,
              name: row.suggestedName,
              validName: true,
              suggestedName: undefined,
            }
          : { ...row },
      );
      const seen = new Set<string>();
      for (const row of fixed.toReversed()) {
        row.duplicate = seen.has(row.name);
        seen.add(row.name);
        if (row.line === line) {
          const suggestion = suggestSecret(row.name, row.value);
          row.mode = suggestion.mode;
          row.hosts = requestedNames ? (confirmedHosts?.[row.name] ?? []) : suggestion.hosts;
          if (lockedReason(row)) row.mode = "app";
          row.included = !skippedReason(row);
        }
        if (row.duplicate) row.included = false;
      }
      return fixed;
    });
  };
  const save = async () => {
    if (mutation.isPending || !selected.length || !baseline) return;
    if (selected.length > 200) {
      setMessage("Choose up to 200 secrets to save at once.");
      return;
    }
    const invalid = selected.find(
      (row) => secretBindingIssue(row.mode, row.hosts) || !secretHosts.safeParse(row.hosts).success,
    );
    if (invalid) {
      setMessage(`${invalid.name}: add a host, or choose Visible to the app.`);
      document.getElementById(`secret-import-mode-${invalid.line}`)?.focus();
      return;
    }
    setMessage("");
    try {
      await mutation.mutateAsync({
        ...target,
        items: selected.map((row) => {
          const existing = savedRows.find((item) => item.name === row.name && sameTarget(item, target));
          return {
            name: row.name,
            value: row.value,
            mode: row.mode,
            hosts: row.hosts,
            ...(requestedDeliveries?.[row.name] ? { delivery: requestedDeliveries[row.name] } : {}),
            ...(existing ? { expectedRevision: existing.revision } : {}),
          };
        }),
      });
      const scopeName =
        target.scope === "organization"
          ? organization?.name
          : target.projectId
            ? projects.find((project) => project.id === target.projectId)?.name
            : "your personal secrets";
      notify(
        `${selected.length} secret${selected.length === 1 ? "" : "s"} saved to ${scopeName ?? scopes.label(target)}.`,
      );
      setRows(null);
      setText("");
      mutation.reset();
      onSaved?.();
      onClose();
    } catch (error) {
      mutation.reset();
      if (!isCode(error, "PRECONDITION_FAILED", "CONFLICT")) {
        setMessage("Nothing was saved. Try again.");
        return;
      }
      const fresh = await metadata.refetch();
      const changed = selected.find((row) => {
        const before = savedRows.find((item) => item.name === row.name && sameTarget(item, target));
        const after = fresh.data?.find((item) => item.name === row.name && sameTarget(item, target));
        return before?.revision !== after?.revision;
      });
      const current = fresh.data?.find((item) => item.name === changed?.name && sameTarget(item, target));
      const author = person(current?.updatedBy)?.name ?? "Someone";
      setConflictName(changed?.name ?? selected[0]!.name);
      setMessage(
        `${author} changed ${changed?.name ?? selected[0]!.name} while you were reviewing. Check its row, then save again.`,
      );
      setBaseline(fresh.data ?? null);
    }
  };

  return (
    <form
      className="secret-import"
      aria-label="Paste a .env file"
      onSubmit={(event) => {
        event.preventDefault();
        if (rows) void save();
        else review();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          if (rows) void save();
          else review();
        }
      }}
    >
      <div className="secret-import-content">
        {rows === null ? (
          <>
            <p className="st-intro">
              Veltic reads each line and suggests how agents should use it. Nothing is saved until you choose Save.
            </p>
            {requestedNames && (
              <p className="st-help">
                Requested: {requestedNames.join(", ")}. Matching names are selected in the review.
              </p>
            )}
            <label className="field">
              <span>.env contents</span>
              <textarea
                ref={textarea}
                data-autofocus
                rows={10}
                value={text}
                onChange={(event) => setText(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-describedby="secret-import-local-note"
              />
            </label>
            <p className="secret-import-local-note" id="secret-import-local-note">
              Values stay in this form until you save. Closing it clears them.
            </p>
            <input
              type="file"
              ref={fileInput}
              hidden
              accept=".env,.txt,text/plain"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 1048576) {
                  setMessage("Choose a .env file up to 1 MB.");
                  return;
                }
                try {
                  setText(await file.text());
                  setMessage("");
                } catch {
                  setMessage("The file couldn't be read. Try again.");
                }
              }}
            />
            <button type="button" className="button small" onClick={() => fileInput.current?.click()}>
              Choose file
            </button>
          </>
        ) : (
          <>
            <h3 className="secret-import-review-heading" ref={reviewHeading} tabIndex={-1}>
              Review secrets
            </h3>
            <div className="secret-import-summary">
              <label className="field">
                <span>Save to</span>
                <select
                  aria-label="Save to"
                  value={scopes.key(target)}
                  disabled={mutation.isPending}
                  onChange={(event) => {
                    const option = scopes.options.find((item) => item.key === event.target.value);
                    if (option) {
                      setTarget(option.target);
                      setBaseline(null);
                      setMessage("");
                      setConflictName("");
                      void refreshBaseline(option.target);
                    }
                  }}
                >
                  {scopes.options.map((option) => (
                    <option key={option.key} value={option.key}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
              <p role="status">
                {rows.length} found · {selected.length} selected · {replacements.length} replace current values ·{" "}
                {rows.length - selected.length} skipped
              </p>
            </div>
            {problems.map((problem) => (
              <p key={problem.line} className="notice secret-import-warning" role="status">
                Line {problem.line} couldn't be read: {problem.reason}. The other lines are below.
              </p>
            ))}
            {metadata.isError && (
              <p role="alert">
                Secrets could not load.{" "}
                <button className="text-button" type="button" onClick={() => void refreshBaseline(target)}>
                  Try again
                </button>
              </p>
            )}
            {!metadata.isSuccess && !metadata.isError && <p role="status">Loading secrets…</p>}
            {rows.length === 0 && <p>No secrets found. Go back and paste a .env file with NAME=value assignments.</p>}
            {rows.length > 0 && (
              <table className="secret-import-table" aria-label="Review imported secrets">
                <thead>
                  <tr>
                    <th scope="col">
                      <label className="secret-import-checkbox">
                        <input
                          ref={includeAll}
                          type="checkbox"
                          aria-label="Include all secrets"
                          checked={selectable.length > 0 && selected.length === selectable.length}
                          disabled={!selectable.length || mutation.isPending}
                          onChange={(event) =>
                            setRows(
                              (current) =>
                                current?.map((row) => ({
                                  ...row,
                                  included: event.target.checked && !skippedReason(row),
                                })) ?? null,
                            )
                          }
                        />
                      </label>
                    </th>
                    <th scope="col">Name</th>
                    <th scope="col">Value</th>
                    <th scope="col">How agents use it</th>
                    <th scope="col">Sent only to</th>
                  </tr>
                </thead>
                {rows.map((row) => {
                  const skipped = skippedReason(row);
                  const locked = lockedReason(row);
                  const existing = savedRows.find((item) => item.name === row.name && sameTarget(item, target));
                  const broader = savedRows
                    .filter((item) => item.name === row.name && priority(item) < priority(target))
                    .sort((a, b) => priority(b) - priority(a))[0];
                  const narrower = savedRows.filter(
                    (item) => item.name === row.name && priority(item) > priority(target),
                  );
                  const suggestion = suggestSecret(row.name, row.value);
                  return (
                    <tbody
                      key={row.line}
                      data-testid={`secret-import-row-${row.line}`}
                      data-skipped={Boolean(skipped)}
                      data-conflict={conflictName === row.name}
                    >
                      <tr>
                        <td className="secret-import-include">
                          <label className="secret-import-checkbox">
                            <input
                              type="checkbox"
                              aria-label={`Include ${row.name}`}
                              checked={row.included && !skipped}
                              disabled={Boolean(skipped) || mutation.isPending}
                              onChange={(event) => update(row.line, { included: event.target.checked })}
                            />
                          </label>
                        </td>
                        <th scope="row" className="secret-import-name">
                          <code title={row.name}>{row.name}</code>
                        </th>
                        <td className="secret-import-value">
                          <span className="secret-import-phone-label">Value</span>
                          {valueHint(row.value)}
                        </td>
                        <td className="secret-import-mode">
                          <label className="secret-import-phone-label" htmlFor={`secret-import-mode-${row.line}`}>
                            How agents use it
                          </label>
                          <select
                            id={`secret-import-mode-${row.line}`}
                            aria-label={`How agents use ${row.name}`}
                            value={row.mode}
                            disabled={Boolean(skipped || locked) || mutation.isPending}
                            onChange={(event) => update(row.line, { mode: event.target.value as SecretMode })}
                          >
                            <option value="brokered" disabled={Boolean(locked)}>
                              Sent only to hosts
                            </option>
                            <option value="app">Visible to the app</option>
                          </select>
                        </td>
                        <td className="secret-import-hosts">
                          {(requestedHosts?.[row.name] ?? []).map((host) => {
                            const blocked = !egressPolicy || !secretHostAllowed(egressPolicy, target.scope, host);
                            return (
                              <div key={host}>
                                <label className="secret-import-checkbox">
                                  <input
                                    type="checkbox"
                                    aria-label={`Allow ${host} for ${row.name}`}
                                    checked={row.hosts.includes(host)}
                                    disabled={blocked || mutation.isPending || Boolean(skipped)}
                                    onChange={(event) =>
                                      update(row.line, {
                                        hosts: event.target.checked
                                          ? [...row.hosts, host]
                                          : row.hosts.filter((value) => value !== host),
                                      })
                                    }
                                  />
                                  <code>{host}</code>
                                </label>
                                {blocked && (
                                  <p className="st-help">
                                    Your organization allows only the hosts in Organization → Network.
                                  </p>
                                )}
                              </div>
                            );
                          })}
                          {row.mode === "app" && row.hosts.length > 0 && (
                            <span className="st-help">The app may call {row.hosts.join(", ")}</span>
                          )}
                          {row.mode === "brokered" && !skipped && (
                            <div role="group" aria-label={`Sent only to for ${row.name}`}>
                              <span className="secret-import-phone-label">Sent only to</span>
                              <HostField
                                compact
                                label={`Sent only to for ${row.name}`}
                                hosts={row.hosts}
                                onChange={(hosts) => update(row.line, { hosts })}
                                suggestions={suggestion.hosts.filter((host) => !neverBrokeredHost(host))}
                                provider={KNOWN_SECRET_PROVIDERS.find((item) => item.names.test(row.name))?.name}
                              />
                            </div>
                          )}
                        </td>
                      </tr>
                      <tr className="secret-import-note-row">
                        <td colSpan={5}>
                          <div className="secret-import-notes">
                            {skipped ? <span>{skipped}</span> : <span>{why(row)}</span>}
                            {row.suggestedName && (
                              <button
                                type="button"
                                className="text-button"
                                disabled={mutation.isPending}
                                onClick={() => fixName(row.line)}
                              >
                                Use {row.suggestedName}
                              </button>
                            )}
                            {!skipped && locked && <span>{locked}</span>}
                            {!skipped && existing && (
                              <span className="secret-import-warning">
                                Replaces your current value{existing.hint ? ` (ends ${existing.hint})` : ""}
                              </span>
                            )}
                            {!skipped && broader && (
                              <span>
                                Overrides{" "}
                                {broader.scope === "organization"
                                  ? (organization?.name ?? "the organization")
                                  : broader.scope === "project"
                                    ? (projects.find((project) => project.id === broader.projectId)?.name ??
                                      "the project")
                                    : "your personal"}
                                {broader.scope !== "personal" ? "'s" : ""} value
                              </span>
                            )}
                            {!skipped &&
                              narrower
                                .filter((item) => item.scope === "project")
                                .map((item) => (
                                  <span key={item.id} className="secret-import-warning">
                                    {projects.find((project) => project.id === item.projectId)?.name ?? "The project"}'s
                                    own value still wins in{" "}
                                    {projects.find((project) => project.id === item.projectId)?.name ?? "that project"}
                                  </span>
                                ))}
                          </div>
                        </td>
                      </tr>
                    </tbody>
                  );
                })}
              </table>
            )}
          </>
        )}
        {message && (
          <p className="secret-import-error" role="alert" tabIndex={-1}>
            {message}
          </p>
        )}
      </div>
      <div className="secret-footer secret-import-footer">
        {rows && (
          <button
            type="button"
            className="button ghost secret-import-back"
            disabled={mutation.isPending}
            onClick={() => {
              setRows(null);
              setText("");
              setProblems([]);
              setBaseline(null);
              setMessage("");
              setConflictName("");
              mutation.reset();
            }}
          >
            Back
          </button>
        )}
        <button type="button" className="button" disabled={mutation.isPending} onClick={onClose}>
          Cancel
        </button>
        <button
          type="submit"
          className="button primary"
          disabled={mutation.isPending || Boolean(rows && (!selected.length || !baseline))}
        >
          {mutation.isPending
            ? "Saving…"
            : rows
              ? `Save ${selected.length} secret${selected.length === 1 ? "" : "s"}`
              : "Review"}
        </button>
      </div>
    </form>
  );
}
