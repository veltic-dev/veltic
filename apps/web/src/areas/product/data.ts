import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "../../lib/api.ts";
import type { ContractOutput, contracts } from "@veltic/shared";

export { idempotencyKey } from "../../lib/api.ts";
export type { ProductAgentSettings, ProductFinding } from "@veltic/shared";
export type ProjectAgent = ContractOutput<typeof contracts.listProductAgents>[number];
export type ProductSuggestion = ContractOutput<typeof contracts.listProductSuggestions>[number];
export type ProductRun = ContractOutput<typeof contracts.listProductRuns>[number];
export type ProductImpact = ContractOutput<typeof contracts.listProductImpacts>[number];

export const useProductImpacts = (projectId: string, taskId?: string) =>
  useQuery({ ...trpc.product.impacts.queryOptions({ projectId, taskId }), refetchInterval: false });
export const useProjectAgents = (projectId: string) =>
  useQuery({ ...trpc.product.agents.queryOptions({ projectId }), refetchInterval: false });
export const useProductSuggestions = (projectId: string) =>
  useQuery({ ...trpc.product.suggestions.queryOptions({ projectId }), refetchInterval: false });
export const useProductRuns = (agentId: string) =>
  useQuery({ ...trpc.product.runs.queryOptions({ agentId }), refetchInterval: false });
export const useProductMemory = (agentId: string) =>
  useQuery({ ...trpc.product.memory.queryOptions({ agentId }), refetchInterval: false });
export const useProductScorecard = (agentId: string) =>
  useQuery({ ...trpc.product.scorecard.queryOptions({ agentId }), refetchInterval: false });
export const useProductShot = (shotId: string) =>
  useQuery({ ...trpc.product.shot.queryOptions({ shotId }), refetchInterval: false });

async function refreshProduct() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: trpc.product.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() }),
  ]);
}
export const useCreateProductAgent = () =>
  useMutation(
    trpc.product.create.mutationOptions({
      onSuccess: async (agent) => {
        queryClient.setQueryData(trpc.product.agents.queryKey({ projectId: agent.projectId }), (all) =>
          all ? [...all.filter((row) => row.id !== agent.id), agent] : [agent],
        );
        await refreshProduct();
      },
    }),
  );
export const useUpdateProductAgent = () =>
  useMutation(trpc.product.update.mutationOptions({ onSuccess: refreshProduct }));
export const useDeleteProductAgent = () =>
  useMutation(trpc.product.delete.mutationOptions({ onSuccess: refreshProduct }));
export const useRunProductAgent = () => useMutation(trpc.product.run.mutationOptions({ onSuccess: refreshProduct }));
export const useProposeProductJourneys = () => useMutation(trpc.product.proposeJourneys.mutationOptions());
export const useAcceptSuggestion = () =>
  useMutation(trpc.product.accept.mutationOptions({ onSuccess: refreshProduct }));
export const useRejectSuggestion = () =>
  useMutation(trpc.product.reject.mutationOptions({ onSuccess: refreshProduct }));
export const useSnoozeSuggestion = () =>
  useMutation(trpc.product.snooze.mutationOptions({ onSuccess: refreshProduct }));
export const usePrototypeSuggestion = () =>
  useMutation(trpc.product.prototype.mutationOptions({ onSuccess: refreshProduct }));
export const useForgetProductMemory = () =>
  useMutation(trpc.product.forget.mutationOptions({ onSuccess: refreshProduct }));
