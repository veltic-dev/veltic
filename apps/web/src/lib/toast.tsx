import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons.tsx";

/* The mockups' toast (#toast) and screen-reader announcer, with an optional Undo. */
type Tone = "done" | "warn" | "info";
interface Toast {
  message: string;
  tone: Tone;
  undo?: (() => void) | undefined;
  /* The button's label when its action isn't an undo, e.g. "Go to Home". */
  undoLabel?: string | undefined;
}
type Options = { tone?: Tone; undo?: () => void; undoLabel?: string; duration?: number };
const ToastContext = createContext<((message: string, options?: Options) => void) | null>(null);
export const useNotify = () => {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error("useNotify needs a ToastProvider");
  return notify;
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hideAfter = useCallback((ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), ms);
  }, []);
  const notify = useCallback(
    (message: string, options: Options = {}) => {
      setAnnouncement(message);
      setToast({
        message,
        tone: options.tone ?? (message.endsWith("…") ? "info" : "done"),
        undo: options.undo,
        undoLabel: options.undoLabel,
      });
      hideAfter(options.duration ?? (options.undo ? 6500 : 4200));
    },
    [hideAfter],
  );
  return (
    <ToastContext.Provider value={notify}>
      {children}
      {createPortal(
        <>
          <div id="announcer" className="sr-only" role="status" aria-live="polite">
            {announcement}
          </div>
          <div
            id="toast"
            data-testid="notification"
            role="status"
            hidden={!toast}
            data-tone={toast?.tone}
            onPointerOver={() => clearTimeout(timer.current)}
            onPointerOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && hideAfter(2000)}
          >
            {toast && (
              <>
                <span className="toast-icon">
                  <Icon
                    name={toast.tone === "warn" ? "alert" : toast.tone === "info" ? "clock" : "checkCircle"}
                    size={15}
                  />
                </span>
                <span>{toast.message}</span>
                {toast.undo && (
                  <button
                    type="button"
                    className="toast-action"
                    onClick={() => {
                      const undo = toast.undo;
                      setToast(null);
                      undo?.();
                    }}
                  >
                    {toast.undoLabel ?? "Undo"}
                  </button>
                )}
              </>
            )}
          </div>
        </>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}
