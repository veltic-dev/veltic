import { useQuery } from "@tanstack/react-query";
import { queryClient, trpc, trpcClient } from "../../lib/api.ts";

export const useSentrySetup = (projectId: string) =>
  useQuery({ ...trpc.sentrySetup.get.queryOptions({ projectId }), refetchInterval: false });

// The client secret stays outside query and mutation caches.
export const connectSentry = (input: {
  projectId: string;
  clientSecret: string;
  expectedRevision: number;
  idempotencyKey: string;
}) => trpcClient.sentrySetup.connect.mutate(input);

export const disconnectSentry = (input: { projectId: string; expectedRevision: number; idempotencyKey: string }) =>
  trpcClient.sentrySetup.disconnect.mutate(input);

export const useReviewBots = (projectId: string) =>
  useQuery({ ...trpc.reviewBots.get.queryOptions({ projectId }), refetchInterval: false });

export const saveReviewBots = async (input: {
  projectId: string;
  bots: string[];
  expectedRevision: number;
  idempotencyKey: string;
}) => {
  const saved = await trpcClient.reviewBots.set.mutate(input);
  queryClient.setQueryData(trpc.reviewBots.get.queryKey({ projectId: input.projectId }), saved);
  void queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
  return saved;
};
