import { useMutation } from "@tanstack/react-query";
import type { Prefs } from "@veltic/shared";
import { idempotencyKey, queryClient, trpc, trpcClient } from "./api.ts";
import { useMe } from "./session.ts";

/* Your personal preferences (see Prefs in @veltic/shared). Updates replace whole top-level
   keys, apply optimistically, roll back if the server refuses, and run one at a time so each
   sends the revision the previous one returned. */
export function usePrefs(): Prefs {
  return useMe().data?.prefs ?? {};
}
export function useUpdatePrefs() {
  const meKey = trpc.account.me.queryKey({});
  return useMutation({
    scope: { id: "prefs" },
    mutationFn: (patch: Prefs) =>
      trpcClient.account.updatePrefs.mutate({
        patch,
        expectedRevision: queryClient.getQueryData(meKey)?.prefsRevision ?? 0,
        idempotencyKey: idempotencyKey(),
      }),
    onMutate: async (patch) => {
      await queryClient.cancelQueries({ queryKey: meKey });
      const before = queryClient.getQueryData(meKey);
      if (before) queryClient.setQueryData(meKey, { ...before, prefs: { ...before.prefs, ...patch } });
      return { before };
    },
    onError: (_error, _patch, context) => context?.before && queryClient.setQueryData(meKey, context.before),
    onSuccess: (result) => {
      const me = queryClient.getQueryData(meKey);
      if (me) queryClient.setQueryData(meKey, { ...me, prefs: result.prefs, prefsRevision: result.revision });
    },
  });
}
