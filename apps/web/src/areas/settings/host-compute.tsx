import { useMutation, useQuery } from "@tanstack/react-query";
import { hostName, isolationLabel, type HostView } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { idempotencyKey, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { HOST_README_URL, hostDownloadsUrl } from "../../lib/host-downloads.ts";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { errorMessage } from "./data.ts";
import { useExpired } from "./parts.tsx";
import type { DialogApiLike } from "./signal.ts";

export const useHosts = () => useQuery(trpc.hosts.list.queryOptions({}));
export const useHostConnection = () => useQuery(trpc.hosts.connection.queryOptions({}));

const hostsDisabled = "Devices aren't enabled on this instance.";

export function hostPlatform(host: HostView) {
  const os = { macos: "macOS", linux: "Linux", windows: "Windows" }[host.os];
  const arch = host.os === "macos" && host.arch === "arm64" ? "Apple silicon" : host.arch;
  /* Devices report "macOS 27.0" or "Arch Linux"; older reports carried only the number. */
  const version = host.osVersion.toLowerCase().includes(os.toLowerCase()) ? host.osVersion : `${os} ${host.osVersion}`;
  return [version, arch].join(" · ");
}

export function hostTools(host: HostView) {
  const capabilities = host.capabilities;
  if (!capabilities) return "Capabilities not reported yet";
  const ios = capabilities.simulators.filter((simulator) => simulator.runtime.startsWith("iOS ")).length;
  return (
    [
      capabilities.xcode ? `Xcode ${capabilities.xcode.version}` : "",
      ios ? `${ios} iOS simulator${ios === 1 ? "" : "s"}` : "",
      capabilities.android ? (capabilities.android.emulators.length ? "Android emulator" : "Android SDK") : "",
      capabilities.clis.claude ? "Claude Code" : "",
      capabilities.clis.codex ? "Codex" : "",
      capabilities.clis.grok ? "Grok Build" : "",
      capabilities.clis.muse ? "Muse Code" : "",
      capabilities.node ? `Node ${capabilities.node.version}` : "",
      capabilities.git ? `Git ${capabilities.git}` : "",
    ]
      .filter(Boolean)
      .join(" · ") || "No additional tools reported"
  );
}

/* Veltic Host v0 runs workspaces unsandboxed as the device owner (isolation "none"). */
export const hostIsolation = (host: HostView | undefined) => isolationLabel(host?.capabilities?.isolation ?? "none");

export const hostStatus = (host: HostView) =>
  ({ online: "Online", offline: "Offline", paused: "Hosting paused", revoked: "Removed" })[host.status];

async function refreshHosts() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: trpc.hosts.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.settings.listTargets.pathKey() }),
  ]);
}

type HostAction = "rename" | "pause" | "resume" | "remove";
function useHostAction(host: HostView, onDone?: () => void) {
  const notify = useNotify();
  return useMutation({
    mutationFn: ({ action, name }: { action: HostAction; name?: string }) => {
      const input = { hostId: host.id, expectedRevision: host.revision, idempotencyKey: idempotencyKey() };
      if (action === "rename") return trpcClient.hosts.rename.mutate({ ...input, name: hostName.parse(name) });
      return trpcClient.hosts[action].mutate(input);
    },
    onSuccess: (saved, { action }) => {
      queryClient.setQueryData(trpc.hosts.list.queryKey({}), (previous) =>
        previous?.map((device) => (device.id === saved.id ? saved : device)),
      );
      void refreshHosts();
      notify(
        action === "rename"
          ? "Device renamed."
          : action === "remove"
            ? "Device removed. Workspace folders are retained."
            : action === "pause"
              ? "Hosting paused. Workspaces wait on this device."
              : "Hosting resumed.",
      );
      onDone?.();
    },
    onError: () => void refreshHosts(),
  });
}

function RemoveHost({ host }: { host: HostView }) {
  const dialog = useDialog();
  const mutation = useHostAction(host, dialog.close);
  return (
    <>
      <p className="st-intro">
        Veltic Host will stop hosting on {host.name}. Its workspace folders stay on the device.
      </p>
      <p className="st-help">
        {host.workspaces.length
          ? `${host.workspaces.length} workspace${host.workspaces.length === 1 ? " is" : "s are"} placed here. Their folders remain, but Veltic can no longer run them through this connection.`
          : "No workspaces are placed here."}
      </p>
      {host.workspaces.length > 0 && (
        <ul className="cm-host-remove-workspaces">
          {host.workspaces.map((workspace) => (
            <li key={workspace.id}>{workspace.name}</li>
          ))}
        </ul>
      )}
      {mutation.error && (
        <p className="form-error" role="alert">
          {errorMessage(mutation.error)}
        </p>
      )}
      <div className="cm-host-dialog-actions">
        <button type="button" className="button" onClick={dialog.close}>
          Cancel
        </button>
        <button
          type="button"
          className="button danger"
          disabled={mutation.isPending}
          onClick={() => mutation.mutate({ action: "remove" })}
        >
          {mutation.isPending ? "Removing device…" : "Remove device"}
        </button>
      </div>
    </>
  );
}

