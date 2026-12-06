import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";

export const useInstanceAccess = () =>
  useQuery({ ...trpc.instance.access.queryOptions({}), retry: false, refetchInterval: false });
export const useInstance = () =>
  useQuery({ ...trpc.instance.get.queryOptions({}), retry: false, refetchInterval: false });
/* Read separately so the rest of the page never waits for the runner's memory sample. */
export const useInstanceMemory = () =>
  useQuery({ ...trpc.instance.memory.queryOptions({}), retry: false, refetchInterval: false });
export const useUpdateInstance = () =>
  useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.instance.update.mutate>[0]) =>
      trpcClient.instance.update.mutate(input),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: trpc.instance.pathKey() }),
        queryClient.invalidateQueries({ queryKey: trpc.setup.pathKey() }),
      ]),
  });
export const useRunnerAction = () =>
  useMutation({
    mutationFn: ({
      action,
      ...input
    }: Parameters<typeof trpcClient.instance.revokeRunner.mutate>[0] & {
      action: "revoke" | "rotate";
    }) =>
      action === "revoke"
        ? trpcClient.instance.revokeRunner.mutate(input)
        : trpcClient.instance.rotateEnrollment.mutate(input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: trpc.instance.pathKey() }),
  });
