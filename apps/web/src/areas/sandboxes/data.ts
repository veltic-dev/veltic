import { useMutation, useQuery } from "@tanstack/react-query";
import { idempotencyKey, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { refreshWorkspace } from "../agents/hooks.ts";

export const useSandboxSettings = (workspaceId: string) =>
  useQuery({ ...trpc.sandboxes.settings.queryOptions({ workspaceId }), refetchInterval: false });
export const useSandboxBackups = (workspaceId: string) =>
  useQuery({ ...trpc.sandboxes.backups.queryOptions({ workspaceId }), refetchInterval: false });
export const useSandboxRestores = (workspaceId: string) =>
  useQuery({ ...trpc.sandboxes.restores.queryOptions({ workspaceId }), refetchInterval: false });
export const useNetworkEvents = (workspaceId: string) =>
  useQuery({ ...trpc.agents.events.queryOptions({ workspaceId, after: 0 }), refetchInterval: false });

type Client = typeof trpcClient.sandboxes;
type Name = "allow" | "declareData" | "backup" | "restore";
export function useSandboxMutation<K extends Name>(name: K, workspaceId: string) {
  type Input = Omit<Parameters<Client[K]["mutate"]>[0], "idempotencyKey">;
  type Output = Awaited<ReturnType<Client[K]["mutate"]>>;
  return useMutation({
    mutationFn: async (input: Input) => {
      const current = name === "allow" ? await trpcClient.sandboxes.settings.query({ workspaceId }) : null;
      return (
        trpcClient.sandboxes[name] as unknown as {
          mutate: (input: Input & { idempotencyKey: string }) => Promise<Output>;
        }
      ).mutate({
        ...input,
        ...(current ? { expectedRevision: current.revision } : {}),
        idempotencyKey: idempotencyKey(),
      });
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: trpc.sandboxes.pathKey() });
      void queryClient.invalidateQueries({ queryKey: trpc.settings.agentSettings.queryKey({ workspaceId }) });
      refreshWorkspace(workspaceId);
    },
  });
}
