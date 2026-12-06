import { useRouter } from "@tanstack/react-router";
import { useIsMutating } from "@tanstack/react-query";
import { Suspense, lazy, useRef } from "react";
import { useDialog } from "../../lib/dialog.tsx";
import { trpc } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import type { StartOptions } from "./start/start-agent.tsx";

/* cleanup area: the start form loads when the dialog first opens. */
const StartAgentForm = lazy(() =>
  import("./start/start-agent.tsx").then((m) => ({ default: m.StartAgentForm })),
);

function StartButton() {
  const pending = useIsMutating({ mutationKey: trpc.product.prototype.mutationKey() }) > 0;
  return <button className="button primary" type="submit" form="new-agent-form" disabled={pending}>{pending ? "Starting…" : "Start agent"}</button>;
}

/* Start an agent, optionally on a task or from a repository: the mockups' Start an agent
   dialog with role, model, repositories, where it runs and its limit. Without a project it
   asks for one. Other areas call this; it works from inside other dialogs too. */
export function useStartAgent() {
  const dialog = useDialog();
  const router = useRouter({ warn: false });
  const openSettings = useOpenSettings();
  const opened = useRef(0);
  return (options: StartOptions = {}) => {
    opened.current++;
    dialog.open({
      title: "Start an agent",
      className: "na-dialog",
      body: (
        <Suspense fallback={null}>
          <StartAgentForm
          key={opened.current}
          {...options}
          onStarted={(agentId) => {
            dialog.close();
            if (router) void router.navigate({ to: "/agents/$agentId", params: { agentId } });
            else location.assign(`/agents/${agentId}`);
          }}
          openSettings={(section) =>
            openSettings(
              section === "roles"
                ? { scope: "personal", section: "roles" }
                : { scope: "organization", section: "compute" },
            )
          }
          />
        </Suspense>
      ),
      footer: (
        <>
          <span className="na-foot-note">
            <Icon name="lock" size={12} />
            Only you can see this agent and its workspace
          </span>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          <StartButton />
        </>
      ),
    });
  };
}
