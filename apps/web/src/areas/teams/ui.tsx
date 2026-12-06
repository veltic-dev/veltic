import { useId, useRef, useState, type ReactNode } from "react";
import { idempotencyKey, isCode, queryClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { Avatar } from "../../lib/ui.tsx";
import { errorMessage } from "../settings/data.ts";

export const ORGANIZATION_ROLES = { admin: "Admin", billing: "Billing", member: "Member", viewer: "Viewer (free)" };
export const PROJECT_ROLES = { admin: "Admin", member: "Member", viewer: "Viewer", guest: "Guest" };
export function ChipToggle({
  selected,
  onChange,
  children,
  label,
}: {
  selected: boolean;
  onChange: (selected: boolean) => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      className="chip-toggle"
      aria-label={label}
      aria-pressed={selected}
      onClick={() => onChange(!selected)}
    >
      {selected && <Icon name="check" size={12} />}
      {children}
    </button>
  );
}
export function MonthlyBudget({
  value,
  onChange,
  onBlur,
}: {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
}) {
  const id = useId();
  return (
    <label className="field">
      <span id={id}>Monthly budget</span>
      <span className="people-budget-input">
        <span aria-hidden="true">$</span>
        <input
          aria-labelledby={id}
          aria-describedby={`${id}-help`}
          type="number"
          min={0}
          max={1000000}
          step="0.01"
          placeholder="No limit"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={(event) => {
            if (event.currentTarget.reportValidity()) onBlur?.();
          }}
        />
      </span>
      <small id={`${id}-help`} className="st-help">
        Optional. Agents stop at this limit.
      </small>
    </label>
  );
}
export function PersonAvatar({ id, name, email = "" }: { id: string; name: string; email?: string }) {
  return (
    <Avatar
      person={{
        id,
        name,
        email,
        initials: name
          .split(/\s+/)
          .map((part) => part[0])
          .slice(0, 2)
          .join(""),
      }}
    />
  );
}
export function QueryState({
  pending,
  error,
  retry,
  children,
}: {
  pending: boolean;
  error: boolean;
  retry: () => unknown;
  children: ReactNode;
}) {
  if (pending)
    return (
      <div className="people-loading" role="status">
        Loading…
      </div>
    );
  if (error)
    return (
      <div className="notice warn" role="alert">
        <span>This information could not be loaded.</span>
        <button className="button small" onClick={() => void retry()}>
          Try again
        </button>
      </div>
    );
  return children;
}
export function ActionError({ error }: { error: string }) {
  return error ? (
    <p className="form-error" role="alert">
      {error}
    </p>
  ) : null;
}
export function usePeopleAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const busy = useRef(false);
  const retry = useRef<{ signature: string; key: string; action: (key: string) => Promise<unknown> } | undefined>(
    undefined,
  );
  const run = async (signature: string, action: (key: string) => Promise<unknown>, message = "Changes saved.") => {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setError("");
    setStatus("");
    // Keep the original payload and key together when a response is lost.
    const attempt =
      retry.current?.signature === signature ? retry.current : { signature, key: idempotencyKey(), action };
    retry.current = attempt;
    try {
      await attempt.action(attempt.key);
      retry.current = undefined;
      setStatus(message);
      return true;
    } catch (failure) {
      if (isCode(failure, "PRECONDITION_FAILED", "CONFLICT")) {
        retry.current = undefined;
        await queryClient.invalidateQueries();
        setError("This changed elsewhere. Review the updated values and try again.");
      } else setError(errorMessage(failure));
      return false;
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return { pending, error, status, run };
}
export function ActionStatus({ action }: { action: ReturnType<typeof usePeopleAction> }) {
  return (
    <>
      <ActionError error={action.error} />
      <span className="people-status" role="status">
        {action.pending ? "Saving…" : action.status}
      </span>
    </>
  );
}
