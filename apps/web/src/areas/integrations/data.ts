import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  IntegrationCredential,
  IntegrationInstall,
  IntegrationProviderId,
  IntegrationScope,
  SimulateScenario,
} from "@veltic/shared";
import { idempotencyKey, queryClient as appQueryClient, trpc, trpcClient } from "../../lib/api.ts";

/* integrations area: project installs and personal tool links follow scoped realtime. */

export const useIntegrationProviders = () =>
  useQuery({ ...trpc.integrations.listProviders.queryOptions({}), refetchInterval: false });

export const useIntegrationInstalls = (projectId: string) =>
  useQuery({ ...trpc.integrations.listInstalls.queryOptions({ projectId }), refetchInterval: false });

export const useMyIntegrationLinks = () =>
  useQuery({ ...trpc.integrations.myLinks.queryOptions({}), refetchInterval: false });

export const useIntegrationMappings = (installId: string) =>
  useQuery({ ...trpc.integrations.listMappings.queryOptions({ installId }), refetchInterval: false });

export const useIntegrationEvents = (installId: string) =>
  useQuery({ ...trpc.integrations.listEvents.queryOptions({ installId }), refetchInterval: false });

export const useIntegrationMcpServers = (workspaceId: string) =>
  useQuery({ ...trpc.integrations.mcpServers.queryOptions({ workspaceId }), refetchInterval: false });

const useInstallsInvalidation = (projectId?: string) => {
  const queryClient = useQueryClient();
  return () => {
    if (projectId)
      void queryClient.invalidateQueries({ queryKey: trpc.integrations.listInstalls.queryKey({ projectId }) });
    void queryClient.invalidateQueries({ queryKey: trpc.integrations.myLinks.queryKey({}) });
    void queryClient.invalidateQueries({ queryKey: trpc.integrations.mcpServers.pathKey() });
  };
};

export const useConnectIntegration = (projectId: string) => {
  const invalidate = useInstallsInvalidation(projectId);
  return useMutation({
    mutationFn: (provider: IntegrationProviderId) =>
      trpcClient.integrations.connect.mutate({ projectId, provider, idempotencyKey: idempotencyKey() }),
    onSettled: invalidate,
  });
};

export const useDisconnectIntegration = (projectId: string) => {
  const invalidate = useInstallsInvalidation(projectId);
  return useMutation({
    mutationFn: (install: IntegrationInstall) =>
      trpcClient.integrations.disconnect.mutate({
        installId: install.id,
        expectedRevision: install.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSettled: invalidate,
  });
};

export const useLinkIntegrationAccount = () => {
  const invalidate = useInstallsInvalidation();
  return useMutation({
    mutationFn: (installId: string) =>
      trpcClient.integrations.linkAccount.mutate({ installId, idempotencyKey: idempotencyKey() }),
    onSettled: invalidate,
  });
};

export const useUnlinkIntegrationAccount = () => {
  const invalidate = useInstallsInvalidation();
  return useMutation({
    mutationFn: (installId: string) =>
      trpcClient.integrations.unlinkAccount.mutate({ installId, idempotencyKey: idempotencyKey() }),
    onSettled: invalidate,
  });
};

export const useMapIntegrationChannel = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { installId: string; externalChannelId: string; externalChannelName: string }) =>
      trpcClient.integrations.mapChannel.mutate({ ...input, idempotencyKey: idempotencyKey() }),
    onSuccess: (_result, input) =>
      queryClient.invalidateQueries({
        queryKey: trpc.integrations.listMappings.queryKey({ installId: input.installId }),
      }),
  });
};

export const useSimulateIntegration = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { installId: string; scenario: SimulateScenario; asGuest?: boolean }) =>
      trpcClient.integrations.simulate.mutate({
        installId: input.installId,
        scenario: input.scenario,
        asGuest: input.asGuest ?? false,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({
        queryKey: trpc.integrations.listEvents.queryKey({ installId: input.installId }),
      });
    },
  });
};

export const useImportNotionPage = () =>
  useMutation({
    mutationFn: (input: { installId: string; externalPageId: string }) =>
      trpcClient.integrations.importNotionPage.mutate({ ...input, idempotencyKey: idempotencyKey() }),
  });

export const useCreateIntegrationMcpToken = () =>
  useMutation({
    mutationFn: (input: { workspaceId: string; providers: IntegrationProviderId[] }) =>
      trpcClient.integrations.createMcpToken.mutate({ ...input, idempotencyKey: idempotencyKey() }),
  });

export const useRevokeIntegrationMcpToken = () =>
  useMutation({
    mutationFn: (input: { tokenId: string; expectedRevision: number }) =>
      trpcClient.integrations.revokeMcpToken.mutate({ ...input, idempotencyKey: idempotencyKey() }),
  });

/* Credential connections. The credential travels in one request and stays out of the
   query and mutation caches; only the returned connection (never the secret) is kept. */
const refreshInstalls = (projectId: string) => {
  void appQueryClient.invalidateQueries({ queryKey: trpc.integrations.listInstalls.queryKey({ projectId }) });
  void appQueryClient.invalidateQueries({ queryKey: trpc.integrations.mcpServers.pathKey() });
};

export async function connectWithCredential(input: {
  projectId: string;
  scope: IntegrationScope;
  credential: IntegrationCredential;
  idempotencyKey: string;
}) {
  const saved = await trpcClient.integrations.connectWithCredential.mutate(input);
  refreshInstalls(input.projectId);
  return saved;
}

export async function rotateCredential(
  projectId: string,
  input: { installId: string; expectedRevision: number; credential: IntegrationCredential; idempotencyKey: string },
) {
  const saved = await trpcClient.integrations.rotateCredential.mutate(input);
  refreshInstalls(projectId);
  void appQueryClient.invalidateQueries({ queryKey: trpc.integrations.searchItems.pathKey() });
  return saved;
}

export const useConnectionChange = (projectId: string) =>
  useMutation({
    mutationFn: ({ install, action }: { install: IntegrationInstall; action: "check" | "remove" }) => {
      const input = { installId: install.id, expectedRevision: install.revision, idempotencyKey: idempotencyKey() };
      return action === "check"
        ? trpcClient.integrations.checkConnection.mutate(input)
        : trpcClient.integrations.removeConnection.mutate(input);
    },
    onSettled: () => refreshInstalls(projectId),
  });

export const useIntegrationItems = (installId: string, query: string, parentId?: string) =>
  useQuery({
    ...trpc.integrations.searchItems.queryOptions({ installId, query, ...(parentId ? { parentId } : {}) }),
    refetchInterval: false,
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 30_000,
  });

export const useImportItems = (projectId: string) =>
  useMutation({
    mutationFn: (input: { installId: string; externalIds: string[] }) =>
      trpcClient.integrations.importItems.mutate({ ...input, idempotencyKey: idempotencyKey() }),
    onSuccess: (_result, input) => {
      void appQueryClient.invalidateQueries({ queryKey: trpc.board.listTasks.queryKey({ projectId }) });
      void appQueryClient.invalidateQueries({
        queryKey: trpc.integrations.searchItems.pathKey(),
      });
      void appQueryClient.invalidateQueries({
        queryKey: trpc.integrations.listEvents.queryKey({ installId: input.installId }),
      });
    },
  });
