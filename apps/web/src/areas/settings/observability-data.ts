import { useIsMutating, useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";

const mutationKey = ["observability"];
const refresh = () => queryClient.invalidateQueries({ queryKey: trpc.observability.pathKey() });

export const useObservability = (enabled = true) => useQuery({ ...trpc.observability.get.queryOptions({}), enabled });

export const useObservabilityUpdate = () =>
  useMutation({
    mutationKey,
    gcTime: 0,
    mutationFn: (input: Parameters<typeof trpcClient.observability.update.mutate>[0]) =>
      trpcClient.observability.update.mutate(input),
    onSuccess: refresh,
  });

export const useObservabilityDisable = () =>
  useMutation({
    mutationKey,
    mutationFn: (input: Parameters<typeof trpcClient.observability.disable.mutate>[0]) =>
      trpcClient.observability.disable.mutate(input),
    onSuccess: refresh,
  });

export const useObservabilityTest = () =>
  useMutation({
    mutationKey,
    mutationFn: (input: Parameters<typeof trpcClient.observability.test.mutate>[0]) =>
      trpcClient.observability.test.mutate(input),
    onSuccess: refresh,
  });

export const useObservabilityBusy = () => useIsMutating({ mutationKey }) > 0;
