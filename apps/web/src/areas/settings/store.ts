import { useSyncExternalStore } from "react";

/* Session state for the settings dialog (mockups-mvp/settings.js ui.stSettings, ui.stDrafts):
   where it is, its status line, and unsaved drafts that survive switching sections or opening
   related dialogs during this page session. */
export type SettingsScope = "organization" | "project" | "repository" | "agent" | "personal";
export interface SettingsPlace {
  scope: SettingsScope;
  id: string;
  section: string;
}
/* The route's context when settings opened: the scope rail offers these. */
export interface RouteContext {
  projectId?: string | undefined;
  repoId?: string | undefined;
  agentId?: string | undefined;
}
interface State {
  place: SettingsPlace;
  context: RouteContext;
  status: string;
  mobileDetail: boolean;
  /* The section's own footer actions replace Save changes when set (mockup stCanSave). */
  version: number;
}
let state: State = {
  place: { scope: "organization", id: "", section: "general" },
  context: {},
  status: "",
  mobileDetail: false,
  version: 0,
};
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export const settingsStore = {
  get: () => state,
  set(patch: Partial<State>) {
    state = { ...state, ...patch, version: state.version + 1 };
    emit();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
export function useSettingsState() {
  return useSyncExternalStore(settingsStore.subscribe, settingsStore.get);
}
export const setStatus = (status: string) => state.status !== status && settingsStore.set({ status });

/* Drafts by `${user}:${scope}:${id}:${section}`, compared with the values the form loaded. */
const drafts = new Map<string, unknown>();
export const draftStore = {
  get: <T>(key: string) => drafts.get(key) as T | undefined,
  set: (key: string, value: unknown) => drafts.set(key, value),
  clear: (key: string) => drafts.delete(key),
};
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
