import { useSyncExternalStore, type ReactNode } from "react";

/* A tiny shared value for a dialog's body and footer, which render as separate trees. */
export function signal<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    use(): T {
      return useSyncExternalStore(
        (l) => (listeners.add(l), () => listeners.delete(l)),
        () => value,
      );
    },
  };
}
export interface DialogApiLike {
  open: (content: {
    title: ReactNode;
    back?: ReactNode;
    body: ReactNode;
    footer?: ReactNode;
    className?: string;
    onDismiss?: () => void;
  }) => void;
  close: () => void;
  isOpen: boolean;
}
