import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AgentEvent, Workspace, WorkspaceBody } from "@veltic/shared";
import { useCallback, useEffect, useRef } from "react";
import { idempotencyKey, isCode, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { eventCanChange, eventUpdates, refreshEvents } from "./event-updates.ts";

/* Data for private workspaces. The server owns every state change; subscriptions refresh the
   workspace and append new events by cursor, and every action sends an idempotency key and,
   where state is versioned, the revision the screen last saw. */
/* A workspace's body with the fields every screen reads, tolerant of bodies other areas
   created (the board's reconcile and prepare-author workspaces). */
export const body = (w: Workspace | undefined): WorkspaceBody => {
  const b = (w?.body ?? {}) as Partial<WorkspaceBody>;
  return {
    ...b,
    repos: b.repos ?? [],
    branch: b.branch ?? "",
    collaborators: b.collaborators ?? [],
    progress: b.progress ?? "",
    usage: b.usage ?? { model: 0, compute: 0, limit: 10 },
    files: b.files ?? {},
    terminals: b.terminals ?? [],
  };
};
const LIVE_MS = 60_000;
/* Workspaces whose view simulates a lost connection: they stop following the server. */
const offline = new Set<string>();
export function setOffline(workspaceId: string, value: boolean) {
  if (value) offline.add(workspaceId);
  else {
    offline.delete(workspaceId);
    markWorkspaceEventUpdates(workspaceId);
    refreshWorkspace(workspaceId);
  }
}
export const isWorkspaceOffline = (workspaceId: string) => offline.has(workspaceId);
const live = (workspaceId: string) => () => (offline.has(workspaceId) ? false : LIVE_MS);

export function useWorkspace(workspaceId: string) {
  return useQuery({ ...trpc.agents.get.queryOptions({ workspaceId }), refetchInterval: live(workspaceId) });
}

/* The conversation so far, extended with new events by sequence number. */
const eventsKey = (workspaceId: string) => ["agents", "events-log", workspaceId] as const;
export function markWorkspaceEventUpdates(workspaceId: string, sourceSeq?: string | null) {
  if (sourceSeq) eventUpdates.mark(workspaceId, sourceSeq);
  else {
    const cached = queryClient.getQueryData<AgentEvent[]>(eventsKey(workspaceId)) ?? [];
    for (const event of cached) if (eventCanChange(event)) eventUpdates.mark(workspaceId, event.seq);
  }
}
export function useEvents(workspaceId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: eventsKey(workspaceId),
    queryFn: async ({ signal }) => {
      const before = client.getQueryData<AgentEvent[]>(eventsKey(workspaceId)) ?? [];
      return refreshEvents(
        workspaceId,
        before,
        (after) => trpcClient.agents.events.query({ workspaceId, after }, { signal }),
        eventUpdates,
        signal,
      );
    },
    refetchInterval: live(workspaceId),
    staleTime: 0,
  });
}

/* Working changes, refetched whenever the workspace is written (updatedAt), including by the
   agent's own progress, which doesn't move the revision. */
export function useChanges(workspaceId: string, version: string | undefined) {
  return useQuery({
    queryKey: [...trpc.agents.changes.pathKey(), workspaceId, version ?? ""],
    queryFn: () => trpcClient.agents.changes.query({ workspaceId }),
    placeholderData: (previous) => previous,
  });
}

export function useHandoffs(workspaceId: string) {
  return useQuery({ ...trpc.agents.handoffs.queryOptions({ workspaceId }), refetchInterval: 60_000 });
}

/* Refresh everything a workspace action may have changed. */
export function refreshWorkspace(workspaceId?: string) {
  void queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() });
  if (workspaceId) void queryClient.invalidateQueries({ queryKey: eventsKey(workspaceId) });
  void queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() });
}

type Agents = typeof trpcClient.agents;
type MutationKey = {
  [K in keyof Agents]: Agents[K] extends { mutate: (...args: never[]) => unknown } ? K : never;
}[keyof Agents];
type InputOf<K extends MutationKey> = Omit<Parameters<Agents[K]["mutate"]>[0], "idempotencyKey">;
type OutputOf<K extends MutationKey> = Awaited<ReturnType<Agents[K]["mutate"]>>;

export const STALE_MESSAGE = "This agent changed since you opened it. It now shows the latest.";

/* Calls an agents operation with a fresh idempotency key, then refreshes the workspace.
   A stale revision or refused action is explained in a toast; nothing pretends to succeed. */
export function useAgentMutation<K extends MutationKey>(
  key: K,
  options: {
    done?: string | ((result: OutputOf<K>) => string | undefined);
    onDone?: (result: OutputOf<K>) => void;
  } = {},
) {
  const notify = useNotify();
  return useMutation({
    mutationFn: (input: InputOf<K>) =>
      (trpcClient.agents as unknown as Record<string, { mutate: (input: unknown) => Promise<OutputOf<K>> }>)[
        key
      ]!.mutate({
        ...input,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (result, input) => {
      const workspaceId = (input as { workspaceId?: string }).workspaceId;
      if (result && typeof result === "object" && "revision" in result && "body" in result && workspaceId)
        queryClient.setQueryData(trpc.agents.get.queryKey({ workspaceId }), result as unknown as Workspace);
      const message = typeof options.done === "function" ? options.done(result) : options.done;
      if (message) notify(message);
      options.onDone?.(result);
      refreshWorkspace(workspaceId);
    },
    onError: (error, input) => {
      refreshWorkspace((input as { workspaceId?: string }).workspaceId);
      notify(isCode(error, "PRECONDITION_FAILED") ? STALE_MESSAGE : error.message, { tone: "warn" });
    },
  });
}

/* The revision this screen last saw for a workspace, for versioned actions. */
export function revisionOf(workspaceId: string) {
  return queryClient.getQueryData(trpc.agents.get.queryKey({ workspaceId }))?.revision ?? 0;
}

/* Records how far you've read, so a later visit marks what's new. */
export function useMarkSeen(workspaceId: string, lastSeq: number | undefined, seen: number) {
  const sent = useRef(seen);
  const mark = useCallback(
    (seq: number) => trpcClient.agents.markSeen.mutate({ workspaceId, seq, idempotencyKey: idempotencyKey() }),
    [workspaceId],
  );
  useEffect(() => {
    if (!lastSeq || lastSeq <= sent.current) return;
    const timer = setTimeout(() => {
      sent.current = lastSeq;
      void mark(lastSeq).catch(() => undefined);
    }, 600);
    return () => clearTimeout(timer);
  }, [lastSeq, mark]);
}

export const isFrontend = (t: { service?: string; port?: number }) => t.service === "web" || t.port === 3000;
