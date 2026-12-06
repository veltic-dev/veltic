import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "../../lib/api.ts";

export const useSessions = () => useQuery({ ...trpc.sessions.list.queryOptions({}), refetchInterval: false });
export function useRevokeSession() {
  return useMutation({
    ...trpc.sessions.revoke.mutationOptions(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.sessions.pathKey() }),
  });
}
export function useRevokeOtherSessions() {
  return useMutation({
    ...trpc.sessions.revokeOthers.mutationOptions(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.sessions.pathKey() }),
  });
}
