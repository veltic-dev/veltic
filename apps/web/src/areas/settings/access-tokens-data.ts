import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ContractInput, contracts } from "@veltic/shared";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";

export const useAccessTokens = () => useQuery({ ...trpc.accessTokens.list.queryOptions({}), refetchInterval: false });
/* The one-time value goes straight to component state, outside query and mutation caches. */
export const createAccessToken = (input: ContractInput<typeof contracts.createAccessToken>) =>
  trpcClient.accessTokens.create.mutate(input);
export function useRevokeAccessToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { tokenId: string; expectedRevision: number; idempotencyKey: string }) =>
      trpcClient.accessTokens.revoke.mutate(input),
    onSuccess: () => client.invalidateQueries({ queryKey: trpc.accessTokens.pathKey() }),
  });
}
export { idempotencyKey };
