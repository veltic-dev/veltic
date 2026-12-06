import {
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { draftStore, same, setStatus } from "./store.ts";

/* The mockups' small settings building blocks (settings.js stRow, stSelect; app.js field). */

/* A labelled field whose control is named by the label text alone (mockup field()), with an
   optional note inside the label after the control. */
export function StField({
  label,
  children,
  after,
  className = "",
}: {
  label: ReactNode;
  children: ReactElement<Record<string, unknown>>;
  after?: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <label className={`field ${className}`.trim()}>
      <span id={id}>{label}</span>
      {cloneElement(children, { "aria-labelledby": id })}
      {after}
    </label>
  );
}

export function StRow({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="st-row">
      <div>
        <strong>{title}</strong>
        <p>{description}</p>
      </div>
      {action}
    </div>
  );
}

export function StButton({
  children,
  onClick,
  label,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="button small" onClick={onClick} aria-label={label} disabled={disabled}>
      {children}
    </button>
  );
}

export function Options({ options }: { options: Record<string, string> | Array<[string, string]> }) {
  const entries = Array.isArray(options) ? options : Object.entries(options);
  return (
    <>
      {entries.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </>
  );
}

export const Ico = ({ name, size = 16 }: { name: IconName; size?: number }) => <Icon name={name} size={size} />;

/* The settings form. Save changes in the footer submits it by id (form="st-form"); a
   read-only form disables every control, as the mockup's fieldset does. */
export function StForm({
  onSubmit,
  readonly = false,
  children,
  section,
  scope,
}: {
  onSubmit?: () => void | Promise<void>;
  readonly?: boolean;
  children: ReactNode;
  section: string;
  scope: string;
}) {
  return (
    <form
      id="st-form"
      data-scope={scope}
      data-section={section}
      noValidate={false}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSubmit?.();
      }}
    >
      <fieldset disabled={readonly}>{children}</fieldset>
    </form>
  );
}

/* Form values for one settings section. Edits become a draft that survives switching sections
   during this page session and stays marked unsaved until saved (mockup stRemember). */
export function useStForm<T extends object>(key: string, loaded: T | undefined) {
  const [values, setValues] = useState<T | undefined>(() => draftStore.get<T>(key) ?? loaded);
  const baseline = useRef<T | undefined>(loaded);
  const initialized = useRef<string>("");
  const loadedJson = loaded ? JSON.stringify(loaded) : "";
  useEffect(() => {
    if (!loaded) return;
    baseline.current = loaded;
    const draft = draftStore.get<T>(key);
    setValues(draft ?? loaded);
    if (initialized.current !== key) {
      initialized.current = key;
      setStatus(draft ? "Unsaved changes" : "");
    }
    // loadedJson stands for loaded, which is a new object on every render.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [key, loadedJson]);
  const update = (patch: Partial<T> | ((current: T) => T), status?: string) => {
    if (!values) return;
    const next = typeof patch === "function" ? patch(values) : { ...values, ...patch };
    const dirty = !same(next, baseline.current);
    if (dirty) draftStore.set(key, next);
    else draftStore.clear(key);
    setValues(next);
    setStatus(status ?? (dirty ? "Unsaved changes" : ""));
  };
  /* After a successful save the draft goes and the saved values become the baseline. */
  const saved = (next?: T) => {
    draftStore.clear(key);
    if (next) {
      baseline.current = next;
      setValues(next);
    }
    setStatus("Changes saved");
  };
  const dirty = Boolean(values && !same(values, baseline.current));
  return { values, update, saved, dirty, baseline: baseline.current };
}

/* The current time for relative labels, refreshed while shown. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
/* Whether a one-time code has expired; flips when its time comes. */
export function useExpired(at: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, at - Date.now()) + 10);
    return () => clearTimeout(timer);
  }, [at]);
  return at <= now;
}

/* A segmented radio group (appearance.js apSegmented). */
export function Segmented<V extends string>({
  name,
  legend,
  options,
  value,
  onChange,
  compact = false,
}: {
  name: string;
  legend: string;
  options: Record<V, string>;
  value: V;
  onChange: (value: V) => void;
  compact?: boolean;
}) {
  return (
    <fieldset className={`ap-field${compact ? " segmented-compact" : ""}`}>
      <legend className={compact ? "sr-only" : undefined}>{legend}</legend>
      <div className="segmented" role="radiogroup" aria-label={legend}>
        {(Object.entries(options) as Array<[V, string]>).map(([id, text]) => (
          <label key={id}>
            <input type="radio" name={name} value={id} checked={value === id} onChange={() => onChange(id)} />
            <span>{text}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
