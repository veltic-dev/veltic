import { useQuery } from "@tanstack/react-query";
import {
  egressHostname,
  hostIdOf,
  sandboxDatabases,
  type AgentEvent,
  type KnownHost,
  type SandboxDataDeclaration,
} from "@veltic/shared";
import { useCallback, useRef, useState } from "react";
import { trpc } from "../../lib/api.ts";
import { relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { body } from "../agents/hooks.ts";
import { useRealtimeScopes } from "../realtime/data.ts";
import {
  useNetworkEvents,
  useSandboxBackups,
  useSandboxMutation,
  useSandboxRestores,
  useSandboxSettings,
} from "../sandboxes/data.ts";
import { errorMessage } from "./data.ts";
import { blockedHostname } from "../sandboxes/network-events.ts";
import { StField, useNow } from "./parts.tsx";
import { AgentSecrets, SecretNetworkHosts } from "../secrets/agent-runtime.tsx";

export { blockedHostname } from "../sandboxes/network-events.ts";
function bytes(value: number | undefined | null) {
  if (value == null) return "Size not recorded";
  if (value < 1024) return `${value} B`;
  return value < 1024 * 1024 ? `${(value / 1024).toFixed(1)} KB` : `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
const at = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
function useWritable(workspaceId: string) {
  const workspace = useQuery({ ...trpc.agents.get.queryOptions({ workspaceId }), refetchInterval: false });
  const me = useMe();
  const project = useProject(workspace.data?.projectId);
  const writable =
    me.data?.role !== "viewer" && (project?.currentRole === "admin" || project?.currentRole === "member");
  return { workspace, writable };
}

export function BlockedHostNotice({ event, workspaceId }: { event: AgentEvent; workspaceId: string }) {
  const hostname = blockedHostname(event);
  const settings = useSandboxSettings(workspaceId);
  const allow = useSandboxMutation("allow", workspaceId);
  const notify = useNotify();
  const removing = allow.isPending && allow.variables?.allowed === false;
  const { writable, workspace } = useWritable(workspaceId);
  const allowed =
    hostname &&
    ((settings.data?.policy.allowWorkspaceExtensions && settings.data.allowances.includes(hostname)) ||
      settings.data?.policy.allowedHosts.includes(hostname));
  if (!hostname) return null;
  const knownHost = event.data.knownHost as KnownHost | undefined;
  const known = typeof knownHost?.label === "string" ? knownHost.label : null;
  const safe = knownHost?.safeToKeepBlocked === true;
  const count = Number(event.data.count ?? 1);
  const disabled =
    !writable ||
    !settings.data ||
    !settings.data.policy.allowWorkspaceExtensions ||
    Boolean(workspace.data && hostIdOf(body(workspace.data)));
  return (
    <div
      className={`chat-event blocked-host${known ? " known-host" : ""}`}
      role="group"
      aria-label={`Blocked request to ${hostname}`}
    >
      <p>
        <Icon name="globe" size={13} />
        <span>
          {known ? (
            <>
              Blocked {known} (<span className="mono">{hostname}</span>) · {count} {count === 1 ? "time" : "times"}
              {safe && " · safe to keep blocked"}
            </>
          ) : (
            <>
              Veltic · Blocked {count} {count === 1 ? "request" : "requests"} to{" "}
              <span className="mono">{hostname}</span>
            </>
          )}
        </span>
      </p>
      {!known && typeof event.data.reason === "string" && <p className="meta">{event.data.reason}</p>}
      <button
        className={known ? "text-button" : "button small ghost"}
        disabled={Boolean(disabled || allowed || allow.isPending)}
        onClick={() =>
          settings.data && allow.mutate({ workspaceId, hostname, expectedRevision: settings.data.revision })
        }
      >
        {allowed ? "Allowed for this agent" : allow.isPending ? "Allowing…" : known ? "Allow" : "Allow for this agent"}
      </button>
      {settings.data?.allowances.includes(hostname) && (
        <button
          type="button"
          className="text-button"
          disabled={Boolean(
            !writable || !settings.data || allow.isPending || (workspace.data && hostIdOf(body(workspace.data))),
          )}
          onClick={() =>
            settings.data &&
            allow.mutate(
              { workspaceId, hostname, allowed: false, expectedRevision: settings.data.revision },
              { onSuccess: () => notify(`Removed ${hostname} from this agent's allowed hosts`) },
            )
          }
        >
          {removing ? "Removing…" : "Undo"}
        </button>
      )}
      {settings.data && !settings.data.policy.allowWorkspaceExtensions && (
        <p className="meta">Your organization manages allowed hosts.</p>
      )}
      {allow.error && (
        <p className="meta" role="alert">
          {errorMessage(allow.error)} Try again with the latest settings.
        </p>
      )}
    </div>
  );
}

