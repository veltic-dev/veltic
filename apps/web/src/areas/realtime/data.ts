import { useNavigate } from "@tanstack/react-router";
import { useDialog } from "../../lib/dialog.tsx";
import type { Query } from "@tanstack/react-query";
import type { EventInput, ScopeEvent } from "@veltic/shared";
import { useEffect, useSyncExternalStore } from "react";
import { isCode, queryClient, trpcClient, watchConnection, connectionState } from "../../lib/api.ts";
import { useMe } from "../../lib/session.ts";
import { isWorkspaceOffline, markWorkspaceEventUpdates } from "../agents/hooks.ts";

export const useRealtimeConnection = () => useSyncExternalStore(watchConnection, connectionState);
const path = (query: Query) => (Array.isArray(query.queryKey[0]) ? (query.queryKey[0] as string[]) : []);
const matches = (query: Query, roots: string[]) => roots.some((root) => path(query).join(".").startsWith(root));

/* A single flush per burst keeps repeated agent writes from issuing repeated HTTP batches. */
export function useRealtimeScopes(projectId?: string, workspaceId?: string) {
  const me = useMe().data;
  const { close: closeDialog } = useDialog();
  const navigate = useNavigate();
  const accountId = me?.accountId;
  const userId = me?.userId;
  useEffect(() => {
    if (!accountId || !userId) return;
    const sessionEnded = () => {
      closeDialog();
      void queryClient.cancelQueries();
      queryClient.clear();
      void navigate({ to: "/sign-in" });
    };
    window.addEventListener("veltic:session-ended", sessionEnded);
    const pending = new Map<string, { input: EventInput; event: ScopeEvent }>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const work = [...pending.values()];
      pending.clear();
      void queryClient.invalidateQueries({
        predicate: (query) =>
          work.some(({ input, event }) => {
            if (matches(query, ["companion."])) return true;
            if (event.topic === "resync") return true;
            // Secrets never carry values in events; invalidate metadata after authorized wakeups.
            if (event.topic === "secrets") return matches(query, ["secrets."]);
            if (input.scope === "workspace") {
              if (isWorkspaceOffline(input.workspaceId!)) return false;
              return (
                (matches(query, [
                  "agents.",
                  "sandboxes.",
                  "integrations.mcpServers",
                  "settings.getAutomation",
                  "settings.listAutomations",
                ]) &&
                  JSON.stringify(query.queryKey).includes(input.workspaceId!)) ||
                (query.queryKey[0] === "agents" &&
                  query.queryKey[1] === "events-log" &&
                  query.queryKey[2] === input.workspaceId)
              );
            }
            if (input.scope === "project")
              return matches(query, [
                "board.",
                "product.",
                "desks.",
                "deskDelivery.",
                "repos.",
                "projects.",
                "integrations.",
                "teams.",
                "collaboration.",
                "secrets.",
              ]);
            if (event.topic === "ready")
              return matches(query, [
                "projects.",
                "agents.listMine",
                "agents.events",
                "board.myTaskAgents",
                "board.reviewsWaiting",
                "account.",
                "settings.",
                "integrations.",
                "sandboxes.",
                "collaboration.",
                "teams.",
                "signin.",
                "invitations.",
                "secrets.",
                "desks.",
                "deskDelivery.",
              ]);
            if (event.topic === "desks") return matches(query, ["desks.", "deskDelivery.", "product.", "board."]);
            if (event.topic === "deskDelivery") return matches(query, ["deskDelivery."]);
            if (["teammate_handoffs", "run_summaries"].includes(event.topic))
              return matches(query, ["collaboration.", "board."]);
            if (event.topic === "integration_account_links")
              return matches(query, ["integrations.myLinks", "integrations.mcpServers"]);
            if (["app_setups", "integration_connections"].includes(event.topic)) return matches(query, ["repos."]);
            if (["user_prefs", "targets", "hosts"].includes(event.topic))
              return matches(query, ["account.", "settings."]);
            if (event.topic === "access")
              return matches(query, [
                "projects.",
                "account.",
                "settings.",
                "teams.",
                "signin.",
                "invitations.",
                "agents.listMine",
                "board.reviewsWaiting",
                "collaboration.",
                "secrets.",
                "desks.",
                "deskDelivery.",
              ]);
            if (event.topic === "member_spend") return matches(query, ["teams.spend"]);
            if (event.topic === "audit") return matches(query, ["teams.audit"]);
            if (
              [
                "teams",
                "team_members",
                "team_projects",
                "account_members",
                "org_invitations",
                "accounts",
                "sandbox_policies",
                "operations",
                "member_spend",
                "invitation",
                "audit",
              ].includes(event.topic)
            )
              return matches(query, [
                "teams.",
                "signin.",
                "invitations.",
                "settings.",
                "sandboxes.",
                "projects.",
                "account.",
              ]);
            return matches(query, [
              "teams.",
              "signin.",
              "invitations.",
              "projects.",
              "agents.listMine",
              "agents.events",
              "board.myTaskAgents",
              "board.reviewsWaiting",
              "settings.listAutomations",
              "settings.getAutomation",
            ]);
          }),
      });
    };
    const subscribe = (input: EventInput) =>
      trpcClient.realtime.events.subscribe(input, {
        onStarted() {
          if (input.scope === "workspace" && !isWorkspaceOffline(input.workspaceId!))
            markWorkspaceEventUpdates(input.workspaceId!);
          pending.set(`${input.scope}:ready`, { input, event: { cursor: "0", topic: "ready", sourceSeq: null } });
          timer ??= setTimeout(flush, 40);
        },
        onData(result) {
          if (input.scope === "workspace" && !isWorkspaceOffline(input.workspaceId!)) {
            if (result.data.topic === "agent_events")
              markWorkspaceEventUpdates(input.workspaceId!, result.data.sourceSeq);
            else if (["ready", "resync"].includes(result.data.topic)) markWorkspaceEventUpdates(input.workspaceId!);
          }
          if (input.scope === "account" && result.data.topic === "access") {
            const affected = (query: Query) => matches(query, ["desks.", "deskDelivery."]);
            void queryClient
              .cancelQueries({ predicate: affected })
              .then(() => queryClient.resetQueries({ predicate: affected }));
          }
          pending.set(`${input.scope}:${result.data.topic}`, { input, event: result.data });
          timer ??= setTimeout(flush, 40);
        },
        onError(error) {
          if (!isCode(error, "NOT_FOUND", "UNAUTHORIZED", "FORBIDDEN")) return;
          // Discard cached content before the existing unavailable state renders.
          closeDialog();
          for (const [key, item] of pending) if (item.input.scope === input.scope) pending.delete(key);
          if (input.scope === "account") sessionEnded();
          else {
            const affected = (query: Query) =>
              matches(
                query,
                input.scope === "project"
                  ? [
                      "board.",
                      "product.",
                      "desks.",
                      "deskDelivery.",
                      "repos.",
                      "integrations.",
                      "teams.",
                      "collaboration.",
                    ]
                  : ["agents.", "sandboxes.", "integrations.mcpServers"],
              ) ||
              (input.scope === "workspace" &&
                query.queryKey[0] === "agents" &&
                query.queryKey[2] === input.workspaceId);
            void queryClient
              .cancelQueries({ predicate: affected })
              .then(() => queryClient.resetQueries({ predicate: affected }));
            void queryClient.invalidateQueries({
              predicate: (query) => matches(query, ["projects.", "agents.listMine"]),
            });
          }
        },
      });
    const subscriptions = [subscribe({ scope: "account" })];
    if (projectId) subscriptions.push(subscribe({ scope: "project", projectId }));
    if (workspaceId) subscriptions.push(subscribe({ scope: "workspace", workspaceId }));
    return () => {
      subscriptions.forEach((subscription) => subscription.unsubscribe());
      clearTimeout(timer);
      window.removeEventListener("veltic:session-ended", sessionEnded);
    };
  }, [accountId, userId, projectId, workspaceId, closeDialog, navigate]);
}
