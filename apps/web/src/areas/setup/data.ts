import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { setupPublicContracts } from "@veltic/shared";

function validate<T>(
  schema: {
    safeParse: (
      value: unknown,
    ) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } };
  },
  input: unknown,
) {
  const result = schema.safeParse(input);
  if (!result.success) throw new Error(result.error.issues[0]?.message ?? "Check the form and try again.");
  return result.data;
}

export const useSetupStatus = () =>
  useQuery({ ...trpc.setup.status.queryOptions({}), retry: false, refetchInterval: false });
export const useVerifySetupCode = () =>
  useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.setup.verifyCode.mutate>[0]) =>
      trpcClient.setup.verifyCode.mutate(validate(setupPublicContracts.verifyCode.input, input)),
  });
export const useClaimSetup = () =>
  useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.setup.claim.mutate>[0]) =>
      trpcClient.setup.claim.mutate(validate(setupPublicContracts.claim.input, input)),
  });
export const useCompleteSetup = () =>
  useMutation({
    mutationFn: (input: Parameters<typeof trpcClient.setup.complete.mutate>[0]) =>
      trpcClient.setup.complete.mutate(input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: trpc.setup.pathKey() }),
  });
