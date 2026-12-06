import { createRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { appRoute } from "../../shell/routes.tsx";
import type { SettingsScope } from "./store.ts";
import { useAddSecret } from "../secrets/open.tsx";

/* Settings is a dialog (open.tsx). This route opens it directly at a scope and section, for
   links and browser tests: /settings/project/defaults?id=<projectId>. An agent's schedule and
   triggers open at /settings/agent/automation?id=<workspaceId>.
   cleanup area: the dialog modules load when this route first opens, not with the router. */
const SCOPES: SettingsScope[] = ["organization", "project", "repository", "agent", "personal"];
function SettingsRoute() {
  const { scope, section } = settingsRoute.useParams();
  const { id, desk, view, run, item, add, github } = settingsRoute.useSearch();
  const navigate = settingsRoute.useNavigate();
  const addSecret = useAddSecret();
  const dialog = useDialog();
  const notify = useNotify();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !SCOPES.includes(scope as SettingsScope)) return;
    opened.current = true;
    if (scope === "agent" && section === "automation" && id) {
      void import("./automations.tsx").then((m) => m.openAutomation(dialog, id));
      return;
    }
    void import("./dialog.tsx")
      .then(async (m) => {
        m.openSettings(dialog, notify, { scope: scope as SettingsScope, ...(id ? { id } : {}), section });
        if (github === "error")
          notify("GitHub couldn't complete the connection. Try again from GitHub settings.", { tone: "warn" });
        if (github === "setup") notify("GitHub App created. Connect GitHub to choose repositories.");
        if (github === "connected") notify("GitHub connected.");
        if (desk) {
          const desks = await import("../desks/open.tsx");
          await desks.openDeskById(dialog, {
            deskId: desk,
            view: view === "setup" || view === "history" ? view : "briefs",
            ...(run ? { runId: run } : {}),
            ...(item ? { itemId: item } : {}),
          });
        }
        if (add && section === "secrets" && ["personal", "project", "organization"].includes(scope)) {
          addSecret({
            target: {
              scope: scope as "personal" | "project" | "organization",
              ...(scope === "project" && id ? { projectId: id } : {}),
            },
            projectId: scope === "project" ? id : undefined,
            initialName: add,
          });
        }
        if (desk || view || run || item || add || github) void navigate({ search: id ? { id } : {}, replace: true });
      })
      .catch(() => notify("This desk is no longer available."));
  }, [dialog, notify, scope, section, id, desk, view, run, item, add, github, navigate, addSecret]);
  return <div className="page" />;
}
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings/$scope/$section",
  validateSearch: (
    search: Record<string, unknown>,
  ): { id?: string; desk?: string; view?: string; run?: string; item?: string; add?: string; github?: string } =>
    Object.fromEntries(
      ["id", "desk", "view", "run", "item", "add", "github"]
        .filter((key) => typeof search[key] === "string")
        .map((key) => [key, search[key]]),
    ),
  component: SettingsRoute,
});
export const settingsRoutes = [settingsRoute];
