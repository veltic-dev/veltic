import type { NetworkRequest } from "@veltic/shared";
import { CopyButton } from "../../components/actions.tsx";
import { plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useState } from "react";
import { useMe } from "../../lib/session.ts";
import { useAllowNetworkForOrganization } from "./data.ts";

export function NetworkAccess({
  requests,
  projectName,
  selected,
  onChange,
  extensions,
  allowedHosts,
  workspaceHosts,
  settled,
  disabled,
}: {
  requests: NetworkRequest[];
  projectName: string;
  selected: string[];
  onChange: (hosts: string[]) => void;
  extensions: boolean;
  allowedHosts: string[];
  workspaceHosts: string[];
  settled: boolean;
  disabled: boolean;
}) {
  const me = useMe().data;
  const add = useAllowNetworkForOrganization();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  if (!requests.length) return null;
  const pending = requests.filter((request) => !allowedHosts.includes(request.host));
  return (
    <section className={`keys-network${extensions ? "" : " restricted"}`} aria-labelledby="keys-network-title">
      <span className="keys-eyebrow">Network access</span>
      <h3 id="keys-network-title">{projectName}'s apps also call these services</h3>
      {!extensions && (
        <p className="keys-why">
          Your organization allows only the hosts in Organization → Network. Ask an owner to add these.
        </p>
      )}
      {requests.map((request) => (
        <div className="keys-network-row" key={request.host}>
          {settled ? (
            <span className="keys-network-host">
              {(allowedHosts.includes(request.host) || workspaceHosts.includes(request.host)) && (
                <Icon name="check" size={13} />
              )}
              <code>{request.host}</code>
            </span>
          ) : extensions ? (
            <label className="keys-network-host">
              <input
                type="checkbox"
                checked={selected.includes(request.host)}
                disabled={disabled}
                onChange={(event) =>
                  onChange(
                    event.target.checked
                      ? [...selected, request.host]
                      : selected.filter((host) => host !== request.host),
                  )
                }
              />
              <code>{request.host}</code>
            </label>
          ) : (
            <code>{request.host}</code>
          )}
          <div className="keys-network-detail">
            <p className="keys-why">{request.why}</p>
            {request.foundIn?.length ? (
              <div className="keys-found">
                Found in{" "}
                <code>
                  {request.foundIn[0]!.path}
                  {request.foundIn[0]!.line ? `:${request.foundIn[0]!.line}` : ""}
                </code>
                {request.foundIn.length > 1 && (
                  <details>
                    <summary>{plural(request.foundIn.length - 1, "more place")}</summary>
                    {request.foundIn.slice(1).map((found, i) => (
                      <code key={i}>
                        {found.path}
                        {found.line ? `:${found.line}` : ""}
                      </code>
                    ))}
                  </details>
                )}
              </div>
            ) : null}
            {allowedHosts.includes(request.host) ? (
              <p className="keys-added">Allowed by your organization</p>
            ) : workspaceHosts.includes(request.host) ? (
              <p className="keys-added">Allowed for this agent</p>
            ) : settled ? (
              <p className="st-help">Not allowed</p>
            ) : null}
          </div>
        </div>
      ))}
      {!extensions && (
        <div className="keys-network-actions">
          <CopyButton value={requests.map((request) => request.host).join("\n")} aria-label="Copy list" />
          {!settled && (me?.role === "owner" || me?.role === "admin") && pending.length > 0 && (
            <button
              className="button small"
              type="button"
              disabled={disabled || add.isPending}
              onClick={() => {
                setError("");
                void add
                  .mutateAsync(pending.map((request) => request.host))
                  .then(() => setMessage("Added to your organization's allowed hosts."))
                  .catch(() => setError("Hosts were not added. Try again."));
              }}
            >
              {add.isPending ? "Adding…" : "Add to organization"}
            </button>
          )}
        </div>
      )}
      {message && (
        <p className="st-help" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="secret-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