function openRemoveHost(dialog: DialogApiLike, host: HostView) {
  dialog.open({ title: `Remove ${host.name}?`, body: <RemoveHost host={host} /> });
}

function HostDevice({ host }: { host: HostView }) {
  const dialog = useDialog();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(host.name);
  const [nameError, setNameError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const mutation = useHostAction(host, () => setRenaming(false));
  const readings = host.readings;
  const gb = (mb: number) => `${(mb / 1024).toFixed(1)} GB`;
  const rename = () => {
    const parsed = hostName.safeParse(name);
    if (!parsed.success) return setNameError(parsed.error.issues[0]?.message ?? "Enter a device name.");
    setNameError("");
    mutation.mutate({ action: "rename", name: parsed.data });
  };
  useEffect(() => {
    if (renaming) nameInput.current?.focus();
  }, [renaming]);
  return (
    <li className="cm-host-device" data-testid="host-device">
      <div className="cm-host-summary">
        <span className="cm-kind-mark" aria-hidden="true">
          <Icon name="monitor" size={14} />
        </span>
        <div className="cm-host-identity">
          <strong>{host.name}</strong>
          <small>
            {hostPlatform(host)} · Veltic Host {host.version}
          </small>
        </div>
        <span className={`if-state ${host.status === "paused" ? "offline" : host.status}`}>{hostStatus(host)}</span>
      </div>
      <p className="cm-host-tools">{hostTools(host)}</p>
      <p className="st-help cm-host-isolation">
        <Icon name="alert" size={11} /> {hostIsolation(host)}. No Veltic compute charge.
      </p>
      {readings ? (
        <>
          <dl className="cm-host-readings">
            <div>
              <dt>CPU</dt>
              <dd>
                Veltic {Math.round(readings.cpu.velticPercent)}%{" "}
                <span>· device {Math.round(readings.cpu.usedPercent)}%</span>
              </dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>
                Veltic {gb(readings.memory.velticMb)}{" "}
                <span>
                  · device {gb(readings.memory.usedMb)} of {gb(readings.memory.totalMb)}
                </span>
              </dd>
            </div>
          </dl>
          <p className="st-help">
            {host.status === "offline" || host.status === "revoked" ? "Last readings" : "Readings"} at{" "}
            <time dateTime={readings.at}>
              {new Date(readings.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
            </time>
          </p>
        </>
      ) : (
        <p className="st-help">Device readings have not arrived yet.</p>
      )}
      {host.status === "offline" && (
        <p className="st-help">Open Veltic Host on this device to continue its workspaces.</p>
      )}
      {host.status === "paused" && <p className="st-help">Workspaces wait here until hosting resumes.</p>}
      <div className="cm-host-workspaces">
        <strong>Workspaces placed here</strong>
        {host.workspaces.length ? (
          <ul>
            {host.workspaces.map((workspace) => (
              <li key={workspace.id}>
                <a href={`/agents/${workspace.id}`}>{workspace.name}</a>
                <span>
                  {host.status === "offline" && ["starting", "running"].includes(workspace.status)
                    ? "Waiting for device"
                    : host.status === "paused" && ["starting", "running"].includes(workspace.status)
                      ? "Hosting paused"
                      : workspace.status}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="st-help">Choose this device when starting an agent.</p>
        )}
      </div>
      {host.status !== "revoked" && (
        <div className="cm-host-actions">
          <button
            type="button"
            className="button small"
            disabled={mutation.isPending || host.status === "offline"}
            onClick={() => mutation.mutate({ action: host.status === "paused" ? "resume" : "pause" })}
          >
            {mutation.isPending && mutation.variables?.action !== "rename"
              ? "Updating hosting…"
              : host.status === "paused"
                ? "Resume hosting"
                : "Pause hosting"}
          </button>
          <button
            type="button"
            className="button small ghost"
            disabled={mutation.isPending}
            onClick={() => {
              setName(host.name);
              setNameError("");
              setRenaming(true);
            }}
          >
            Rename
          </button>
          <button
            type="button"
            className="button small ghost"
            disabled={mutation.isPending}
            onClick={() => openRemoveHost(dialog, host)}
          >
            Remove
          </button>
        </div>
      )}
      {renaming && (
        <div className="cm-host-rename">
          <label className="field">
            <span>Device name</span>
            <input
              ref={nameInput}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={mutation.isPending}
              aria-invalid={Boolean(nameError)}
              aria-describedby={nameError ? `host-name-error-${host.id}` : undefined}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  rename();
                }
              }}
            />
          </label>
          <div className="cm-host-actions">
            <button type="button" className="button small primary" disabled={mutation.isPending} onClick={rename}>
              {mutation.isPending ? "Saving name…" : "Save name"}
            </button>
            <button
              type="button"
              className="button small ghost"
              disabled={mutation.isPending}
              onClick={() => setRenaming(false)}
            >
              Cancel rename
            </button>
          </div>
          {nameError && (
            <p id={`host-name-error-${host.id}`} className="form-error" role="alert">
              {nameError}
            </p>
          )}
        </div>
      )}
      {mutation.error && (
        <p className="form-error" role="alert">
          {errorMessage(mutation.error)}
        </p>
      )}
    </li>
  );
}

export function HostComputeDevices({ allowed }: { allowed: boolean }) {
  const hosts = useHosts();
  const connection = useHostConnection();
  const dialog = useDialog();
  return (
    <section className="cm-mine cm-hosts" aria-labelledby="cm-hosts-heading">
      <header>
        <div>
          <h3 id="cm-hosts-heading">Your devices</h3>
          <p className="st-help">
            <Icon name="lock" size={11} />
            Only your own workspaces run here.
          </p>
        </div>
        <div className="cm-host-actions">
          <button
            type="button"
            className="button small ghost"
            disabled={hosts.isFetching || connection.isFetching}
            onClick={() => void Promise.all([hosts.refetch(), connection.refetch()])}
          >
            {hosts.isFetching || connection.isFetching ? "Refreshing devices…" : "Refresh devices"}
          </button>
          <button
            type="button"
            className="button small"
            disabled={!allowed || !connection.data?.enabled}
            onClick={() => openInstallHost(dialog)}
          >
            Install Veltic Host
          </button>
        </div>
      </header>
      {hosts.isPending && (
        <p className="st-help" role="status">
          Loading your devices…
        </p>
      )}
      {hosts.error && (
        <p className="form-error" role="alert">
          {errorMessage(hosts.error)}
        </p>
      )}
      {connection.isPending && (
        <p className="st-help" role="status">
          Checking device connections…
        </p>
      )}
      {connection.error && (
        <p className="form-error" role="alert">
          {errorMessage(connection.error)}
        </p>
      )}
      {connection.data?.enabled === false && <p className="st-help">{hostsDisabled}</p>}
      {hosts.data?.length ? (
        <ul className="cm-host-list">
          {hosts.data.map((host) => (
            <HostDevice key={host.id} host={host} />
          ))}
        </ul>
      ) : (
        !hosts.isPending &&
        !hosts.isError &&
        connection.data?.enabled && (
          <div className="cm-empty">
            <p>Pair your Mac, Windows PC or Linux machine, then choose it when starting an agent.</p>
          </div>
        )
      )}
      {!allowed && <p className="st-help">Your organization has turned off new workspaces on your machines.</p>}
    </section>
  );
}

function InstallHostStep() {
  const downloads = hostDownloadsUrl();
  if (!downloads)
    return (
      <p>
        Build the desktop app from <code>apps/host</code> in the Veltic repository. Follow{" "}
        <code>apps/host/README.md</code> for build and launch instructions. Downloads are not published yet.
      </p>
    );
  return (
    <p>
      <a href={downloads} target="_blank" rel="noreferrer">
        Download Veltic Host
      </a>{" "}
      for macOS, Windows or Linux. Builds without a trusted publisher signature say so in their file names; the{" "}
      <a href={HOST_README_URL} target="_blank" rel="noreferrer">
        install guide
      </a>{" "}
      explains how to check and open them, or build from source.
    </p>
  );
}

function EnabledPairingHost({ serverAddress }: { serverAddress: string }) {
  const hosts = useHosts();
  const notify = useNotify();
  const generated = useRef(false);
  const [openedAt] = useState(() => Date.now());
  const pairing = useMutation({
    mutationFn: () => trpcClient.hosts.createPairing.mutate({ idempotencyKey: idempotencyKey() }),
  });
  const generatePairing = pairing.mutate;
  const expiresAt = pairing.data ? Date.parse(pairing.data.expiresAt) : 0;
  const expired = useExpired(expiresAt);
  useEffect(() => {
    if (generated.current) return;
    generated.current = true;
    generatePairing();
  }, [generatePairing]);
  const connected =
    hosts.data?.filter((host) => Date.parse(host.createdAt) >= openedAt && host.status !== "revoked") ?? [];
  const copy = async (value: string, kind: "code" | "address") => {
    try {
      await navigator.clipboard.writeText(value);
      notify(kind === "code" ? "Pairing code copied." : "Server address copied.");
    } catch {
      notify(kind === "code" ? "Select the pairing code and copy it." : "Select the server address and copy it.", {
        tone: "warn",
      });
    }
  };
  return (
    <div className="cm-flow cm-host-pairing">
      <ol className="cm-steps">
        <li>
          <strong>Install Veltic Host</strong>
          <InstallHostStep />
        </li>
        <li>
          <strong>Pair your device</strong>
          <p>Open Veltic Host on your device and enter this server address and pairing code.</p>
          <div className="field cm-token">
            <label htmlFor="host-server-address">Server address</label>
            <div className="cm-token-row">
              <input id="host-server-address" readOnly value={serverAddress} spellCheck={false} />
              <button
                type="button"
                className="icon-button"
                aria-label="Copy address"
                title="Copy address"
                onClick={() => void copy(serverAddress, "address")}
              >
                <Icon name="copy" size={14} />
              </button>
            </div>
          </div>
          {pairing.isPending ? (
            <p className="cm-code-meta" role="status">
              Creating your pairing code…
            </p>
          ) : (
            pairing.data && (
              <>
                <div className="cm-code cm-host-code">
                  <code aria-label="Pairing code">{pairing.data.code}</code>
                  <button
                    type="button"
                    className="button small"
                    disabled={expired}
                    onClick={() => void copy(pairing.data.code, "code")}
                  >
                    <Icon name="copy" size={13} />
                    Copy code
                  </button>
                </div>
                <p className="cm-code-meta" role="status">
                  <Icon name={expired ? "alert" : "clock"} size={12} />
                  {expired ? (
                    "This code expired."
                  ) : (
                    <>
                      Works once, for you. Expires at{" "}
                      <time dateTime={pairing.data.expiresAt}>
                        {new Date(pairing.data.expiresAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                      .
                    </>
                  )}
                </p>
              </>
            )
          )}
          {pairing.error && (
            <p className="form-error" role="alert">
              {errorMessage(pairing.error)}
            </p>
          )}
          {!pairing.isPending && (
            <button type="button" className="link-button" onClick={() => pairing.mutate()}>
              {pairing.error ? "Try creating a code again" : "Get a new pairing code"}
            </button>
          )}
        </li>
        <li>
          <strong>Choose it when starting an agent</strong>
          <p>
            Your device appears under Where should this run? Only your own workspaces can run on it. Pause hosting
            whenever you need the device back; workspaces wait there. Veltic Host runs workspaces as you, without a
            sandbox, so agents can reach what your account can.
          </p>
        </li>
      </ol>
      <div className="cm-host-pairing-status">
        <p className="st-help" role="status">
          {connected.length
            ? `Paired: ${connected.map((host) => host.name).join(", ")}`
            : "After pairing, refresh devices to confirm the connection."}
        </p>
        <button type="button" className="button small" disabled={hosts.isFetching} onClick={() => void hosts.refetch()}>
          {hosts.isFetching ? "Refreshing devices…" : "Refresh devices"}
        </button>
      </div>
      {hosts.error && (
        <p className="form-error" role="alert">
          {errorMessage(hosts.error)}
        </p>
      )}
    </div>
  );
}

function PairingHost() {
  const connection = useHostConnection();
  if (connection.isPending)
    return (
      <p className="st-help" role="status">
        Checking device connections…
      </p>
    );
  if (connection.error)
    return (
      <>
        <p className="form-error" role="alert">
          {errorMessage(connection.error)}
        </p>
        <button type="button" className="button small" onClick={() => void connection.refetch()}>
          Try again
        </button>
      </>
    );
  if (!connection.data.enabled)
    return (
      <>
        <p className="st-intro">{hostsDisabled}</p>
        <p className="st-help">
          Ask the instance operator to enable Veltic Host, then return here to pair your device.
        </p>
      </>
    );
  return <EnabledPairingHost serverAddress={connection.data.serverAddress} />;
}

export function openInstallHost(dialog: DialogApiLike) {
  dialog.open({
    title: "Install Veltic Host",
    body: <PairingHost />,
    footer: (
      <button type="button" className="button" onClick={dialog.close}>
        Done
      </button>
    ),
  });
}
