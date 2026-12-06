import { useState } from "react";
import { trpcClient } from "../../lib/api.ts";
import { StField } from "../settings/parts.tsx";
import { ActionStatus, QueryState, usePeopleAction } from "../teams/ui.tsx";
import { useDisconnectGitHub, useGitHubApp } from "./data.ts";

export const GITHUB_PRIVACY =
  "Veltic reads and syncs only the repositories you choose on GitHub. Agents never see GitHub credentials.";

function submitManifest(url: string, manifest: string) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = url;
  form.hidden = true;
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "manifest";
  input.value = manifest;
  form.append(input);
  document.body.append(form);
  form.submit();
}

export function GitHubSettings() {
  const app = useGitHubApp();
  const action = usePeopleAction();
  const disconnect = useDisconnectGitHub();
  const [accountType, setAccountType] = useState<"organization" | "personal">("organization");
  const [organization, setOrganization] = useState("");
  const [setupOpen, setSetupOpen] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState<string>();
  const beginSetup = () =>
    action.run(`setup:${accountType}:${organization}`, async (key) => {
      const result = await trpcClient.githubApp.beginSetup.mutate({
        accountType,
        ...(accountType === "organization" ? { githubOrganization: organization.trim() } : {}),
        idempotencyKey: key,
      });
      submitManifest(result.url, result.manifest);
    });
  const connect = () =>
    action.run("connect", async (key) => {
      const result = await trpcClient.githubApp.beginConnect.mutate({ idempotencyKey: key });
      window.location.assign(result.url);
    });
  return (
    <section aria-label="Organization GitHub">
      <p className="st-intro">{GITHUB_PRIVACY}</p>
      <QueryState pending={app.isPending} error={app.isError} retry={app.refetch}>
        {app.data && (
          <>
            {!app.data.appAvailable ? (
              <div className="integration-provider">
                <div className="st-row">
                  <span className="integration-mark" aria-hidden="true">
                    G
                  </span>
                  <div className="integration-description">
                    <strong>GitHub App</strong>
                    <p>
                      {app.data.isOperator
                        ? "Create one app for this Veltic instance on GitHub."
                        : "An instance operator needs to set up the GitHub App first."}
                    </p>
                  </div>
                  {app.data.isOperator && (
                    <button
                      type="button"
                      className="button small"
                      aria-expanded={setupOpen}
                      onClick={() => setSetupOpen(!setupOpen)}
                    >
                      Set up the Veltic GitHub App
                    </button>
                  )}
                </div>
                {app.data.isOperator && setupOpen && (
                  <form
                    className="integration-inline github-setup"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void beginSetup();
                    }}
                  >
                    <fieldset disabled={action.pending}>
                      <StField label="Create the app under">
                        <select
                          value={accountType}
                          onChange={(event) => setAccountType(event.target.value as typeof accountType)}
                        >
                          <option value="organization">A GitHub organization</option>
                          <option value="personal">My personal GitHub account</option>
                        </select>
                      </StField>
                      {accountType === "organization" && (
                        <StField label="GitHub organization">
                          <input
                            required
                            autoComplete="off"
                            placeholder="your-organization"
                            value={organization}
                            onChange={(event) => setOrganization(event.target.value)}
                          />
                        </StField>
                      )}
                      <p className="st-help">
                        GitHub will ask you to review and create the app, then return you here. This private app
                        connects repositories owned by the GitHub account you choose.
                      </p>
                      <div className="actions">
                        <button className="button primary small" type="submit">
                          {action.pending ? "Opening GitHub…" : "Continue on GitHub"}
                        </button>
                      </div>
                    </fieldset>
                  </form>
                )}
              </div>
            ) : (
              <>
                <div className="integration-provider">
                  <div className="st-row">
                    <span className="integration-mark" aria-hidden="true">
                      G
                    </span>
                    <div className="integration-description">
                      <strong>GitHub</strong>
                      <p>
                        {app.data.installations.length
                          ? "Connect another GitHub account or organization."
                          : "Choose a GitHub account and the repositories to connect."}
                      </p>
                    </div>
                    {app.data.canManage && (
                      <button className="button small" disabled={action.pending} onClick={() => void connect()}>
                        {action.pending ? "Opening GitHub…" : "Connect GitHub"}
                      </button>
                    )}
                  </div>
                </div>
                {app.data.installations.map((installation) => (
                  <div className="integration-provider" key={installation.id}>
                    <div className="st-row">
                      <span className="integration-mark" aria-hidden="true">
                        G
                      </span>
                      <div className="integration-description">
                        <strong>{installation.githubAccount}</strong>
                        <p>
                          {installation.repositorySelection === "all" ? "All repositories" : "Selected repositories"} ·{" "}
                          {installation.status === "connected"
                            ? "Connected"
                            : installation.status === "suspended"
                              ? "Suspended on GitHub"
                              : "Unavailable on GitHub"}
                        </p>
                      </div>
                      <div className="integration-actions">
                        <a className="button small" href={installation.manageUrl} target="_blank" rel="noreferrer">
                          Manage on GitHub
                        </a>
                        {app.data.canManage && (
                          <button
                            className="button small ghost"
                            disabled={action.pending}
                            aria-expanded={confirmDisconnect === installation.installationId}
                            onClick={() =>
                              setConfirmDisconnect(
                                confirmDisconnect === installation.installationId
                                  ? undefined
                                  : installation.installationId,
                              )
                            }
                          >
                            Disconnect
                          </button>
                        )}
                      </div>
                    </div>
                    {confirmDisconnect === installation.installationId && (
                      <div className="integration-inline">
                        <p>
                          Disconnect {installation.githubAccount} from this organization? The app stays installed on
                          GitHub until you remove it there.
                        </p>
                        <div className="actions">
                          <button
                            className="button small ghost"
                            disabled={action.pending}
                            onClick={() => setConfirmDisconnect(undefined)}
                          >
                            Cancel
                          </button>
                          <button
                            className="button small danger"
                            disabled={action.pending}
                            onClick={() =>
                              void action.run(
                                `disconnect:${installation.installationId}`,
                                async (key) => {
                                  await disconnect.mutateAsync({
                                    installationId: installation.id,
                                    expectedRevision: installation.revision,
                                    idempotencyKey: key,
                                  });
                                  setConfirmDisconnect(undefined);
                                },
                                "GitHub disconnected. The app stays installed on GitHub.",
                              )
                            }
                          >
                            Disconnect GitHub
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {!app.data.canManage && <p className="st-help">Owners and Admins manage GitHub connections.</p>}
              </>
            )}
            <ActionStatus action={action} />
          </>
        )}
      </QueryState>
    </section>
  );
}
