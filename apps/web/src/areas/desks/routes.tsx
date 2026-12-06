import { createRoute } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { appRoute } from "../../shell/routes.tsx";
import { useDialog } from "../../lib/dialog.tsx";
import { openDeskById } from "./open.tsx";

function BriefLink() {
  const { deskId, runId } = briefRoute.useParams();
  const dialog = useDialog();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void openDeskById(dialog, { deskId, runId }).catch(() => {
      dialog.open({
        title: "Desk",
        body: <p>This desk is no longer available.</p>,
        footer: (
          <button className="button" onClick={dialog.close}>
            Done
          </button>
        ),
      });
    });
  }, [deskId, runId, dialog]);
  return <div className="page" />;
}
const briefRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/desks/$deskId/briefs/$runId",
  component: BriefLink,
});
export const deskRoutes = [briefRoute];
