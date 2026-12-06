import { createContext, useContext, useEffect, useRef, type ReactNode, type KeyboardEvent } from "react";
import { Icon } from "../../lib/icons.tsx";

export const PhoneTitleContext = createContext<(title: string) => void>(() => {});

export function Title({
  title,
  subtitle,
  action,
  navigationOnly = false,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  navigationOnly?: boolean;
}) {
  const setTitle = useContext(PhoneTitleContext);
  useEffect(() => {
    setTitle(title);
    document.title = `${title} · Veltic`;
    if (document.activeElement?.id === "main")
      document.getElementById("companion-title")?.focus({ preventScroll: true });
  }, [title, setTitle]);
  if (navigationOnly) return null;
  return (
    <div className="cp-large">
      <div className="cp-heading">
        <h1 id="companion-title" tabIndex={-1}>
          {title}
        </h1>
        {action}
      </div>
      {subtitle && <div className="cp-subtitle">{subtitle}</div>}
    </div>
  );
}
export function moveTab(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
  const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? tabs.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  tabs[next]?.focus();
  tabs[next]?.click();
}
export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="cp-section" aria-label={title}>
      <div className="cp-section-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}
export function Skeleton() {
  return (
    <div className="cp-skeleton" role="status" aria-label="Loading">
      <div />
      <div />
      <div />
      <span className="sr-only">Loading</span>
    </div>
  );
}
export function LoadError({
  retry,
  children = "This screen could not load.",
}: {
  retry: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="cp-empty" role="alert">
      <p>{children}</p>
      <button className="button" onClick={retry}>
        Try again
      </button>
    </div>
  );
}
export function Sheet({
  title,
  children,
  close,
  full = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  full?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(close);
  const touch = useRef<number | null>(null);
  useEffect(() => {
    closeRef.current = close;
  }, [close]);
  useEffect(() => {
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    (dialog.querySelector<HTMLElement>("[data-autofocus]") ?? dialog).focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`cp-sheet${full ? " cp-sheet-full" : ""}`}
      aria-label={title}
      tabIndex={-1}
      onCancel={(event) => {
        event.preventDefault();
        closeRef.current();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab" || event.defaultPrevented) return;
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>(
            "button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])",
          ),
        ].filter((element) => element.getClientRects().length > 0 && !element.closest("[inert]"));
        const first = controls[0];
        const last = controls.at(-1);
        if (!first || !last) {
          event.preventDefault();
          return;
        }
        if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
          event.preventDefault();
          last.focus();
        } else if (
          !event.shiftKey &&
          (document.activeElement === last || document.activeElement === event.currentTarget)
        ) {
          event.preventDefault();
          first.focus();
        }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientY < rect.top || event.clientX < rect.left || event.clientX > rect.right) closeRef.current();
      }}
    >
      <header
        className="cp-sheet-head"
        onTouchStart={(event) => {
          touch.current = event.touches[0]?.clientY ?? null;
        }}
        onTouchEnd={(event) => {
          const y = event.changedTouches[0]?.clientY;
          if (touch.current !== null && y !== undefined && y - touch.current > 65) closeRef.current();
          touch.current = null;
        }}
      >
        <span className="cp-grabber" aria-hidden="true" />
        <h2>{title}</h2>
        <button className="icon-button" aria-label="Close sheet" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <div className="cp-sheet-body">{children}</div>
    </dialog>
  );
}
export function haptic() {
  navigator.vibrate?.(8);
}
