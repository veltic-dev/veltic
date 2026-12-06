import { useQuery } from "@tanstack/react-query";
import type { Prefs } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { call } from "./data.ts";
import { openSettingsAt } from "./nav.ts";
import type { SettingsScope } from "./store.ts";

/* Entry points other areas call; the settings area owns the implementations.
   cleanup area: implementations load on demand, so opening a dialog is what pulls its
   module in, not rendering a screen that merely links to settings. */
export type { SettingsScope };
export interface SettingsTarget {
  scope: SettingsScope;
  id?: string;
  section?: string;
}
/* Opens settings at a scope and section, like the mockups' stOpen(scope, id, section). Project,
   repository and agent scopes default to the current route's. */
export function useOpenSettings() {
  const dialog = useDialog();
  const notify = useNotify();
  return (target: SettingsTarget = { scope: "organization" }) => {
    void import("./dialog.tsx").then((m) => m.openSettings(dialog, notify, target));
  };
}

/* "Instructions for {agent}": everything one of your agents receives, layer by layer. */
export function useAgentInstructions() {
  const dialog = useDialog();
  return (workspaceId: string, name: string) => {
    void import("./memory.tsx").then((m) =>
      m.openEffective(dialog, workspaceId, name, (scope, id, section) => openSettingsAt({ scope, id, section })),
    );
  };
}
/* Schedule and triggers for one of your agents (automations.js auOpen). */
export function useAutomation() {
  const dialog = useDialog();
  return (workspaceId: string) => {
    void import("./automations.tsx").then((m) => m.openAutomation(dialog, workspaceId));
  };
}
/* Connect compute, from Start agent's "Where should this run?" or elsewhere. */
export function useConnectCompute() {
  const dialog = useDialog();
  return () => {
    void import("./compute.tsx").then((m) => m.openChooser(dialog));
  };
}
/* The Infrastructure dialog for a project or one of your agents. */
export function useInfrastructure() {
  const dialog = useDialog();
  return (context: { projectId?: string; agentId?: string } = {}) => {
    void import("./infrastructure.tsx").then((m) => m.openInfrastructure(dialog, context));
  };
}
/* Manage or connect a subscription or API key (providers.js prConnect). */
export function useConnectAi() {
  const dialog = useDialog();
  return (source: string, stage: "manage" | "authorize" = "manage") => {
    void import("./providers.tsx").then((m) => m.openConnect(dialog, source, stage));
  };
}
/* The role editor, import and export (roles.js), returning to personal roles. */
export function useRoleEditor() {
  const dialog = useDialog();
  return {
    newRole: (projectId?: string) => {
      void import("./roles.tsx").then((m) => m.openNewRole(dialog, projectId));
    },
    importRole: () => {
      void import("./roles.tsx").then((m) => m.openImportRole(dialog));
    },
  };
}
/* The keyboard shortcuts dialog (apShortcuts); ? opens it when G-key navigation is on. */
export function useKeyboardShortcuts() {
  const dialog = useDialog();
  const me = useQuery(trpc.account.me.queryOptions({}));
  return () => {
    void import("./yours.tsx").then((m) =>
      m.openShortcuts(dialog, (me.data?.prefs as Prefs | undefined)?.layout?.keys ?? "standard"),
    );
  };
}
/* After you send a message to one of your agents: if it reads like a standing preference,
   the server records a suggestion and a "Veltic noticed a preference" entry (kind "memory",
   data.suggestion) in the conversation. Nothing changes until you accept it. */
export function useNoticePreference() {
  return (workspaceId: string, text: string) => call("noticePreference", { workspaceId, text }).catch(() => null);
}
/* Open suggestions, for the account menu's Your instructions badge. */
export function useInstructionSuggestionCount() {
  return useQuery(trpc.settings.instructionLayers.queryOptions({})).data?.suggestions.length ?? 0;
}

/* cleanup area: the component re-exports that used to live here (ThemeMenuSwitch,
   ModelField, AutomationFields, RoleGlyph and friends) had no consumers outside this
   area and pulled the heaviest settings modules into every screen that links to
   settings. They remain exported from their own modules for settings-internal use. */
export { SettingsEffects } from "./effects.tsx";
