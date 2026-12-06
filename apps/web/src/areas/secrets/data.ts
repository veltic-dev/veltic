import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { contracts, ContractInput } from "@veltic/shared";
import { useRef } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";

/* Secrets area: values only enter write operations; query caches contain metadata. */
type SetSecret = Omit<ContractInput<typeof contracts.setSecret>, "idempotencyKey">;
type ImportEnv = Omit<ContractInput<typeof contracts.importSecretEnv>, "idempotencyKey">;
type SetMany = Omit<ContractInput<typeof contracts.setManySecrets>, "idempotencyKey">;
type AnswerSecret = Omit<ContractInput<typeof contracts.answerSecret>, "idempotencyKey">;

function useSecretWrite<Input extends object, Output>(
  write: (input: Input, key: string) => Promise<Output>,
  settled?: (input: Input) => void,
) {
  const keys = useRef(new WeakMap<Input, string>());
  return useMutation({
    onMutate: (input: Input) => {
      keys.current.set(input, idempotencyKey());
    },
    mutationFn: (input: Input) => write(input, keys.current.get(input)!),
    onSettled: (_result, _error, input) => {
      keys.current.delete(input);
      settled?.(input);
    },
    gcTime: 0,
  });
}

export const useSecrets = (projectId?: string, workspaceId?: string) =>
  useQuery({
    ...trpc.secrets.list.queryOptions(workspaceId ? { workspaceId } : projectId ? { projectId } : {}),
    refetchInterval: false,
  });

export const useSecretUses = (id: string) =>
  useQuery({ ...trpc.secrets.uses.queryOptions({ id }), refetchInterval: false });

export const useSecretDeviceSummary = (projectId: string | undefined) =>
  useQuery({
    ...trpc.secrets.deviceSummary.queryOptions({ projectId: projectId ?? "" }),
    enabled: Boolean(projectId),
    refetchInterval: false,
  });

const useSecretInvalidation = () => {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: trpc.secrets.pathKey() });
  };
};

export const useSetSecret = () => {
  const invalidate = useSecretInvalidation();
  return useSecretWrite(
    (input: SetSecret, key) => trpcClient.secrets.set.mutate({ ...input, idempotencyKey: key }),
    invalidate,
  );
};

export const useDeleteSecret = () => {
  const invalidate = useSecretInvalidation();
  return useSecretWrite(
    (input: { id: string; expectedRevision: number }, key) =>
      trpcClient.secrets.delete.mutate({ ...input, idempotencyKey: key }),
    invalidate,
  );
};

export const useImportSecretEnv = () =>
  useSecretWrite((input: ImportEnv, key) => trpcClient.secrets.importEnv.mutate({ ...input, idempotencyKey: key }));

export const useSetManySecrets = () => {
  const invalidate = useSecretInvalidation();
  return useSecretWrite(
    (input: SetMany, key) => trpcClient.secrets.setMany.mutate({ ...input, idempotencyKey: key }),
    invalidate,
  );
};

const useQuestionInvalidation = () => {
  const client = useQueryClient();
  const invalidateSecrets = useSecretInvalidation();
  return (input: AnswerSecret) => {
    invalidateSecrets();
    void client.invalidateQueries({ queryKey: trpc.sandboxes.pathKey() });
    const workspaceId = input.questionId.split(":")[0]!;
    void client.invalidateQueries({ queryKey: trpc.agents.get.queryKey({ workspaceId }) });
    void client.invalidateQueries({ queryKey: trpc.agents.events.pathKey() });
    void client.invalidateQueries({ queryKey: trpc.agents.listMine.pathKey() });
  };
};

export const useConfirmSecretQuestion = () => {
  const invalidate = useQuestionInvalidation();
  return useSecretWrite(
    (input: AnswerSecret, key) => trpcClient.secrets.answer.mutate({ ...input, idempotencyKey: key }),
    invalidate,
  );
};

export const useAllowNetworkForOrganization = () => {
  const client = useQueryClient();
  return useSecretWrite(
    async (hosts: string[], key) => {
      const current = await trpcClient.sandboxes.policy.query({});
      return trpcClient.sandboxes.setPolicy.mutate({
        expectedRevision: current.revision,
        idempotencyKey: key,
        policy: {
          allowWorkspaceExtensions: current.allowWorkspaceExtensions,
          allowedHosts: [...new Set([...current.allowedHosts, ...hosts])],
        },
      });
    },
    () => {
      void client.invalidateQueries({ queryKey: trpc.sandboxes.pathKey() });
    },
  );
};

/* A failed confirmation leaves the saved value available for useConfirmSecretQuestion. */
export const useAnswerSecretQuestion = () => {
  const invalidate = useQuestionInvalidation();
  return useSecretWrite(async (input: AnswerSecret & { secret: SetSecret }, key) => {
    await trpcClient.secrets.set.mutate({ ...input.secret, idempotencyKey: `${key}-set` });
    return trpcClient.secrets.answer.mutate({
      questionId: input.questionId,
      expectedRevision: input.expectedRevision,
      idempotencyKey: `${key}-answer`,
    });
  }, invalidate);
};
