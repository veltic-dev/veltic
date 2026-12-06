import { plural } from "../../lib/format.ts";
import {
  hostIdOf,
  neverBrokeredHost,
  networkRequestsOf,
  secretBrokerValue,
  secretHostAllowed,
  secretValue,
  type AgentEvent,
  type SecretMode,
  type SecretRequest,
  type Workspace,
} from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useProject } from "../../lib/session.ts";
import { useSandboxSettings } from "../sandboxes/data.ts";
import { NetworkAccess } from "./network-access.tsx";
import { body } from "../agents/hooks.ts";
import { useConfirmSecretQuestion, useSecrets } from "./data.ts";
import { isSecretStandIn, ModeFields, secretSuggestion, ValueField } from "./fields.tsx";
import { SecretImportDialog } from "./import.tsx";
import { secretRequests } from "./question.tsx";
import { type SecretTarget, useSecretScopes } from "./scopes.ts";
import "./keys-panel.css";

export function latestKeysQuestion(events: AgentEvent[] | undefined) {
  return events?.findLast(
    (event) =>
      event.kind === "question" && (secretRequests(event).length > 0 || networkRequestsOf(event.data).length > 0),
  );
}
export const keysRevision = (event: AgentEvent) => Number(event.data.requestRevision ?? event.seq);
type Row = { value: string; mode: SecretMode; hosts: string[]; change: boolean };
const describeMode = (row: { hosts?: string[] | undefined }) =>
  row.hosts?.length ? `${row.hosts.join(", ")} allowed` : "visible to the app";
const source = (found: NonNullable<SecretRequest["foundIn"]>[number]) =>
  `${found.path}${found.line ? `:${found.line}` : ""}`;

