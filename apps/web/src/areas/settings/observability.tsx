import { useEffect, useId, useRef, useState } from "react";
import { AddButton, ConfirmInline, TestResult } from "../../components/actions.tsx";
import { plural, relativeTime } from "../../lib/format.ts";
import { signal } from "./signal.ts";
import { contracts } from "@veltic/shared";
import { idempotencyKey, isCode, queryClient, trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import { SavedSecret, ValueField } from "../secrets/fields.tsx";
import { QueryState } from "../teams/ui.tsx";
import { errorMessage } from "./data.ts";
import {
  useObservability,
  useObservabilityBusy,
  useObservabilityDisable,
  useObservabilityTest,
  useObservabilityUpdate,
} from "./observability-data.ts";
import { StField, StRow, useNow } from "./parts.tsx";
import { setStatus, useSettingsState } from "./store.ts";
import "./observability.css";

const DESCRIPTION =
  "Send traces of your organization's Desk runs and project trigger deliveries to your own OpenTelemetry collector. Personal agents and personal Desks are never included.";
type Header = { id: string; name: string; value?: string; saved: boolean };
type Draft = { endpoint: string; captureContent: boolean; headers: Header[] };
type Configuration = NonNullable<ReturnType<typeof useObservability>["data"]>;
const editableRole = (role?: string) => role === "owner" || role === "admin";
const fromSaved = (value: Configuration): Draft => ({
  endpoint: value.endpoint ?? "",
  captureContent: value.captureContent,
  headers: value.headerNames.map((name) => ({ id: crypto.randomUUID(), name, saved: true })),
});

const testFeedback = signal<{ delivered: boolean; text: string } | undefined>(undefined);

export function OrganizationObservability() {
  const editable = editableRole(useMe().data?.role);
  const settings = useObservability(editable);
  return (
    <section className="observability-settings" aria-label="Organization observability">
      <p className="st-intro">{DESCRIPTION}</p>
      {editable ? (
        <QueryState pending={settings.isPending} error={settings.isError} retry={settings.refetch}>
          {settings.data && <ObservabilityForm configuration={settings.data} />}
        </QueryState>
      ) : (
        <p className="st-help">Owners and Admins manage observability.</p>
      )}
    </section>
  );
}

function ObservabilityForm({ configuration }: { configuration: Configuration }) {
  const [draft, setDraft] = useState(() => fromSaved(configuration));
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const setTestResult = testFeedback.set;
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    testFeedback.set(undefined);
  }, []);
  const revision = useRef(configuration.revision);
  const update = useObservabilityUpdate();
  const disable = useObservabilityDisable();
  const sendTest = useObservabilityTest();
  const busy = useObservabilityBusy();
  const now = useNow();
  const endpointHelp = useId();
  const form = useRef<HTMLFormElement>(null);
  const errorElement = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorElement.current?.focus();
  }, [error]);
  useEffect(() => {
    if (revision.current === configuration.revision) return;
    revision.current = configuration.revision;
    setDraft(fromSaved(configuration));
    setDirty(false);
  }, [configuration]);
  const change = (patch: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    setError("");
    setTestResult(undefined);
    setStatus("Unsaved changes");
  };
  const endpointChanged = Boolean(
    configuration.endpoint &&
    URL.canParse(draft.endpoint) &&
    new URL(configuration.endpoint).origin !== new URL(draft.endpoint).origin,
  );
  const headerChange = (id: string, patch: Partial<Header>) =>
    change({ headers: draft.headers.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  const failure = async (cause: unknown) => {
    if (isCode(cause, "PRECONDITION_FAILED", "CONFLICT")) {
      setError("These settings changed elsewhere. Review the updated values and save again.");
      await queryClient.invalidateQueries({ queryKey: trpc.observability.pathKey() });
    } else setError(errorMessage(cause));
  };
  const save = async () => {
    if (!form.current?.reportValidity() || busy) return;
    setError("");
    setTestResult(undefined);
    try {
      const input = contracts.observabilityUpdate.input.safeParse({
        endpoint: draft.endpoint.trim(),
        protocol: "http/json",
        captureContent: draft.captureContent,
        headers: draft.headers.map(({ name, value }) => ({
          name: name.trim(),
          ...(value === undefined ? {} : { value }),
        })),
        expectedRevision: configuration.revision,
        idempotencyKey: idempotencyKey(),
      });
      if (!input.success) {
        setError(input.error.issues[0]?.message ?? "Check these settings and try again.");
        return;
      }
      await update.mutateAsync(input.data);
      setDirty(false);
      setStatus("Changes saved");
    } catch (cause) {
      await failure(cause);
    } finally {
      update.reset();
    }
  };
  const test = async () => {
    if (busy || dirty || !configuration.enabled) return;
    setError("");
    setTestResult(undefined);
    try {
      const result = await sendTest.mutateAsync({
        expectedRevision: configuration.revision,
        idempotencyKey: idempotencyKey(),
      });
      setTestResult({
        delivered: result.delivered,
        text: result.delivered
          ? `Delivered · ${Math.round(result.durationMs)} ms`
          : (result.error ?? "The collector could not receive the test trace."),
      });
    } catch (cause) {
      setTestResult({ delivered: false, text: errorMessage(cause) });
    }
  };
  return (
    <>
      {configuration.enabled && (
        <p className={`observability-status${configuration.status.lastError ? " retrying" : ""}`} role="status">
          {configuration.status.lastError ? (
            <>{configuration.status.lastError} · Retrying</>
          ) : configuration.status.lastExportAt ? (
            <>
              Last export {relativeTime(configuration.status.lastExportAt, now)} ·{" "}
              {plural(configuration.status.spanCount, "span")}
            </>
          ) : (
            <>Waiting for the first export · {plural(configuration.status.spanCount, "span")}</>
          )}
        </p>
      )}
      <form
        id="st-form"
        ref={form}
        data-scope="organization"
        data-section="observability"
        onSubmit={(event) => {
          event.preventDefault();
          const submitter = (event.nativeEvent as SubmitEvent).submitter;
          void (submitter instanceof HTMLButtonElement && submitter.value === "test" ? test() : save());
        }}
      >
        <fieldset disabled={busy}>
          <StField
            label="Endpoint"
            after={
              <small id={endpointHelp} className="st-help">
                OTLP over HTTP.
              </small>
            }
          >
            <input
              required
              type="url"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={endpointHelp}
              placeholder="https://otel.example.com/v1/traces"
              value={draft.endpoint}
              onChange={(event) =>
                change({
                  endpoint: event.target.value,
                  headers: draft.headers.map((header) => ({ ...header, value: "", saved: false })),
                })
              }
            />
          </StField>
          <StRow title="Protocol" description="HTTP/JSON" />
          <div className="observability-headers">
            <div className="observability-heading">
              <h3>Headers</h3>
              <AddButton
                onClick={() =>
                  change({
                    headers: [...draft.headers, { id: crypto.randomUUID(), name: "", value: "", saved: false }],
                  })
                }
              >
                Add header
              </AddButton>
            </div>
            {endpointChanged && <p className="st-help">Re-enter header values for the new endpoint</p>}
            {draft.headers.length > 0 && (
              <div className="observability-column-labels" aria-hidden="true">
                <span>Name</span>
                <span>Value</span>
              </div>
            )}
            {draft.headers.map((header, index) => (
              <div className="observability-header" key={header.id}>
                <StField label={`Header name ${index + 1}`}>
                  <input
                    required
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Authorization"
                    value={header.name}
                    readOnly={header.saved}
                    onChange={(event) => headerChange(header.id, { name: event.target.value })}
                  />
                </StField>
                {header.saved ? (
                  <SavedSecret
                    label={`Header value ${index + 1}`}
                    value={header.value ?? ""}
                    onChange={(value) => headerChange(header.id, { value })}
                    onCancel={() => headerChange(header.id, { value: undefined })}
                    preserveWhitespace
                  />
                ) : (
                  <ValueField
                    label={`Header value ${index + 1}`}
                    value={header.value ?? ""}
                    onChange={(value) => headerChange(header.id, { value })}
                    allowFile={false}
                    preserveWhitespace
                  />
                )}
                <button
                  type="button"
                  className="icon-button observability-remove"
                  aria-label={`Remove header ${index + 1}`}
                  onClick={() => change({ headers: draft.headers.filter((row) => row.id !== header.id) })}
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            ))}
            {!draft.headers.length && <p className="st-help">No headers added.</p>}
          </div>
          <label className="hs-switch observability-capture">
            <span className="people-switch-copy">
              <strong>Include prompts and responses</strong>
              <small id="observability-capture-help">
                Secret values are always removed. Personal work is never sent.
              </small>
            </span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Include prompts and responses"
              aria-describedby="observability-capture-help"
              checked={draft.captureContent}
              onChange={(event) => change({ captureContent: event.target.checked })}
            />
            <span className="hs-switch-track" aria-hidden="true" />
          </label>
          {dirty && <p className="st-help">Save changes before sending a test trace.</p>}
          {error && (
            <p ref={errorElement} className="form-error" role="alert" tabIndex={-1}>
              {error}
            </p>
          )}
          {configuration.enabled && (
            <button
              type="button"
              className="button ghost danger small observability-disable"
              onClick={() => setConfirm(true)}
            >
              Disable
            </button>
          )}
          {confirm && (
            <ConfirmInline
              question="Turn off export? Traces stop leaving Veltic."
              safeLabel="Keep exporting"
              confirmLabel="Turn off"
              busy={busy}
              onCancel={() => setConfirm(false)}
              onConfirm={async () => {
                setError("");
                setTestResult(undefined);
                try {
                  await disable.mutateAsync({
                    expectedRevision: configuration.revision,
                    idempotencyKey: idempotencyKey(),
                  });
                  setStatus("Observability disabled");
                  setConfirm(false);
                } catch (cause) {
                  await failure(cause);
                }
              }}
            />
          )}
        </fieldset>
      </form>
    </>
  );
}

export function ObservabilityFooter() {
  const editable = editableRole(useMe().data?.role);
  const { status } = useSettingsState();
  const dialog = useDialog();
  const settings = useObservability(editable);
  const busy = useObservabilityBusy();
  const dirty = status === "Unsaved changes";
  const testResult = testFeedback.use();
  return (
    <>
      <span className="st-save-status" role="status">
        {busy ? "Working…" : status}
      </span>
      {editable && (
        <div className="observability-test-actions">
          {testResult && <TestResult success={testResult.delivered}>{testResult.text}</TestResult>}
          <button
            className="button"
            type="submit"
            form="st-form"
            name="observabilityAction"
            value="test"
            disabled={busy || dirty || !settings.data?.enabled}
          >
            Send test trace
          </button>
        </div>
      )}
      <button className="button" onClick={dialog.close}>
        Done
      </button>
      {editable && (
        <>
          <button
            className="button primary"
            type="submit"
            form="st-form"
            disabled={busy || !settings.data || (!dirty && settings.data.enabled)}
          >
            Save
          </button>
        </>
      )}
    </>
  );
}
