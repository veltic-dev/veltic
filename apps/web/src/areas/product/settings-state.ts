import { useSyncExternalStore } from "react";

type Selection = { key: string; agentId?: string; kind?: "walkthrough" | "competitors" | "market"; deleting?: boolean };
let selection: Selection = { key: "" };
const listeners = new Set<() => void>();
export function selectProjectAgent(next: Selection) {
  selection = next;
  listeners.forEach((fn) => fn());
}
export function useProjectAgentSelection(key: string) {
  const value = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => selection,
  );
  return value.key === key ? value : { key };
}
