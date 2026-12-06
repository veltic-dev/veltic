import { useEffect, useSyncExternalStore } from "react";

export interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
let prompt: InstallPrompt | null = null;
let listening = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => prompt;
export function useInstallPrompt() {
  useEffect(() => {
    if (listening) return;
    listening = true;
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      prompt = event as InstallPrompt;
      emit();
    });
    window.addEventListener("appinstalled", () => {
      prompt = null;
      emit();
    });
  }, []);
  const available = useSyncExternalStore(subscribe, snapshot);
  return {
    install: available,
    clear: () => {
      prompt = null;
      emit();
    },
  };
}
