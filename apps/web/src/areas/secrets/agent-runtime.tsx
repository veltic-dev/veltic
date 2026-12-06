import { useQuery } from "@tanstack/react-query";
import { hostIdOf, type SecretMetadata } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { useMe, useProject } from "../../lib/session.ts";
import { body } from "../agents/hooks.ts";
import { useOpenSettings } from "../settings/open.tsx";
import { useSecrets } from "./data.ts";
import { SecretModeTag } from "./fields.tsx";
import "./agent-secrets.css";

function useWorkspaceSecrets(workspaceId: string) {
  const workspace = useQuery(trpc.agents.get.queryOptions({ workspaceId }));
  const secrets = useSecrets(undefined, workspaceId);
  const project = useProject(workspace.data?.projectId);
  const me = useMe();
  const relevant = (secrets.data ?? []).filter(
    (secret) => !secret.projectId || secret.projectId === workspace.data?.projectId,
  );
  const origin = (secret: SecretMetadata) =>
    secret.scope === "personal"
      ? "Yours"
      : secret.scope === "project"
        ? (project?.name ?? "Project")
        : (me.data?.accountName ?? "Organization");
  return { workspace: workspace.data, secrets, relevant, project, origin };
}

export function AgentSecrets({ agentId }: { agentId: string }) {
  const { workspace, secrets, relevant, project, origin } = useWorkspaceSecrets(agentId);
  const settings = useOpenSettings();
  const effective = relevant.filter((secret) => secret.effective);
  const overridden = relevant.filter((secret) => !secret.effective);
  const state = workspace && body(workspace);
  const device = state && hostIdOf(state);
  return (
    <section className="st-related secret-runtime" aria-label="Secrets">
      <h3>Secrets</h3>
      <p className="st-help">What {workspace?.name ?? "this agent"} gets after precedence. Values never show here.</p>
      {secrets.isPending && (
        <p className="st-help" role="status">
          Loading secrets…
        </p>
      )}
      {secrets.isError && (
        <p className="st-help" role="alert">
          Secrets could not load.{" "}
          <button type="button" className="text-button" onClick={() => void secrets.refetch()}>
            Try again
          </button>
        </p>
      )}
      {state?.live?.secretsBrokerUnavailable && !device && (
        <p className="notice warn">
          Secrets sent only to hosts are unavailable in this sandbox because it was created before Veltic could swap
          them in. Restore the workspace into a new sandbox to use them. Secrets visible to the app still work.
        </p>
      )}
      {secrets.isSuccess && !effective.length && <p className="st-help">No secrets reach this workspace yet.</p>}
      {effective.map((secret) => (
        <div className="secret-runtime-row" key={secret.id}>
          <div>
            <span className="mono">{secret.name}</span>
            <span className="st-help">{origin(secret)}</span>
          </div>
          <SecretModeTag mode={secret.mode} hosts={secret.hosts ?? []} />
          {device && secret.mode === "brokered" && (
            <small className="secret-device-note">Not on {state?.hostName ?? "this device"}</small>
          )}
        </div>
      ))}
      {overridden.length > 0 && (
        <details className="rv-disclosure">
          <summary>{overridden.length} overridden</summary>
          {overridden.map((secret) => {
            const winner = relevant.find((candidate) => candidate.id === secret.overriddenBy);
            return (
              <p className="st-help" key={secret.id}>
                <s className="mono">{secret.name}</s> · {origin(secret)}.{" "}
                {winner ? `${origin(winner)} wins.` : secret.precedenceNote}
              </p>
            );
          })}
        </details>
      )}
      <div className="secret-runtime-links">
        <button
          type="button"
          className="text-button"
          onClick={() => settings({ scope: "personal", section: "secrets" })}
        >
          Your secrets
        </button>
        {project && project.currentRole !== "viewer" && project.currentRole !== "guest" && (
          <button
            type="button"
            className="text-button"
            onClick={() => settings({ scope: "project", id: project.id, section: "secrets" })}
          >
            {project.name} secrets
          </button>
        )}
      </div>
      <p className="st-help">Changes reach this workspace on the agent's next step.</p>
    </section>
  );
}

export function SecretNetworkHosts({ workspaceId, empty = false }: { workspaceId: string; empty?: boolean }) {
  const { relevant } = useWorkspaceSecrets(workspaceId);
  const chips = relevant
    .filter((secret) => secret.effective && secret.mode === "brokered")
    .flatMap((secret) =>
      (secret.hosts ?? []).map((host) => (
        <span className="side-tag secret-network-host" key={`${secret.id}:${host}`}>
          <span className="mono">{host}</span>
          <span>for {secret.name}</span>
        </span>
      )),
    );
  return chips.length ? chips : empty ? <p className="st-help">No additional hosts allowed.</p> : null;
}
