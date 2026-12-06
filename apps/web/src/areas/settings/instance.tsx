import { useRef, useState, type FormEvent } from "react";
import { ConfirmInline } from "../../components/actions.tsx";
import { idempotencyKey } from "../../lib/api.ts";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { QueryState } from "../teams/ui.tsx";
import { errorMessage } from "./data.ts";
import { useInstance, useInstanceMemory, useRunnerAction, useUpdateInstance } from "./instance-data.ts";
import { StRow } from "./parts.tsx";
import "./instance.css";

export function InstanceSettings() {
  const instance = useInstance();
  const update = useUpdateInstance();
  const [error, setError] = useState("");
  const data = instance.data;
  return (
    <section className="instance-settings" aria-label="Instance settings">
      <QueryState pending={instance.isPending} error={instance.isError} retry={instance.refetch}>
        {data && (
          <>
            <p className="st-intro">Server status and sign-in for this installation.</p>
            <dl className="instance-status">
              <div>
                <dt>Version</dt>
                <dd>
                  <code>{data.version}</code>
                </dd>
              </div>
              <div>
                <dt>Database</dt>
                <dd>{data.database.status === "ready" ? "Connected" : "Unavailable"}</dd>
              </div>
              <div>
                <dt>Migrations</dt>
                <dd>
                  {data.database.migrations === "current"
                    ? "Up to date"
                    : data.database.migrations === "pending"
                      ? "Update required"
                      : "Status unavailable"}
                </dd>
              </div>
              <div className="instance-runner-row">
                <dt>Runner</dt>
                <dd>
                  <RunnerStatus runner={data.runner} revision={data.settings.revision} />
                </dd>
              </div>
              {data.runner.status === "connected" && <MemoryRow />}
              <div>
                <dt>Last backup</dt>
                <dd>
                  {data.backup.lastAt ? new Date(data.backup.lastAt).toLocaleString() : "No instance backup recorded"}
                </dd>
              </div>
            </dl>
            <h3>Sign-in</h3>
            <StRow
              title="Sign in with password"
              description="Invited members can use a password. New accounts still need an invitation."
              action={
                <label className="hs-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label="Sign in with password"
                    checked={data.settings.passwordSignin}
                    disabled={update.isPending}
                    onChange={(event) => {
                      setError("");
                      void update
                        .mutateAsync({
                          expectedRevision: data.settings.revision,
                          idempotencyKey: idempotencyKey(),
                          passwordSignin: event.target.checked,
                        })
                        .catch((cause) => setError(errorMessage(cause)));
                    }}
                  />
                  <span className="hs-switch-track" aria-hidden="true" />
                </label>
              }
            />
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <h3>Email</h3>
            <EmailConfiguration />
            <details className="instance-configuration">
              <summary>Configuration sources</summary>
              <p className="st-help">Only setting names and their sources are shown.</p>
              <dl className="instance-status">
                {data.configuration.map((item) => (
                  <div key={item.name}>
                    <dt>
                      <code>{item.name}</code>
                    </dt>
                    <dd>{item.source}</dd>
                  </div>
                ))}
              </dl>
            </details>
          </>
        )}
      </QueryState>
    </section>
  );
}

type Memory = NonNullable<NonNullable<ReturnType<typeof useInstanceMemory>["data"]>["memory"]>;
const reasonText = { count: "workspace limit", budget: "RUNNER_MEMORY_MB budget", memory: "free memory" } as const;

/* The runner samples memory for about two seconds; the row fills in when the reading arrives. */
function MemoryRow() {
  const reading = useInstanceMemory();
  if (!reading.isPending && !reading.data?.memory) return null;
  return (
    <div className="instance-runner-row">
      <dt>Memory</dt>
      <dd>{reading.data?.memory ? <RunnerMemory memory={reading.data.memory} /> : "Measuring…"}</dd>
    </div>
  );
}

