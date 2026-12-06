import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";

export const useGitHubApp = () => useQuery({ ...trpc.githubApp.get.queryOptions({}), refetchInterval: false });
export const useGitHubRepositories = (enabled = true) =>
  useQuery({ ...trpc.githubApp.repositories.queryOptions({}), enabled, refetchInterval: false });

export function useDisconnectGitHub() {
  return useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.githubApp.disconnect.mutate>[0]) =>
      trpcClient.githubApp.disconnect.mutate(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.githubApp.pathKey() }),
  });
}
