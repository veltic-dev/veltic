import { useMutation, useQuery } from "@tanstack/react-query";
import { queryClient, trpc } from "../../lib/api.ts";
import type { ContractOutput, contracts } from "@veltic/shared";
export { idempotencyKey } from "../../lib/api.ts";
export type { DeskDefinition, DeskCoverage, DeskBrief, DeskBriefItem, DeskInput } from "@veltic/shared";
export type Desk = ContractOutput<typeof contracts.listDesks>[number];
export { useVisibleDesks } from "./visible.ts";
export const useDeskTemplates = () => useQuery({ ...trpc.desks.templates.queryOptions({}), refetchInterval: false });
export const useDesks = (scope: Desk["scope"], projectId?: string) =>
  useQuery({ ...trpc.desks.list.queryOptions({ scope, projectId }), refetchInterval: false });
export const useDeskVersions = (deskId: string) =>
  useQuery({ ...trpc.desks.versions.queryOptions({ deskId }), refetchInterval: false });
export const useDeskVersionDiff = (deskId: string, fromVersionId: string, toVersionId: string) =>
  useQuery({ ...trpc.desks.diffVersions.queryOptions({ deskId, fromVersionId, toVersionId }), refetchInterval: false });
export const useDeskRuns = (deskId: string) =>
  useQuery({ ...trpc.desks.runs.queryOptions({ deskId }), refetchInterval: false });
export const useDeskBrief = (deskId: string, runId: string) =>
  useQuery({ ...trpc.desks.brief.queryOptions({ deskId, runId }), refetchInterval: false });
export const useMorningBrief = () => useQuery({ ...trpc.desks.morning.queryOptions({}), refetchInterval: false });
export const useDeskMemory = (deskId: string) =>
  useQuery({ ...trpc.desks.memory.queryOptions({ deskId }), refetchInterval: false });
export const useDeskScorecard = (deskId: string) =>
  useQuery({ ...trpc.desks.scorecard.queryOptions({ deskId }), refetchInterval: false });
async function refreshDesks() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: trpc.desks.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.product.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.deskDelivery.pathKey() }),
  ]);
}
export const useCreateDesk = () => useMutation(trpc.desks.create.mutationOptions({ onSuccess: refreshDesks }));
export const useUpdateDesk = () => useMutation(trpc.desks.update.mutationOptions({ onSuccess: refreshDesks }));
export const useDraftDeskRun = () => useMutation(trpc.desks.draftRun.mutationOptions({ onSuccess: refreshDesks }));
export const usePromoteDeskVersion = () => useMutation(trpc.desks.promote.mutationOptions({ onSuccess: refreshDesks }));
export const useRollbackDeskVersion = () =>
  useMutation(trpc.desks.rollback.mutationOptions({ onSuccess: refreshDesks }));
export const usePauseDesk = () => useMutation(trpc.desks.pause.mutationOptions({ onSuccess: refreshDesks }));
export const useResumeDesk = () => useMutation(trpc.desks.resume.mutationOptions({ onSuccess: refreshDesks }));
export const useRunDesk = () => useMutation(trpc.desks.run.mutationOptions({ onSuccess: refreshDesks }));
export const useDeleteDesk = () => useMutation(trpc.desks.delete.mutationOptions({ onSuccess: refreshDesks }));
export const useReadMorningBrief = () =>
  useMutation(trpc.desks.readMorning.mutationOptions({ onSuccess: refreshDesks }));
export const useForgetDeskMemory = () => useMutation(trpc.desks.forget.mutationOptions({ onSuccess: refreshDesks }));
export const useDeskDeliveryRules = () =>
  useMutation(trpc.desks.deliveryRules.mutationOptions({ onSuccess: refreshDesks }));
export const usePublishDeskBriefItem = () =>
  useMutation(trpc.desks.publishBriefItem.mutationOptions({ onSuccess: refreshDesks }));

// Desk improvements
export type DeskImprovement = ContractOutput<typeof contracts.deskImprovements>[number];
export const useDeskImprovements = (deskId: string) =>
  useQuery({ ...trpc.desks.improvements.queryOptions({ deskId }), refetchInterval: false });
export const useImproveDesk = () => useMutation(trpc.desks.improve.mutationOptions({ onSuccess: refreshDesks }));
export const useTryDeskImprovement = () =>
  useMutation(trpc.desks.tryImprovement.mutationOptions({ onSuccess: refreshDesks }));
export const useApproveDeskImprovement = () =>
  useMutation(trpc.desks.approveImprovement.mutationOptions({ onSuccess: refreshDesks }));
export const useDismissDeskImprovement = () =>
  useMutation(trpc.desks.dismissImprovement.mutationOptions({ onSuccess: refreshDesks }));
export const useDeskImprovementSchedule = () =>
  useMutation(trpc.desks.improvementSchedule.mutationOptions({ onSuccess: refreshDesks }));
