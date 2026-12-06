import { useEffect, useId, useRef, useState } from "react";
import { contracts } from "@veltic/shared";
import { idempotencyKey, isCode, queryClient, trpc } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { ConfirmInline, CopyCode } from "../../components/actions.tsx";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { errorMessage } from "../settings/data.ts";
import { connectSentry, disconnectSentry, useSentrySetup } from "./live-data.ts";

export function SentrySettings({ projectId }: { projectId: string }) {
  const setup = useSentrySetup(projectId);
  const [expanded, setExpanded] = useState(false);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const requestKey = useRef("");
  const detailsId = useId();
  const errorElement = useRef<HTMLParagraphElement>(null);
  const notify = useNotify();
  useEffect(() => {
    if (error) errorElement.current?.focus();
  }, [error]);
  const save = async (disconnect = false) => {
    if (!setup.data || busy || (!disconnect && !secret.trim())) return;
    setBusy(true);
    setError("");
    requestKey.current ||= idempotencyKey();
    try {
      const input = {
        projectId,
        expectedRevision: setup.data.revision,
        idempotencyKey: requestKey.current,
      };
      const parsed = contracts.connectSentry.input.shape.clientSecret.safeParse(secret);
      if (!disconnect && !parsed.success) {
        setError(parsed.error.issues[0]?.message ?? "Check the client secret and try again.");
        return;
      }
      const saved = disconnect
        ? await disconnectSentry(input)
        : await connectSentry({ ...input, clientSecret: parsed.data! });
      setSecret("");
      requestKey.current = "";
      queryClient.setQueryData(trpc.sentrySetup.get.queryKey({ projectId }), saved);
      setConfirm(false);
      notify(disconnect ? "Sentry disconnected." : "Sentry webhook connected.");
    } catch (cause) {
      const detail = errorMessage(cause);
      setError(/try again[.!]?$/i.test(detail) ? detail : `${detail} Try again.`);
      if (isCode(cause, "CONFLICT", "PRECONDITION_FAILED")) {
        requestKey.current = "";
        await setup.refetch();
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="integration-provider" aria-label="Sentry integration">
      <div className="st-row">
        <span className="integration-mark" aria-hidden="true">
          S
        </span>
        <div className="integration-description">
          <strong>Sentry</strong>
          <p>Investigate issues and alerts with your automations.</p>
          {setup.data && <p>{setup.data.connected ? "Webhook connected" : "Not connected"}</p>}
        </div>
        {setup.data?.canManage && (
          <div className="integration-actions">
            <button
              type="button"
              className="button small"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => {
                setExpanded(!expanded);
                setSecret("");
                setError("");
                requestKey.current = "";
              }}
              disabled={busy}
            >
              {setup.data.connected ? "Webhook settings" : "Connect with a webhook"}
            </button>
          </div>
        )}
      </div>
      {setup.isPending && (
        <p className="st-help" role="status">
          Loading Sentry setup…
        </p>
      )}
      {setup.isError && (
        <p className="st-help" role="alert">
          Sentry setup couldn't load.{" "}
          <button className="text-button" onClick={() => void setup.refetch()}>
            Try again
          </button>
        </p>
      )}
      {setup.data && !setup.data.canManage && (
        <p className="st-help integration-details">Admins manage the Sentry webhook.</p>
      )}
      {setup.data?.canManage && expanded && (
        <div className="integration-details" id={detailsId}>
          <form
            className="integration-inline sentry-setup"
            aria-label="Sentry webhook setup"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="field">
              <span>Webhook URL</span>
              {setup.data.webhookUrl ? (
                <CopyCode value={setup.data.webhookUrl} label="Copy webhook URL" />
              ) : (
                <p className="st-help">Connect or replace the secret to display a new URL.</p>
              )}
            </div>
            <p className="st-help">
              {setup.data.instructions} Copy the new URL now; it is shown once. Connecting again invalidates the
              previous URL.
            </p>
            {setup.data.connected ? (
              <SavedSecret
                key={setup.data.revision}
                label="Client Secret"
                value={secret}
                onChange={(value) => {
                  setSecret(value);
                  requestKey.current = "";
                }}
              />
            ) : (
              <ValueField
                label="Client Secret"
                value={secret}
                onChange={(value) => {
                  setSecret(value);
                  requestKey.current = "";
                }}
                allowFile={false}
              />
            )}
            <p className="st-help">
              {setup.data.connected
                ? "Encrypted in Veltic."
                : "Encrypted in Veltic. The saved secret is never shown again."}
            </p>
            {error && (
              <p className="st-help" role="alert" tabIndex={-1} ref={errorElement}>
                {error}
              </p>
            )}
            <div className="actions">
              {setup.data.connected && (
                <button
                  type="button"
                  className="button ghost danger small"
                  disabled={busy}
                  onClick={() => setConfirm(true)}
                >
                  Disconnect
                </button>
              )}
              {(!setup.data.connected || secret.trim()) && (
                <button className="button small primary" disabled={busy || !secret.trim()}>
                  {busy ? "Saving…" : setup.data.connected ? "Save secret" : "Connect Sentry"}
                </button>
              )}
            </div>
          </form>
          {confirm && (
            <ConfirmInline
              question="Disconnect Sentry? Its issues and alerts will stop triggering automations."
              safeLabel="Keep Sentry"
              confirmLabel="Disconnect Sentry"
              busy={busy}
              onCancel={() => setConfirm(false)}
              onConfirm={() => {
                requestKey.current = "";
                void save(true);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
