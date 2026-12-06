import type { AgentEvent } from "@veltic/shared";
import { Icon } from "../../lib/icons.tsx";
import { useProject } from "../../lib/session.ts";
import { useSecrets } from "./data.ts";
import { useAddSecret } from "./open.tsx";

export function BlockedSecretNotice({ event, projectId }: { event: AgentEvent; projectId: string }) {
  const secrets = useSecrets(projectId);
  const project = useProject(projectId);
  const add = useAddSecret();
  const blocked = event.data.secretBlocked as { secretId?: string; name?: string; hosts?: string[]; host?: string };
  if (!blocked.name || !blocked.host) return null;
  const secret = secrets.data?.find((candidate) => candidate.id === blocked.secretId);
  return (
    <div
      className="chat-event blocked-host secret-blocked"
      role="group"
      aria-label={`Blocked stand-in for ${blocked.name}`}
    >
      <p>
        <Icon name="key" size={13} />
        <span>
          Veltic · Blocked a request to <span className="mono">{blocked.host}</span> carrying the stand-in for{" "}
          <span className="mono">{blocked.name}</span>. It's sent only to {(blocked.hosts ?? []).join(", ")}.
        </span>
      </p>
      {secret?.canManage ? (
        <button
          type="button"
          className="button small ghost"
          onClick={() =>
            add({
              secret,
              target: { scope: secret.scope, ...(secret.projectId ? { projectId: secret.projectId } : {}) },
              extraHost: blocked.host,
            })
          }
        >
          Send it to {blocked.host} too
        </button>
      ) : (
        <p className="meta">A {project?.name ?? "project"} admin can add the host.</p>
      )}
    </div>
  );
}