export function SandboxRuntime({ workspaceId }: { workspaceId: string }) {
  const now = useNow();
  const settings = useSandboxSettings(workspaceId);
  const events = useNetworkEvents(workspaceId);
  const { workspace, writable } = useWritable(workspaceId);
  useRealtimeScopes(workspace.data?.projectId, workspaceId);
  const allow = useSandboxMutation("allow", workspaceId);
  const [hostname, setHostname] = useState("");
  const [error, setError] = useState("");
  const device = workspace.data && hostIdOf(body(workspace.data));
  const requests = new Map<string, { count: number; at: string }>();
  for (const event of events.data ?? []) {
    const host = blockedHostname(event);
    if (!host) continue;
    const requestedAt = typeof event.data.at === "string" ? event.data.at : event.createdAt;
    const previous = requests.get(host);
    requests.set(host, {
      count: (previous?.count ?? 0) + Number(event.data.count ?? 1),
      at: previous && previous.at > requestedAt ? previous.at : requestedAt,
    });
  }
  const blocked = [...requests].filter(
    ([host]) =>
      !(settings.data?.policy.allowWorkspaceExtensions && settings.data.allowances.includes(host)) &&
      !settings.data?.policy.allowedHosts.includes(host),
  );
  return (
    <section className="st-related sandbox-runtime" aria-label="Network and app data">
      <h3>Network</h3>
      <p className="st-help">Package registries, model providers and Veltic are always allowed.</p>
      {settings.isPending && (
        <p className="st-help" role="status">
          Loading network settings…
        </p>
      )}
      {settings.isError && (
        <p className="st-help" role="alert">
          Network settings couldn't load.{" "}
          <button className="text-button" onClick={() => void settings.refetch()}>
            Try again
          </button>
        </p>
      )}
      {settings.data && (
        <>
          <h4>Allowed for this agent</h4>
          <div className="sandbox-hosts">
            <SecretNetworkHosts workspaceId={workspaceId} empty={!settings.data.allowances.length} />
            {settings.data.allowances.map((host) => (
              <span className="side-tag mono" key={host}>
                {host}
                {writable && !device && (
                  <button
                    type="button"
                    className="host-remove"
                    aria-label={`Remove allowance for ${host}`}
                    disabled={allow.isPending}
                    onClick={() =>
                      allow.mutate({
                        workspaceId,
                        hostname: host,
                        allowed: false,
                        expectedRevision: settings.data.revision,
                      })
                    }
                  >
                    ×
                  </button>
                )}
              </span>
            ))}
          </div>
          {settings.data.policy.allowedHosts.length > 0 && (
            <p className="st-help">
              Allowed by your organization: <span className="mono">{settings.data.policy.allowedHosts.join(", ")}</span>
            </p>
          )}
          {!device && writable && settings.data.policy.allowWorkspaceExtensions && (
            <form
              className="sandbox-allow-form"
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = egressHostname.safeParse(hostname);
                if (!parsed.success) {
                  setError(parsed.error.issues[0]!.message);
                  return;
                }
                setError("");
                allow.mutate(
                  { workspaceId, hostname: parsed.data, expectedRevision: settings.data.revision },
                  { onSuccess: () => setHostname("") },
                );
              }}
            >
              <StField label="Allow a host">
                <input
                  placeholder="api.stripe.com"
                  required
                  value={hostname}
                  onChange={(e) => setHostname(e.target.value)}
                />
              </StField>
              <button className="button small" disabled={allow.isPending}>
                {allow.isPending ? "Allowing…" : "Allow"}
              </button>
            </form>
          )}
          {(!settings.data.policy.allowWorkspaceExtensions || !writable) && (
            <p className="st-help">
              {!writable ? "Members can change runtime settings." : "Your organization manages allowed hosts."}
            </p>
          )}
          {(error || allow.error) && (
            <p className="st-help" role="alert">
              {error || errorMessage(allow.error)}
            </p>
          )}
          <h4>Blocked recently</h4>
          {events.isPending ? (
            <p className="st-help" role="status">
              Loading blocked requests…
            </p>
          ) : events.isError ? (
            <p className="st-help" role="alert">
              Blocked requests couldn't load.{" "}
              <button className="text-button" onClick={() => void events.refetch()}>
                Try again
              </button>
            </p>
          ) : blocked.length ? (
            blocked.map(([host, request]) => (
              <div className="st-row" key={host}>
                <div>
                  <span className="mono sandbox-blocked-host">{host}</span>
                  <p>
                    {request.count}× ·{" "}
                    <time dateTime={request.at} title={at(request.at)}>
                      {relativeTime(request.at, now)}
                    </time>
                  </p>
                </div>
                {writable && !device && settings.data.policy.allowWorkspaceExtensions && (
                  <button
                    className="button small"
                    aria-label={`Allow: ${host}`}
                    disabled={allow.isPending}
                    onClick={() =>
                      allow.mutate({ workspaceId, hostname: host, expectedRevision: settings.data.revision })
                    }
                  >
                    Allow<span className="sr-only">: {host}</span>
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="st-help">No blocked requests recorded.</p>
          )}
        </>
      )}
      <AgentSecrets agentId={workspaceId} />
      {device ? (
        <p className="st-help">App data stays on your device. Manage its backups there.</p>
      ) : (
        <AppData workspaceId={workspaceId} writable={writable} />
      )}
    </section>
  );
}

function AppData({ workspaceId, writable }: { workspaceId: string; writable: boolean }) {
  const now = useNow();
  const settings = useSandboxSettings(workspaceId);
  const backups = useSandboxBackups(workspaceId);
  const restores = useSandboxRestores(workspaceId);
  const { workspace } = useWritable(workspaceId);
  const declare = useSandboxMutation("declareData", workspaceId);
  const backup = useSandboxMutation("backup", workspaceId);
  const restore = useSandboxMutation("restore", workspaceId);
  const notify = useNotify();
  const [adding, setAdding] = useState(false);
  const [declaration, setDeclaration] = useState<SandboxDataDeclaration>({ name: "", kind: "sqlite", target: "" });
  const [validation, setValidation] = useState("");
  const [confirm, setConfirm] = useState<string | null>(null);
  const restoreButton = useRef<HTMLButtonElement | null>(null);
  const focusConfirm = useCallback((el: HTMLElement | null) => el?.focus(), []);
  const running = restores.data?.some((row) => row.status === "pending" || row.status === "running");
  const backupPending = backup.isPending || backups.data?.some((row) => row.status === "pending");
  const canRestore =
    workspace.data &&
    !["running", "starting"].includes(workspace.data.status) &&
    !running &&
    !settings.data?.stopPending;
  const chosen = backups.data?.find((row) => row.id === confirm);
  const error = declare.error ?? backup.error ?? restore.error;
  const closeConfirm = () => {
    setConfirm(null);
    requestAnimationFrame(() => restoreButton.current?.focus());
  };
  return (
    <section className="st-related" aria-label="App data">
      <div className="st-row runtime-group-heading">
        <div>
          <h3>App data</h3>
          <p className="st-help">Declared databases and their backups.</p>
        </div>
        {writable && (
          <button
            className="button small"
            disabled={
              !workspace.data ||
              !settings.data ||
              !settings.data.databases.length ||
              Boolean(backupPending || running || settings.data.stopPending)
            }
            onClick={() => workspace.data && backup.mutate({ workspaceId, expectedRevision: workspace.data.revision })}
          >
            {backupPending ? "Backing up…" : "Back up now"}
          </button>
        )}
      </div>
      {(settings.isPending || backups.isPending || restores.isPending) && (
        <p className="st-help" role="status">
          Loading app data…
        </p>
      )}
      {(backups.isError || restores.isError) && (
        <p className="st-help" role="alert">
          Backup history couldn't load.{" "}
          <button
            className="text-button"
            onClick={() => {
              void backups.refetch();
              void restores.refetch();
            }}
          >
            Try again
          </button>
        </p>
      )}
      {settings.data?.databases.map((database) => {
        const latest = backups.data?.find((row) => row.status === "succeeded" && row.databases.includes(database.name));
        return (
          <div className="st-row" key={database.name}>
            <div>
              <p className="database-line">
                <strong>{database.name}</strong> · {database.kind === "postgres" ? "Postgres" : "SQLite"} ·{" "}
                {latest?.databaseSizes?.[database.name] != null
                  ? bytes(latest.databaseSizes[database.name])
                  : "Size not recorded"}
              </p>
              <p>
                {latest ? (
                  <>
                    Last backup{" "}
                    <time dateTime={latest.createdAt} title={at(latest.createdAt)}>
                      {relativeTime(latest.createdAt, now)}
                    </time>
                  </>
                ) : (
                  "No backups yet"
                )}
              </p>
            </div>
            <Icon name="database" size={16} />
          </div>
        );
      })}
      {settings.data?.databases.length === 0 && (
        <p className="st-help">No app databases declared. Add a database to include it in backups.</p>
      )}
      {writable && !adding && (
        <button
          className="button small ghost"
          disabled={!settings.data || Boolean(running)}
          onClick={() => setAdding(true)}
        >
          Declare a database
        </button>
      )}
      {adding && (
        <form
          className="integration-inline"
          onSubmit={(e) => {
            e.preventDefault();
            if (!settings.data) return;
            const parsed = sandboxDatabases.safeParse([...settings.data.databases, declaration]);
            if (!parsed.success) {
              setValidation(parsed.error.issues[0]!.message);
              return;
            }
            setValidation("");
            declare.mutate(
              { workspaceId, databases: parsed.data, expectedRevision: settings.data.revision },
              {
                onSuccess: () => {
                  setAdding(false);
                  setDeclaration({ name: "", kind: "sqlite", target: "" });
                },
              },
            );
          }}
        >
          <StField label="Database name">
            <input
              required
              value={declaration.name}
              onChange={(e) => setDeclaration({ ...declaration, name: e.target.value })}
              placeholder="app"
            />
          </StField>
          <StField label="Database kind">
            <select
              value={declaration.kind}
              onChange={(e) =>
                setDeclaration({ ...declaration, kind: e.target.value as "postgres" | "sqlite", target: "" })
              }
            >
              <option value="sqlite">SQLite</option>
              <option value="postgres">Postgres</option>
            </select>
          </StField>
          <StField label={declaration.kind === "sqlite" ? "Database file" : "Local connection URL"}>
            <input
              required
              value={declaration.target}
              onChange={(e) => setDeclaration({ ...declaration, target: e.target.value })}
              placeholder={declaration.kind === "sqlite" ? "data/app.sqlite" : "postgres://localhost/app"}
            />
          </StField>
          {validation && (
            <p className="st-help" role="alert">
              {validation}
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="button small"
              disabled={declare.isPending}
              onClick={() => setAdding(false)}
            >
              Cancel
            </button>
            <button className="button small primary" disabled={declare.isPending}>
              {declare.isPending ? "Saving…" : "Save database"}
            </button>
          </div>
        </form>
      )}
      {error && (
        <p className="notice warn" role="alert">
          {errorMessage(error)} Try again with the latest settings.
        </p>
      )}
      <details className="rv-disclosure" open>
        <summary>Backup history</summary>
        {backups.data?.length === 0 && (
          <p className="st-help">No backups yet. Back up now to save your app data and working files.</p>
        )}
        {backups.data?.map((row) => (
          <div className="st-row" key={row.id}>
            <div>
              <strong>
                <time dateTime={row.createdAt} title={at(row.createdAt)}>
                  {relativeTime(row.createdAt, now)}
                </time>
              </strong>
              <p>
                {row.status === "pending"
                  ? "Backing up…"
                  : row.status === "failed"
                    ? "Backup failed"
                    : bytes(row.bytes)}{" "}
                · {row.databases.join(", ") || "Working files"}
              </p>
              {row.error && <p role="alert">{row.error}</p>}
            </div>
            {writable && (
              <button
                className="button small"
                disabled={row.status !== "succeeded" || !canRestore}
                onClick={(e) => {
                  restoreButton.current = e.currentTarget;
                  setConfirm(row.id);
                }}
              >
                Restore…<span className="sr-only"> from {at(row.createdAt)}</span>
              </button>
            )}
          </div>
        ))}
      </details>
      {backups.data?.some((row) => row.status === "succeeded") && !canRestore && !running && (
        <p className="st-help">
          Pause the agent before restoring. Current working files and app data will be replaced.
        </p>
      )}
      {chosen && (
        <section
          className="integration-inline"
          role="group"
          aria-label="Confirm restore"
          tabIndex={-1}
          ref={focusConfirm}
        >
          <h4>Restore this backup?</h4>
          <p>
            This replaces your current working files and {chosen.databases.join(", ") || "app data"} with the backup
            from {at(chosen.createdAt)}.
          </p>
          <div className="actions">
            <button className="button small" disabled={restore.isPending} onClick={closeConfirm}>
              Cancel restore
            </button>
            <button
              className="button small danger"
              disabled={!canRestore || restore.isPending}
              onClick={() =>
                workspace.data &&
                restore.mutate(
                  { workspaceId, backupId: chosen.id, expectedRevision: workspace.data.revision },
                  {
                    onSuccess: () => {
                      closeConfirm();
                      notify("Restore queued. Progress appears in App data.");
                    },
                  },
                )
              }
            >
              {restore.isPending ? "Starting restore…" : "Replace with backup"}
            </button>
          </div>
        </section>
      )}
      {restores.data?.map((row) => (
        <p className="st-help" role="status" key={row.id}>
          {row.status === "pending"
            ? "Restore queued…"
            : row.status === "running"
              ? "Restoring working files and app data…"
              : row.status === "succeeded"
                ? "Restore complete"
                : "Restore failed"}{" "}
          · {at(row.createdAt)}
          {row.error && ` · ${row.error}`}
        </p>
      ))}
    </section>
  );
}
