import type { SecretMetadata } from "@veltic/shared";
import { useDialog } from "../../lib/dialog.tsx";
import { openSettingsAt } from "../settings/nav.ts";
import { SecretEditor } from "./edit.tsx";
import { SecretImportDialog } from "./import.tsx";
import type { SecretTarget } from "./scopes.ts";

export type SecretOpenOptions = {
  target?: SecretTarget;
  projectId?: string;
  initialName?: string;
  initialValue?: string;
  secret?: SecretMetadata;
  extraHost?: string;
  onSaved?: () => void;
};
export function useAddSecret() {
  const dialog = useDialog();
  return (options: SecretOpenOptions = {}) => {
    const target =
      options.target ??
      (options.secret
        ? { scope: options.secret.scope, ...(options.secret.projectId ? { projectId: options.secret.projectId } : {}) }
        : { scope: "personal" as const, ...(options.projectId ? { projectId: options.projectId } : {}) });
    const close = () => {
      if (!options.target) return dialog.close();
      openSettingsAt({
        scope: target.scope,
        ...(target.projectId ? { id: target.projectId } : {}),
        section: "secrets",
      });
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const row =
            options.secret &&
            document.querySelector<HTMLElement>(`[data-secret-id="${CSS.escape(options.secret.id)}"]`);
          (row || document.querySelector<HTMLElement>(".secret-actions button"))?.focus();
        }),
      );
    };
    dialog.open({
      title: options.secret?.name ?? "Add a secret",
      className: "secret-dialog",
      body: (
        <SecretEditor
          {...options}
          target={target}
          fixedScope={Boolean(options.target || options.secret)}
          onClose={close}
        />
      ),
    });
  };
}

export function usePasteSecrets() {
  const dialog = useDialog();
  return (target: SecretTarget, projectId?: string) => {
    const close = () =>
      openSettingsAt({
        scope: target.scope,
        ...(target.projectId ? { id: target.projectId } : {}),
        section: "secrets",
      });
    dialog.open({
      title: "Paste a .env file",
      className: "secret-dialog secret-import-dialog",
      body: <SecretImportDialog target={target} projectId={projectId} onClose={close} />,
    });
  };
}
