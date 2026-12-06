import { useEffect, useId, useRef, useState } from "react";
import { contracts } from "@veltic/shared";
import { idempotencyKey, isCode } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { errorMessage } from "../settings/data.ts";
import { StField } from "../settings/parts.tsx";
import { saveReviewBots, useReviewBots } from "./live-data.ts";

export function ReviewBotSettings({ projectId }: { projectId: string }) {
  const settings = useReviewBots(projectId);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState("");
  const requestKey = useRef("");
  const help = useId();
  const errorElement = useRef<HTMLParagraphElement>(null);
  const fieldElement = useRef<HTMLTextAreaElement>(null);
  const notify = useNotify();
  useEffect(() => {
    if (fieldError) fieldElement.current?.focus();
    else if (error) errorElement.current?.focus();
  }, [error, fieldError]);
  return (
    <section className="integration-provider" aria-label="GitHub review bots">
      <div className="st-row">
        <span className="integration-mark" aria-hidden="true">
          G
        </span>
        <div className="integration-description">
          <strong>Review bots</strong>
          <p>Bring feedback from CodeRabbit and other GitHub review bots into the matching snapshot.</p>
          {settings.data && (
            <p>
              {settings.data.linkState === "linked"
                ? "Linked to GitHub pull requests."
                : "Not linked to a GitHub pull request."}
            </p>
          )}
        </div>
      </div>
      <div className="integration-details review-bot-settings">
        <p className="st-help">
          Enable review pull requests in Repository settings → GitHub. Bot feedback follows the matching snapshot's
          commit. Merging happens in Veltic.
        </p>
        {settings.isPending && (
          <p className="st-help" role="status">
            Loading review bots…
          </p>
        )}
        {settings.isError && (
          <p className="st-help" role="alert">
            Review bots couldn't load.{" "}
            <button className="text-button" onClick={() => void settings.refetch()}>
              Try again
            </button>
          </p>
        )}
        {settings.data &&
          (settings.data.canManage ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!settings.data || draft === null || busy) return;
                requestKey.current ||= idempotencyKey();
                setBusy(true);
                setError("");
                setFieldError("");
                const input = contracts.setReviewBots.input.safeParse({
                  projectId,
                  bots: draft
                    .split(/[\n,]+/)
                    .map((value) => value.trim())
                    .filter(Boolean),
                  expectedRevision: settings.data.revision,
                  idempotencyKey: requestKey.current,
                });
                if (!input.success) {
                  setBusy(false);
                  setFieldError("Use up to 20 GitHub bot usernames, one per line.");
                  return;
                }
                void saveReviewBots(input.data)
                  .then(() => {
                    setDraft(null);
                    requestKey.current = "";
                    notify("Review bots saved.");
                  })
                  .catch(async (cause: unknown) => {
                    const detail = errorMessage(cause);
                    setError(/try again[.!]?$/i.test(detail) ? detail : `${detail} Try again.`);
                    if (isCode(cause, "CONFLICT", "PRECONDITION_FAILED")) {
                      requestKey.current = "";
                      await settings.refetch();
                    }
                  })
                  .finally(() => setBusy(false));
              }}
            >
              <StField
                label="Review bots"
                after={
                  <small id={help} className="st-help">
                    GitHub bot usernames, one per line. CodeRabbit is included by default.
                  </small>
                }
              >
                <textarea
                  className="mono"
                  ref={fieldElement}
                  rows={2}
                  value={draft ?? settings.data.bots.join("\n")}
                  spellCheck={false}
                  autoCapitalize="off"
                  aria-describedby={fieldError ? `${help} ${help}-error` : help}
                  aria-invalid={Boolean(fieldError) || undefined}
                  disabled={busy}
                  onChange={(event) => {
                    setDraft(event.target.value);
                    setError("");
                    setFieldError("");
                    requestKey.current = "";
                  }}
                />
              </StField>
              {(error || fieldError) && (
                <p className="st-help" role="alert" tabIndex={-1} ref={errorElement} id={`${help}-error`}>
                  {fieldError || error}
                </p>
              )}
              <button className="button small" disabled={busy || draft === null}>
                {busy ? "Saving…" : "Save review bots"}
              </button>
            </form>
          ) : (
            <>
              <p className="st-help mono">{settings.data.bots.join(", ") || "No review bots configured."}</p>
              <p className="st-help">Admins manage review bots.</p>
            </>
          ))}
      </div>
    </section>
  );
}
