import { createRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { rootRoute } from "../../shell/routes.tsx";
import { OrgMark } from "../settings/identity.tsx";
import { useAcceptInvitation, useInvitationPreview, type InvitationCredentials } from "./data.ts";
import { ORGANIZATION_ROLES } from "../teams/ui.tsx";

type Credentials = InvitationCredentials;
function JoinPage() {
  const navigate = useNavigate();
  const [credentials, setCredentials] = useState<Credentials | undefined>(() => {
    const token = new URLSearchParams(location.hash.slice(1)).get("token");
    return token ? { token } : undefined;
  });
  const [email, setEmail] = useState("");
  const [invitationId, setInvitationId] = useState("");
  const [code, setCode] = useState("");
  const preview = useInvitationPreview(credentials);
  const accept = useAcceptInvitation();
  useEffect(() => {
    document.title = "Join organization · Veltic";
    history.replaceState(null, "", location.pathname);
  }, []);
  const invitation = preview.data;
  return (
    <main className="sign-in" id="main">
      <div className="sign-in-card join-card">
        {credentials ? (
          <>
            {preview.isPending && (
              <p role="status" className="people-loading">
                Loading invitation…
              </p>
            )}
            {preview.isError && (
              <>
                <h1>Invitation unavailable</h1>
                <p className="form-error" role="alert">
                  This invitation is invalid or expired. Ask for a new invitation.
                </p>
                <button className="button" onClick={() => setCredentials(undefined)}>
                  Use an invitation code
                </button>
              </>
            )}
            {invitation && (
              <>
                <OrgMark org={{ ...invitation.accountMark, name: invitation.accountName }} />
                <h1>
                  {invitation.inviterName} invited you to {invitation.accountName} as{" "}
                  {ORGANIZATION_ROLES[invitation.role].replace(" (free)", "")}
                </h1>
                {invitation.guest && <p className="st-help">Only sees this project</p>}
                {invitation.projects.length > 0 && (
                  <div className="people-chips" aria-label="Invited projects">
                    {invitation.projects.map((project) => (
                      <span className="md-tag" key={project.id}>
                        {project.name}
                      </span>
                    ))}
                  </div>
                )}
                <p className="meta">Shared projects never open another person's private workspaces.</p>
                {accept.isError && (
                  <p className="form-error" role="alert">
                    {accept.error.message}
                  </p>
                )}
                <button
                  className="button primary"
                  disabled={accept.isPending}
                  onClick={() =>
                    void accept
                      .mutateAsync(credentials)
                      .then(() => navigate({ to: "/" }))
                      .catch(() => {})
                  }
                >
                  {accept.isPending ? "Joining…" : "Join"}
                </button>
              </>
            )}
          </>
        ) : (
          <>
            <div className="brand">
              <a href="/">
                <img src="/favicon.svg" alt="" />
                Veltic
              </a>
            </div>
            <h1>Use an invitation code</h1>
            <p className="meta">Enter the invitation details from your email.</p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                setCredentials({ invitationId, email, code });
              }}
            >
              <label className="field">
                <span>Invitation ID</span>
                <input
                  required
                  value={invitationId}
                  autoComplete="off"
                  onChange={(event) => setInvitationId(event.target.value.trim())}
                />
              </label>
              <label className="field">
                <span>Email</span>
                <input
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              <label className="field">
                <span>Invitation code</span>
                <input
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                />
              </label>
              <button className="button primary" type="submit">
                Review invitation
              </button>
            </form>
          </>
        )}
        <Link className="people-signin-link" to="/sign-in">
          Back to sign in
        </Link>
      </div>
    </main>
  );
}
export const joinRoute = createRoute({ getParentRoute: () => rootRoute, path: "/join", component: JoinPage });
