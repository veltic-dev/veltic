import { idempotencyKey, resetSessionCache } from "../../lib/api.ts";
import { relativeTime } from "../../lib/format.ts";
import { useRevokeOtherSessions, useRevokeSession, useSessions } from "./sessions-data.ts";
import { StRow } from "./parts.tsx";
import "./sessions.css";

export function SessionsSettings() {
  const sessions = useSessions();
  const revoke = useRevokeSession();
  const others = useRevokeOtherSessions();
  const current = sessions.data?.find((s) => s.current);
  const busy = revoke.isPending || others.isPending;
  const error = revoke.error || others.error;
  return (
    <section className="session-settings" aria-label="Signed-in sessions">
      <p className="st-intro">Manage the browsers and apps signed in as you.</p>
      <StRow
        title="Sign in on a phone"
        description="Open Veltic on your phone, then enter the code it shows."
        action={
          <a className="button small" href="/device">
            Enter phone code
          </a>
        }
      />
      {sessions.isPending && <p role="status">Loading sessions…</p>}
      {sessions.isError && (
        <div role="alert">
          <p>Sessions could not load.</p>
          <button className="button small" onClick={() => void sessions.refetch()}>
            Try again
          </button>
        </div>
      )}
      {sessions.data && (
        <>
          <ul className="session-list">
            {sessions.data
              .toSorted((a, b) => Number(b.current) - Number(a.current))
              .map((session) => (
                <li key={session.id}>
                  <StRow
                    title={session.name}
                    description={`Signed in ${relativeTime(session.createdAt)} · Active ${relativeTime(session.lastActiveAt)}`}
                    action={
                      <button
                        type="button"
                        className="button small"
                        disabled={busy}
                        aria-label={`Sign out ${session.name}`}
                        onClick={() => {
                          revoke.mutate(
                            {
                              sessionId: session.id,
                              expectedRevision: session.revision,
                              idempotencyKey: idempotencyKey(),
                            },
                            {
                              onSuccess: () => {
                                if (session.current) void resetSessionCache().then(() => location.assign("/sign-in"));
                              },
                            },
                          );
                        }}
                      >
                        {revoke.isPending && revoke.variables?.sessionId === session.id ? "Signing out…" : "Sign out"}
                      </button>
                    }
                  />
                </li>
              ))}
          </ul>
          {current && (
            <button
              type="button"
              className="button"
              disabled={busy || sessions.data.length < 2}
              onClick={() =>
                others.mutate({
                  sessionId: current.id,
                  expectedRevision: current.revision,
                  idempotencyKey: idempotencyKey(),
                })
              }
            >
              {others.isPending ? "Signing out…" : "Sign out other sessions"}
            </button>
          )}
          {others.isSuccess && (
            <p role="status" className="st-help">
              Your other sessions are signed out.
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error.message}{" "}
          <button
            className="signin-text-button"
            onClick={() => {
              revoke.reset();
              others.reset();
              void sessions.refetch();
            }}
          >
            Refresh sessions
          </button>
        </p>
      )}
    </section>
  );
}