/* The runner's admission numbers, content-free: no workspace names or owners. */
function RunnerMemory({ memory }: { memory: Memory }) {
  const room = Math.min(memory.roomMb, memory.budgetMb);
  return (
    <section className="instance-runner" aria-label="Runner memory">
      <span>
        {memory.availableMb} MB available of {memory.totalMb} MB
      </span>
      <dl className="instance-runner-facts">
        <div>
          <dt>Veltic services</dt>
          <dd>{memory.servicesMb === null ? "Not measured" : `${memory.servicesMb} MB`}</dd>
        </div>
        <div>
          <dt>Running workspaces</dt>
          <dd>
            {memory.running} of {memory.maxWorkspaces}, using {memory.workspacesUsedMb} MB, counted as{" "}
            {memory.committedMb} MB
          </dd>
        </div>
        <div>
          <dt>Admission</dt>
          <dd>
            Each workspace counts at least {memory.reserveMb} MB (SANDBOX_RESERVE_MB) against {room} MB, keeping{" "}
            {memory.headroomMb} MB free (RUNNER_HEADROOM_MB); hard limit {memory.limitMb} MB each (SANDBOX_MEMORY_MB),
            budget {memory.budgetMb} MB (RUNNER_MEMORY_MB).{" "}
            {memory.admit
              ? "Another workspace fits now."
              : `Another workspace does not fit now: ${reasonText[memory.reason ?? "memory"]}, short by ${memory.shortMb} MB.`}
          </dd>
        </div>
        <div>
          <dt>Last refused start</dt>
          <dd>
            {memory.lastRefusal
              ? `${new Date(memory.lastRefusal.at).toLocaleString()}: ${reasonText[memory.lastRefusal.reason]}, ${memory.lastRefusal.running} running, ${memory.lastRefusal.availableMb} MB available, short by ${memory.lastRefusal.shortMb} MB`
              : "None since the runner started"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function RunnerStatus({
  runner,
  revision,
}: {
  runner: NonNullable<ReturnType<typeof useInstance>["data"]>["runner"];
  revision: number;
}) {
  const mutation = useRunnerAction();
  const [confirmation, setConfirmation] = useState<{
    action: "revoke" | "rotate";
    expectedRevision: number;
    idempotencyKey: string;
  }>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const revoke = useRef<HTMLButtonElement>(null);
  const rotate = useRef<HTMLButtonElement>(null);
  const close = () => {
    (confirmation?.action === "revoke" ? revoke : rotate).current?.focus();
    setConfirmation(undefined);
  };
  const ask = (action: "revoke" | "rotate") => {
    setError("");
    setMessage("");
    setConfirmation({ action, expectedRevision: revision, idempotencyKey: idempotencyKey() });
  };
  const configured = runner.status !== "not_configured";
  return (
    <section className="instance-runner" aria-label="Instance runner">
      <span>
        {
          { connected: "Connected", offline: "Offline", revoked: "Revoked", not_configured: "Not configured" }[
            runner.status
          ]
        }
      </span>
      {configured && (
        <>
          <dl className="instance-runner-facts">
            <div>
              <dt>Last seen</dt>
              <dd>{runner.lastSeenAt ? new Date(runner.lastSeenAt).toLocaleString() : "Not yet connected"}</dd>
            </div>
            <div>
              <dt>Isolation</dt>
              <dd>{runner.isolation === "gvisor" ? "gVisor" : (runner.isolation ?? "Unknown")}</dd>
            </div>
            <div>
              <dt>Sandbox image</dt>
              <dd>{runner.sandboxImageDigest ? <code>{runner.sandboxImageDigest}</code> : "Not reported"}</dd>
            </div>
            <div>
              <dt>Workspaces</dt>
              <dd>{runner.workspaceCount ?? "Unknown"}</dd>
            </div>
          </dl>
          <p className="st-help">
            Enrollment is on the shared read-only volume. Restart the runner after revoking or rotating enrollment.
          </p>
          <div className="instance-runner-actions">
            <button
              ref={revoke}
              type="button"
              className="button small danger"
              disabled={mutation.isPending}
              onClick={() => ask("revoke")}
            >
              Revoke runner
            </button>
            <button
              ref={rotate}
              type="button"
              className="button small"
              disabled={mutation.isPending}
              onClick={() => ask("rotate")}
            >
              Rotate enrollment
            </button>
          </div>
          {confirmation && (
            <ConfirmInline
              question={
                confirmation.action === "revoke"
                  ? "Revoke runner? Running agents stop. Restart the runner to enroll again."
                  : "Rotate the enrollment secret? The runner reconnects after a restart."
              }
              safeLabel={confirmation.action === "revoke" ? "Keep runner" : "Keep"}
              confirmLabel={confirmation.action === "revoke" ? "Revoke" : "Rotate"}
              busy={mutation.isPending}
              onCancel={close}
              onConfirm={() => {
                setError("");
                void mutation
                  .mutateAsync(confirmation)
                  .then(() => {
                    setMessage(
                      confirmation.action === "revoke"
                        ? "Runner revoked. Restart the runner to enroll again."
                        : "Enrollment rotated. Restart the runner to reconnect.",
                    );
                    close();
                  })
                  .catch((cause) => setError(errorMessage(cause)));
              }}
            />
          )}
          {message && (
            <p className="st-help" role="status">
              {message}
            </p>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}

export function EmailConfiguration({ compact = false }: { compact?: boolean }) {
  const instance = useInstance();
  const [success, setSuccess] = useState(false);
  if (instance.isPending)
    return (
      <p className="st-help" role="status">
        Loading email settings…
      </p>
    );
  if (!instance.data)
    return (
      <p className="form-error" role="alert">
        Email settings could not load.{" "}
        <button type="button" className="signin-text-button" onClick={() => void instance.refetch()}>
          Try again
        </button>
      </p>
    );
  return (
    <>
      <EmailForm
        key={instance.data.settings.revision}
        saved={instance.data.settings}
        compact={compact}
        onSaved={() => setSuccess(true)}
      />
      {success && (
        <p className="st-help" role="status">
          Email settings saved.
        </p>
      )}
    </>
  );
}
function EmailForm({
  saved,
  compact,
  onSaved,
}: {
  saved: NonNullable<ReturnType<typeof useInstance>["data"]>["settings"];
  compact: boolean;
  onSaved: () => void;
}) {
  const update = useUpdateInstance();
  const [provider, setProvider] = useState<"smtp" | "resend" | "none">(saved.email.provider ?? "none");
  const [from, setFrom] = useState(saved.email.from ?? "");
  const [secret, setSecret] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!saved) return;
    setError("");
    try {
      const email = provider === "none" ? ({ provider } as const) : { provider, from, ...(secret ? { secret } : {}) };
      await update.mutateAsync({ expectedRevision: saved.revision, idempotencyKey: idempotencyKey(), email });
      setSecret("");
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };
  const explicit = saved.email.source === "environment";
  return (
    <form className="instance-email" aria-label="Email delivery" onSubmit={(event) => void submit(event)}>
      <p className={compact ? "setup-help" : "st-help"}>
        Send invitations and sign-in links with Resend or your SMTP server.
      </p>
      {explicit && (
        <p className="st-help">Email is configured by environment variables. They take priority over saved settings.</p>
      )}
      <fieldset disabled={update.isPending || explicit}>
        <label className="field">
          <span>Delivery provider</span>
          <select
            value={provider}
            onChange={(event) => {
              setProvider(event.target.value as typeof provider);
              setError("");
            }}
          >
            <option value="none">Set up later</option>
            <option value="resend">Resend</option>
            <option value="smtp">SMTP</option>
          </select>
        </label>
        {provider !== "none" && (
          <>
            <label className="field">
              <span>From address</span>
              <input
                type="email"
                value={from}
                required
                autoComplete="email"
                onChange={(event) => setFrom(event.target.value)}
                placeholder="hello@example.com"
              />
            </label>
            {saved.email.configured && saved.email.provider === provider ? (
              <SavedSecret
                label={provider === "smtp" ? "SMTP URL" : "Resend API key"}
                value={secret}
                onChange={setSecret}
              />
            ) : (
              <ValueField
                label={provider === "smtp" ? "SMTP URL" : "Resend API key"}
                value={secret}
                onChange={setSecret}
                allowFile={false}
              />
            )}
            {provider === "smtp" && (
              <p className="st-help">Use smtps://user:password@host:465, or smtp:// with STARTTLS.</p>
            )}
          </>
        )}
        {!explicit && (
          <button
            type="submit"
            className="button"
            disabled={
              update.isPending ||
              (provider !== "none" && !secret && (!saved.email.configured || saved.email.provider !== provider))
            }
          >
            {update.isPending ? "Saving…" : "Save email settings"}
          </button>
        )}
      </fieldset>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
