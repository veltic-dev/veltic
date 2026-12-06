import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { idempotencyKey, isCode, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { refreshWorkspace } from "../agents/hooks.ts";
import { readHidden, type HomeSection } from "./helpers.ts";

export const useHome = () => useQuery({ ...trpc.companion.home.queryOptions({}), refetchInterval: false });
export const refreshHome = () => queryClient.invalidateQueries({ queryKey: trpc.companion.home.pathKey() });
export const QUESTION_CHANGED = "This question changed. Check the new version.";
export const TASK_CHANGED = "Someone moved this task. Here's where it is now.";
export function useAnswer() {
  const notify = useNotify();
  return useMutation({
    mutationFn: (input: Omit<Parameters<typeof trpcClient.agents.answer.mutate>[0], "idempotencyKey">) =>
      trpcClient.agents.answer.mutate({ ...input, idempotencyKey: idempotencyKey() }),
    onSettled: (_data, _error, input) => {
      refreshWorkspace(input.workspaceId);
      void refreshHome();
    },
    onSuccess: () => notify("Answer sent."),
    onError: (error) => notify(decisionError(error, QUESTION_CHANGED), { tone: "warn" }),
  });
}
export const decisionError = (error: unknown, stale: string) =>
  isCode(error, "PRECONDITION_FAILED") ? stale : error instanceof Error ? error.message : "Could not save. Try again.";
export function useHomeLayout() {
  const user = useMe().data?.userId ?? "";
  const key = `veltic.companion.home.${user}`;
  const [saved, setSaved] = useState<{ key: string; hidden: HomeSection[] }>(() => {
    try {
      return { key, hidden: readHidden(localStorage.getItem(key)) };
    } catch {
      return { key, hidden: [] };
    }
  });
  const hidden = saved.key === key ? saved.hidden : [];
  return {
    hidden,
    toggle: (id: HomeSection) => {
      const next = hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id];
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* This view still works without storage. */
      }
      setSaved({ key, hidden: next });
    },
  };
}
