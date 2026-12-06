import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";

export const useTeams = (enabled = true) =>
  useQuery({ ...trpc.teams.list.queryOptions({}), enabled, refetchInterval: false });
export const useProjectPeople = (projectId: string | undefined) =>
  useQuery({
    ...trpc.teams.projectPeople.queryOptions({ projectId: projectId ?? "" }),
    enabled: Boolean(projectId),
    refetchInterval: false,
  });
export const useOrganizationMembers = (enabled = true) =>
  useQuery({ ...trpc.teams.members.queryOptions({}), enabled, refetchInterval: false });
export const useSpendVisibility = () =>
  useQuery({ ...trpc.teams.spendVisibility.queryOptions({}), refetchInterval: false });
export const useMemberSpend = (enabled = true) =>
  useQuery({ ...trpc.teams.spend.queryOptions({}), enabled, refetchInterval: false });
export const useInvitations = (enabled = true) =>
  useQuery({ ...trpc.invitations.list.queryOptions({}), enabled, refetchInterval: false });
export const useOrganizationAudit = (input: Parameters<typeof trpcClient.teams.audit.query>[0] = {}, enabled = true) =>
  useQuery({ ...trpc.teams.audit.queryOptions(input), enabled, refetchInterval: false });
export const useApprovedRunSummary = (shareId: string | undefined) =>
  useQuery({
    ...trpc.collaboration.approvedSummary.queryOptions({ shareId: shareId ?? "" }),
    enabled: Boolean(shareId),
    refetchInterval: false,
  });
export const useTeammateHandoffs = (projectId: string | undefined) =>
  useQuery({
    ...trpc.collaboration.handoffs.queryOptions({ projectId: projectId ?? "" }),
    enabled: Boolean(projectId),
    refetchInterval: false,
  });

async function refreshCollaboration() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: trpc.teams.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.invitations.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.collaboration.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.settings.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.account.pathKey() }),
  ]);
}

type Mutations<Client> = {
  [K in keyof Client]: Client[K] extends { mutate: (input: infer I) => Promise<infer O> }
    ? { input: I; output: O }
    : never;
};
type Name<Client> = { [K in keyof Client]: Mutations<Client>[K] extends never ? never : K }[keyof Client];

/* Callers retain the same idempotency key on retries and supply the revision they read.
   Mutations wait for server confirmation before invalidating affected queries. */
export function useTeamMutation<K extends Name<typeof trpcClient.teams>>(name: K) {
  type Spec = Mutations<typeof trpcClient.teams>[K];
  return useMutation<Spec["output"], Error, Spec["input"]>({
    mutationFn: (input) => {
      const procedure = trpcClient.teams[name] as unknown as {
        mutate: (value: Spec["input"]) => Promise<Spec["output"]>;
      };
      return procedure.mutate(input);
    },
    onSuccess: refreshCollaboration,
  });
}
export function useInvitationMutation<K extends Name<typeof trpcClient.invitations>>(name: K) {
  type Spec = Mutations<typeof trpcClient.invitations>[K];
  return useMutation<Spec["output"], Error, Spec["input"]>({
    mutationFn: (input) => {
      const procedure = trpcClient.invitations[name] as unknown as {
        mutate: (value: Spec["input"]) => Promise<Spec["output"]>;
      };
      return procedure.mutate(input);
    },
    onSuccess: refreshCollaboration,
  });
}
export function useCollaborationMutation<K extends Name<typeof trpcClient.collaboration>>(name: K) {
  type Spec = Mutations<typeof trpcClient.collaboration>[K];
  return useMutation<Spec["output"], Error, Spec["input"]>({
    mutationFn: (input) => {
      const procedure = trpcClient.collaboration[name] as unknown as {
        mutate: (value: Spec["input"]) => Promise<Spec["output"]>;
      };
      return procedure.mutate(input);
    },
    onSettled: refreshCollaboration,
  });
}