export function KeysPanel({ w, question, onClose }: { w: Workspace; question: AgentEvent; onClose: () => void }) {
  const requests = secretRequests(question);
  const network = networkRequestsOf(question.data);
  const settled =
    body(w).answered?.[String(question.seq)] !== undefined &&
    !body(w).keysSkipped?.length &&
    question.data.skipped !== true;
  const settings = useSandboxSettings(w.id);
  const [selectedHosts, setSelectedHosts] = useState<string[]>([]);
  const networkAnswer = network.length
    ? {
        network: settings.data?.policy.allowWorkspaceExtensions ? selectedHosts : [],
        networkExpectedRevision: settings.data?.revision,
      }
    : {};
  const metadata = useSecrets(undefined, w.id);
  const scopes = useSecretScopes(w.projectId);
  const project = useProject(w.projectId);
  const confirm = useConfirmSecretQuestion();
  const dialog = useDialog();
  const device = Boolean(hostIdOf(body(w)));
  const [target, setTarget] = useState<SecretTarget>({ scope: "personal", projectId: w.projectId });
  const initialRow = (request: SecretRequest): Row => {
    const suggestion = secretSuggestion(request.name, "");
    return {
      value: "",
      mode:
        device || suggestion.publicName || suggestion.neverBrokered || request.hosts?.some(neverBrokeredHost)
          ? "app"
          : (request.mode ?? (request.hosts?.length ? "brokered" : suggestion.mode)),
      hosts: [],
      change: false,
    };
  };
  const [rows, setRows] = useState<Record<string, Row>>(() =>
    Object.fromEntries(requests.map((request) => [request.name, initialRow(request)])),
  );
  const [error, setError] = useState("");
  const [invalidName, setInvalidName] = useState("");
  const errorSummary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!error) return;
    if (invalidName)
      panel.current?.querySelector<HTMLInputElement>(`[data-key-name="${invalidName}"] input[name="value"]`)?.focus();
    else errorSummary.current?.focus();
  }, [error, invalidName]);
  const [phone, setPhone] = useState(() => matchMedia("(max-width: 760px)").matches);
  const panel = useRef<HTMLFormElement>(null);
  const saved = (name: string) => metadata.data?.find((item) => item.name === name && item.effective);
  const missing = requests.filter((request) => !saved(request.name));
  const options = scopes.options.filter(
    (option) => option.target.projectId === w.projectId && ["personal", "project"].includes(option.target.scope),
  );
  const update = (name: string, patch: Partial<Row>) =>
    setRows((current) => ({
      ...current,
      [name]: { ...(current[name] ?? initialRow(requests.find((request) => request.name === name)!)), ...patch },
    }));
  useEffect(() => {
    const media = matchMedia("(max-width: 760px)");
    const change = () => setPhone(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (!phone) return;
    const before = document.activeElement as HTMLElement | null;
    const inert: Array<[HTMLElement, boolean]> = [];
    let current: HTMLElement | null = panel.current;
    while (current?.parentElement) {
      for (const sibling of current.parentElement.children) {
        if (sibling !== current && sibling instanceof HTMLElement && sibling.tagName !== "DIALOG") {
          inert.push([sibling, sibling.inert]);
          sibling.setAttribute("inert", "");
        }
      }
      current = current.parentElement;
      if (current === document.body) break;
    }
    panel.current?.focus();
    return () => {
      for (const [element, previous] of inert) {
        if (previous) element.setAttribute("inert", "");
        else element.removeAttribute("inert");
      }
      before?.focus({ preventScroll: true });
    };
  }, [phone]);
  const confirmation = { questionId: `${w.id}:${question.seq}`, expectedRevision: keysRevision(question) };
  const save = async () => {
    if (confirm.isPending) return;
    const filled = requests.filter((request) => rows[request.name]?.value.trim());
    if (!filled.length && !network.length) return;
    for (const request of filled) {
      const row = rows[request.name]!;
      if (isSecretStandIn(row.value) || !secretValue.safeParse(row.value.trim()).success) {
        setInvalidName(request.name);
        setError(`${request.name}: paste a real value up to 64 KB, without null characters.`);
        return;
      }
      if (row.mode === "brokered" && (!row.hosts.length || !secretBrokerValue.safeParse(row.value.trim()).success)) {
        setInvalidName(request.name);
        setError(`${request.name}: add a host, or choose Visible to the app.`);
        update(request.name, { change: true });
        return;
      }
    }
    setError("");
    setInvalidName("");
    try {
      await confirm.mutateAsync({
        ...confirmation,
        ...networkAnswer,
        ...target,
        scope: target.scope === "project" ? "project" : "personal",
        items: filled.length
          ? filled.map((request) => {
              const row = rows[request.name]!;
              const existing = metadata.data?.find(
                (item) =>
                  item.name === request.name && item.scope === target.scope && item.projectId === target.projectId,
              );
              return {
                name: request.name,
                value: request.delivery ? row.value : row.value.trim(),
                ...(request.delivery ? { delivery: request.delivery } : {}),
                mode: row.mode,
                hosts: row.hosts,
                ...(existing ? { expectedRevision: existing.revision } : {}),
              };
            })
          : undefined,
      });
      setRows((current) =>
        Object.fromEntries(Object.entries(current).map(([name, row]) => [name, { ...row, value: "" }])),
      );
      confirm.reset();
      onClose();
    } catch {
      confirm.reset();
      setError("Keys were not saved. The request may have changed. Review these rows and try again.");
    }
  };
  const continueAgent = async () => {
    try {
      await confirm.mutateAsync({ ...confirmation, ...networkAnswer });
      confirm.reset();
      onClose();
    } catch {
      confirm.reset();
      setError("The agent could not continue. Try again.");
    }
  };
  const skip = async () => {
    try {
      await confirm.mutateAsync({ ...confirmation, skip: true });
      confirm.reset();
      onClose();
    } catch {
      confirm.reset();
      setError("The agent could not continue. Try again.");
    }
  };
  const paste = () =>
    dialog.open({
      title: "Paste a .env file",
      className: "secret-dialog secret-import-dialog",
      body: (
        <SecretImportDialog
          target={target}
          projectId={w.projectId}
          requestedNames={missing.map((item) => item.name)}
          requestedDeliveries={Object.fromEntries(
            requests.flatMap((request) => (request.delivery ? [[request.name, request.delivery]] : [])),
          )}
          requestedHosts={Object.fromEntries(
            requests.map((request) => [
              request.name,
              request.hosts?.length ? request.hosts : secretSuggestion(request.name, "").hosts,
            ]),
          )}
          confirmedHosts={Object.fromEntries(
            requests.map((request) => [request.name, rows[request.name]?.hosts ?? []]),
          )}
          egressPolicy={settings.data?.policy}
          onClose={dialog.close}
          onSaved={() => {
            void confirm
              .mutateAsync({ ...confirmation, ...networkAnswer })
              .then(() => {
                confirm.reset();
                onClose();
              })
              .catch(() => {
                confirm.reset();
                setError("Keys saved. Add the remaining keys or choose Skip for now.");
              });
          }}
        />
      ),
    });
  return (
    <form
      ref={panel}
      className="keys-panel"
      role={phone ? "dialog" : "region"}
      aria-modal={phone || undefined}
      aria-labelledby="keys-title"
      tabIndex={-1}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (phone && event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
        if (!phone || event.key !== "Tab") return;
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), select:not(:disabled), summary",
          ),
        ].filter((element) => element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <header className="keys-heading">
        <div>
          <span className="keys-eyebrow">
            <Icon name="key" size={14} /> App configuration
          </span>
          <h2 id="keys-title">
            {missing.length
              ? `${project?.name ?? w.name} needs ${missing.length} ${missing.length === 1 ? "key" : "keys"} to run`
              : network.length
                ? `${project?.name ?? w.name}${settled ? " app access" : " needs network access"}`
                : `Keys added to ${project?.name ?? w.name}`}
          </h2>
        </div>
        <button type="button" className="icon-button keys-close" aria-label="Close keys" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="keys-panel-scroll">
        <p className="keys-intro">
          Values go to Veltic's encrypted store. This conversation only keeps their names and destinations.
        </p>
        {metadata.isPending && <p role="status">Loading saved keys…</p>}
        {metadata.isError && (
          <p className="secret-error" role="alert">
            Saved keys could not load.{" "}
            <button type="button" className="text-button" onClick={() => void metadata.refetch()}>
              Try again
            </button>
          </p>
        )}
        <div className="keys-rows">
          {requests.map((request) => {
            const row = rows[request.name] ?? initialRow(request);
            const existing = saved(request.name);
            const publicName = secretSuggestion(request.name, "").publicName;
            const modelHost =
              request.hosts?.some(neverBrokeredHost) || secretSuggestion(request.name, "").neverBrokered;
            const reason = modelHost
              ? "coding tools reach their models directly"
              : /broker|egress|proxy/i.test(request.reason ?? "")
                ? "no destination host detected"
                : request.reason;
            return (
              <section className="keys-row" key={request.name} aria-label={request.name} data-key-name={request.name}>
                <div className="keys-name">
                  <code>{request.name}</code>
                  <span className={`product-tag ${request.optional ? "" : "keys-required"}`}>
                    {request.optional ? "Optional" : "Required"}
                  </span>
                </div>
                <p className="keys-why">{request.why}</p>
                {request.delivery ? (
                  <p className="keys-found">
                    File:{" "}
                    <code>
                      {request.delivery.repo ? `${request.delivery.repo}/` : ""}
                      {request.delivery.path}
                    </code>
                  </p>
                ) : null}
                {request.foundIn?.length ? (
                  <div className="keys-found">
                    Found in <code>{source(request.foundIn[0]!)}</code>
                    {request.foundIn.length > 1 && (
                      <details>
                        <summary>{plural(request.foundIn.length - 1, "more place")}</summary>
                        {request.foundIn.slice(1).map((found, i) => (
                          <code key={i}>{source(found)}</code>
                        ))}
                      </details>
                    )}
                  </div>
                ) : null}
                {existing ? (
                  <p className="keys-added">
                    <Icon name="check" size={13} /> Added · {describeMode(existing)}
                  </p>
                ) : (
                  <>
                    <div className="keys-mode">
                      {row.mode === "brokered"
                        ? row.hosts.length
                          ? `Sent only to ${row.hosts.join(", ")}`
                          : "Choose destination hosts"
                        : `Visible to the app${row.hosts.length ? ` · the app may call ${row.hosts.join(", ")}` : ""}`}
                      {publicName ? (
                        <span> · built into the browser app</span>
                      ) : reason && row.mode === "app" ? (
                        <span> · {reason}</span>
                      ) : null}{" "}
                      ·{" "}
                      <button
                        type="button"
                        className="text-button"
                        aria-label={`Change mode for ${request.name}`}
                        aria-expanded={row.change}
                        onClick={() => update(request.name, { change: !row.change })}
                      >
                        Change
                      </button>
                    </div>
                    {(request.hosts?.length ? request.hosts : secretSuggestion(request.name, row.value).hosts).map(
                      (host) => {
                        const blocked = !settings.data || !secretHostAllowed(settings.data.policy, target.scope, host);
                        return (
                          <div key={host} className="keys-network-row">
                            <label className="keys-network-host">
                              <input
                                type="checkbox"
                                aria-label={`Allow ${host} for ${request.name}`}
                                checked={row.hosts.includes(host)}
                                disabled={blocked || confirm.isPending}
                                onChange={(event) =>
                                  update(request.name, {
                                    hosts: event.target.checked
                                      ? [...row.hosts, host]
                                      : row.hosts.filter((value) => value !== host),
                                  })
                                }
                              />
                              <code>{host}</code>
                            </label>
                            {blocked && settings.data && (
                              <p className="st-help">
                                Your organization allows only the hosts in Organization → Network.
                              </p>
                            )}
                          </div>
                        );
                      },
                    )}
                    {row.change && (
                      <ModeFields
                        name={request.name}
                        value={row.value}
                        mode={row.mode}
                        hosts={row.hosts}
                        onMode={(mode) => update(request.name, { mode: publicName || device ? "app" : mode })}
                        onHosts={(hosts) => update(request.name, { hosts })}
                      />
                    )}
                    {modelHost && (
                      <p className="st-help">
                        Coding tools reach their models directly. Veltic never intercepts that traffic.
                      </p>
                    )}
                    {publicName && (
                      <p className="keys-public">
                        Public configuration. Everyone using the browser app can read this value.
                      </p>
                    )}
                    <ValueField
                      label={`Value for ${request.name}`}
                      value={row.value}
                      onChange={(value) => update(request.name, { value })}
                      error={invalidName === request.name ? error : undefined}
                      allowFile={false}
                      preserveWhitespace={Boolean(request.delivery)}
                    />
                  </>
                )}
              </section>
            );
          })}
        </div>
        {network.length > 0 &&
          (settings.isPending ? (
            <p role="status">Loading network policy…</p>
          ) : settings.isError ? (
            <p className="secret-error" role="alert">
              Network policy could not load.{" "}
              <button className="text-button" type="button" onClick={() => void settings.refetch()}>
                Try again
              </button>
            </p>
          ) : (
            <NetworkAccess
              requests={network}
              projectName={project?.name ?? w.name}
              selected={settled ? settings.data.allowances : selectedHosts}
              onChange={setSelectedHosts}
              extensions={settings.data.policy.allowWorkspaceExtensions}
              allowedHosts={settings.data.policy.allowedHosts}
              workspaceHosts={settings.data.allowances}
              settled={settled}
              disabled={confirm.isPending || settled}
            />
          ))}
        {missing.length > 0 && (
          <label className="field keys-scope">
            <span>Save to</span>
            <select
              value={scopes.key(target)}
              onChange={(event) => setTarget(options.find((option) => option.key === event.target.value)!.target)}
            >
              {options.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.target.scope === "personal"
                    ? `Only you in ${project?.name ?? "this project"}`
                    : `${project?.name ?? "This project"} · members' agents and desks`}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && !invalidName && (
          <p ref={errorSummary} className="secret-error" role="alert" tabIndex={-1}>
            {error}
          </p>
        )}
      </div>
      <footer className="keys-footer">
        {settled || (missing.length === 0 && !network.length) ? (
          <button
            type="button"
            className="button primary"
            disabled={confirm.isPending}
            onClick={() => {
              if (body(w).answered?.[String(question.seq)] === undefined) void continueAgent();
              else onClose();
            }}
          >
            {body(w).answered?.[String(question.seq)] === undefined ? "Continue agent" : "Done"}
          </button>
        ) : (
          <>
            <button
              className="button primary"
              disabled={
                confirm.isPending ||
                !metadata.isSuccess ||
                (network.length > 0 && !settings.isSuccess) ||
                (!network.length && !Object.values(rows).some((row) => row.value.trim()))
              }
            >
              {confirm.isPending ? "Saving…" : "Save keys"}
            </button>
            {missing.length > 0 && (
              <button
                className="button"
                type="button"
                onClick={paste}
                disabled={confirm.isPending || (network.length > 0 && !settings.isSuccess)}
              >
                Paste .env
              </button>
            )}
            <button
              className="button ghost keys-skip"
              type="button"
              onClick={() => void skip()}
              disabled={confirm.isPending}
            >
              Skip for now
            </button>
          </>
        )}
      </footer>
    </form>
  );
}
