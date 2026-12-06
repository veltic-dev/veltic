import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons.tsx";

/* One modal dialog at a time, with the mockups' markup: <dialog id="dialog"> holding a head,
   a body and an optional footer. Opening while open swaps the content; closing returns
   focus to whatever opened it. */
interface DialogContent {
  title: ReactNode;
  back?: ReactNode;
  body: ReactNode;
  footer?: ReactNode;
  className?: string;
  /* Called when this content's dialog closes (not when other content replaces it). */
  onClose?: () => void;
  onDismiss?: () => void;
}
interface DialogApi {
  open: (content: DialogContent) => void;
  close: () => void;
  isOpen: boolean;
}
const DialogContext = createContext<DialogApi | null>(null);
export const useDialog = () => {
  const api = useContext(DialogContext);
  if (!api) throw new Error("useDialog needs a DialogProvider");
  return api;
};

export function DialogProvider({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<Element | null>(null);
  const openedAt = useRef(0);
  const pressOnBackdrop = useRef(false);
  const [content, setContent] = useState<DialogContent | null>(null);

  const open = useCallback((next: DialogContent) => {
    const dialog = ref.current;
    if (dialog && !dialog.open) {
      trigger.current = document.activeElement;
      openedAt.current = Date.now();
    }
    setContent(next);
  }, []);
  const close = useCallback(() => {
    ref.current?.close();
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !content) return;
    const opening = !dialog.open;
    if (opening) dialog.showModal();
    /* showModal() focuses the close button; the dialog itself (or its [autofocus]) should
       take focus when it opens, and when swapped content dropped focus. React doesn't render
       autoFocus as an attribute, so components mark the field with data-autofocus. */
    if (opening || !dialog.contains(document.activeElement) || document.activeElement === dialog) {
      const first = dialog.querySelector<HTMLElement>("[autofocus], [data-autofocus]");
      if (first) first.focus({ preventScroll: true });
      else {
        dialog.tabIndex = -1;
        dialog.focus({ preventScroll: true });
      }
    }
  }, [content]);

  const onBackdrop = (e: React.MouseEvent<HTMLDialogElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return (
      e.target === e.currentTarget &&
      (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    );
  };

  return (
    <DialogContext.Provider value={{ open, close, isOpen: Boolean(content) }}>
      {children}
      {createPortal(
        <dialog
          id="dialog"
          ref={ref}
          aria-labelledby="dialog-title"
          className={content?.className}
          onCancel={(event) => {
            if (!content?.onDismiss) return;
            event.preventDefault();
            content.onDismiss();
          }}
          onClose={() => {
            /* The close event arrives after close(); if new content opened meanwhile, keep it. */
            if (ref.current?.open) return;
            content?.onClose?.();
            setContent(null);
            if (trigger.current instanceof HTMLElement && trigger.current.isConnected) trigger.current.focus();
          }}
          onPointerDown={(e) => (pressOnBackdrop.current = onBackdrop(e))}
          onClick={(e) => {
            if (pressOnBackdrop.current && onBackdrop(e) && Date.now() - openedAt.current > 300)
              (content?.onDismiss ?? close)();
            pressOnBackdrop.current = false;
          }}
        >
          {content && (
            <>
              <div className="dialog-head">
                {content.back && <div className="dialog-back">{content.back}</div>}
                <h2 id="dialog-title">{content.title}</h2>
                <button className="icon-button" onClick={content.onDismiss ?? close} aria-label="Close dialog">
                  <Icon name="close" size={16} />
                </button>
              </div>
              <div className="dialog-body">{content.body}</div>
              {content.footer && <div className="dialog-foot">{content.footer}</div>}
            </>
          )}
        </dialog>,
        document.body,
      )}
    </DialogContext.Provider>
  );
}
