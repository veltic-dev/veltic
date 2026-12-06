import { useEffect, useRef, type ComponentProps, type ReactNode } from "react";
import { Icon } from "../lib/icons.tsx";
import { useNotify } from "../lib/toast.tsx";
import "./actions.css";

export function CopyButton({
  value,
  label = "Copy",
  ...props
}: Omit<ComponentProps<"button">, "onClick"> & { value: string; label?: string }) {
  const notify = useNotify();
  return (
    <button
      type="button"
      className="button ghost small"
      {...props}
      onClick={() => {
        void navigator.clipboard
          .writeText(value)
          .then(() => notify("Copied"))
          .catch(() => notify("Could not copy. Try again.", { tone: "warn" }));
      }}
    >
      <Icon name="copy" size={14} />
      {label}
    </button>
  );
}

export function CopyCode({ value, label }: { value: string; label?: string }) {
  return (
    <div className="copy-code">
      <code>{value}</code>
      <CopyButton value={value} aria-label={label} />
    </div>
  );
}

export function ConfirmInline({
  question,
  safeLabel,
  confirmLabel,
  onConfirm,
  busy,
  onCancel,
}: {
  question: string;
  safeLabel: string;
  confirmLabel: string;
  onConfirm: () => void;
  busy?: boolean;
  onCancel: () => void;
}) {
  const safe = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    safe.current?.focus();
  }, []);
  return (
    <div className="confirm-inline" role="group" aria-label={question}>
      <p>{question}</p>
      <div className="actions">
        <button ref={safe} type="button" className="button small" disabled={busy} onClick={onCancel}>
          {safeLabel}
        </button>
        <button type="button" className="button danger small" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function TestResult({ success, children }: { success: boolean; children: ReactNode }) {
  return (
    <span className={`test-result ${success ? "success" : "failure"}`} role="status">
      <Icon name={success ? "check" : "alert"} size={14} />
      {success ? children : <>Failed · {children}</>}
    </span>
  );
}

export function StatusLine({ label, status = "running" }: { label: string; status?: string }) {
  return (
    <span className="status-line">
      <span className={`dot ${status}`} aria-hidden="true" />
      {label}
    </span>
  );
}

export function AddButton({ children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" className="button ghost small" {...props}>
      <Icon name="plus" size={14} />
      {children}
    </button>
  );
}
