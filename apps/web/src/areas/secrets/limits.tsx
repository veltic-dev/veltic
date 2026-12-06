import { computeName, useComputeProfile } from "../settings/compute-data.ts";

export function SecretLimits({ mode }: { mode?: "brokered" | "app" }) {
  const builtIn = computeName(useComputeProfile().data);
  return (
    <div className="secret-limits">
      {(!mode || mode === "brokered") && (
        <p>
          <strong>Sent only to chosen hosts.</strong> Your code and the agent get a stand-in, such as{" "}
          <code>sk_live_vsec_…</code>, in <code>.env.local</code>. When the workspace makes an HTTPS request to one of
          the secret's hosts, Veltic swaps in the real value in the headers and URL path or query, never the body.
          Requests using HTTP do not get the real value. A stand-in sent to another host that handles secrets is blocked
          and counted. Hosts without a secret keep their encrypted connection, so a stand-in sent there passes through
          as inert text and isn't counted. The preview browser, Java, Rust with bundled certificate roots and
          certificate-pinning tools don't trust the workspace certificate; they need Visible to the app. HTTP/2-only
          clients such as gRPC also need Visible to the app. Sandboxes created before October 19, 2026 need restoring
          into a new sandbox before secrets sent only to hosts work.
        </p>
      )}
      {(!mode || mode === "app") && (
        <p>
          <strong>Visible to the app.</strong> The real value is written to <code>.env.local</code> in each of the
          agent's repositories, outside Git. Your app, the agent and anything it runs can read it, print it or send it
          anywhere the workspace may reach. Veltic hides it in the transcripts, terminals and logs it keeps, and won't
          share changes that contain it.
        </p>
      )}
      {!mode && (
        <>
          <p>
            <strong>Your devices.</strong> Agents on Veltic Host devices get only secrets visible to the app. Secrets
            sent only to hosts work on {builtIn} for now.
          </p>
          <p>
            <strong>Model provider keys.</strong> Keys for Anthropic, OpenAI, xAI and other model providers used by
            coding tools are never sent only to hosts. Coding tools like Claude Code and Codex talk to their provider
            directly, and Veltic never intercepts that traffic. Keep such keys visible to the app, or add them under API
            keys for Veltic's own agents.
          </p>
          <p>
            <strong>Who gets what.</strong> Your personal secrets reach only your agents. Project secrets reach every
            member's agents in that project, and its desks. Organization secrets reach every agent in the organization.
            The most specific value wins: yours in one project, then yours everywhere, then the project's, then the
            organization's. Desks never get anyone's personal secrets.
          </p>
          <p>
            <strong>How they're kept.</strong> Values are encrypted and never shown again after saving. Ask Veltic,
            notifications and the audit log see names, never values, and personal secrets never appear in the audit log.
          </p>
        </>
      )}
    </div>
  );
}

export function HowSecretsReachAgents() {
  return (
    <details className="rv-disclosure secret-disclosure">
      <summary>How secrets reach agents</summary>
      <SecretLimits />
    </details>
  );
}
