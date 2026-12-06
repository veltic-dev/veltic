import type { DialogApiLike } from "./signal.ts";
import type { RouteContext, SettingsScope } from "./store.ts";

/* Returning to the settings dialog from a dialog it opened (the role editor, a connect flow,
   effective instructions), at the same scope and section with drafts intact. dialog.tsx
   registers the implementation, so section modules can call it without importing it. */
export interface SettingsTarget {
  scope: SettingsScope;
  id?: string | undefined;
  section?: string | undefined;
  detail?: boolean | undefined;
}
type Opener = (dialog: DialogApiLike, target: SettingsTarget, context?: RouteContext) => void;
let opener: Opener | null = null;
let lastDialog: DialogApiLike | null = null;
export const registerOpener = (fn: Opener) => {
  opener = fn;
};
export const rememberDialog = (dialog: DialogApiLike) => {
  lastDialog = dialog;
};
export function openSettingsAt(target: SettingsTarget, context?: RouteContext) {
  if (opener && lastDialog) opener(lastDialog, { ...target, detail: true }, context);
}
export const dialogApi = () => lastDialog;
