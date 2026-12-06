import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { openSettingsAt, rememberDialog } from "../settings/nav.ts";
import { routeContext } from "../settings/routing.ts";
import { settingsStore } from "../settings/store.ts";
import type { DialogApiLike } from "../settings/signal.ts";
import { DeskTemplates } from "./templates.tsx";
import { findVisibleDesk } from "./visible.ts";
import { openDeskDialog, type DeskView } from "./dialog.tsx";
import "./styles.css";

export interface OpenDeskOptions {
  deskId: string;
  runId?: string | undefined;
  itemId?: string | undefined;
  view?: DeskView | undefined;
}
function restoreDeskFocus(deskId: string) {
  const focus = () => {
    const list = document.querySelector(".desks-settings");
    if (!list) return false;
    const row =
      list.querySelector<HTMLElement>(`[data-desk-id="${deskId}"]`) ??
      list.querySelector<HTMLElement>("[data-add-desk]");
    if (!row) return false;
    row.focus({ preventScroll: true });
    return true;
  };
  // Restore the row after settings has focused its section heading.
  const restore = () =>
    requestAnimationFrame(() => {
      if (focus()) observer.disconnect();
    });
  const observer = new MutationObserver(restore);
  observer.observe(document.body, { childList: true, subtree: true });
  requestAnimationFrame(restore);
  setTimeout(() => observer.disconnect(), 2000);
}
export async function openDeskById(dialog: DialogApiLike, options: OpenDeskOptions) {
  const origin = document.getElementById("dialog")?.classList.contains("st-dialog")
    ? { ...settingsStore.get().place }
    : null;
  await import("../settings/dialog.tsx");
  rememberDialog(dialog);
  const desk = await findVisibleDesk(options.deskId);
  if (!desk) {
    dialog.open({
      title: "Desk",
      body: <p>This desk is no longer available.</p>,
      footer: (
        <button className="button" onClick={dialog.close}>
          Done
        </button>
      ),
    });
    return;
  }
  openDeskDialog(dialog, {
    desk,
    view: options.view,
    runId: options.runId,
    itemId: options.itemId,
    onBack: () => {
      openSettingsAt(
        origin ?? { scope: desk.scope, ...(desk.projectId ? { id: desk.projectId } : {}), section: "desks" },
      );
      restoreDeskFocus(desk.id);
    },
  });
}
export function useOpenDesk() {
  const dialog = useDialog();
  const notify = useNotify();
  return (options: OpenDeskOptions) =>
    openDeskById(dialog, options).catch(() => notify("This desk is no longer available."));
}
export function useAddDesk() {
  const dialog = useDialog();
  const me = useMe().data;
  const projects = useProjects().data ?? [];
  return () => {
    const current = projects.find((p) => p.id === routeContext().projectId);
    const scope = ["owner", "admin"].includes(me?.role ?? "")
      ? "organization"
      : current?.currentRole === "admin"
        ? "project"
        : "personal";
    const back = () => openSettingsAt({ scope: "personal", section: "desks" });
    void import("../settings/dialog.tsx").then(() => {
      rememberDialog(dialog);
      dialog.open({
        title: "Add a desk",
        className: "desk-add-dialog",
        body: <DeskTemplates scope={scope} projectId={current?.id} outside onBack={back} />,
      });
    });
  };
}
