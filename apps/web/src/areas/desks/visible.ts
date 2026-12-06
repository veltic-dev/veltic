import { useQueries } from "@tanstack/react-query";
import { queryClient, trpc } from "../../lib/api.ts";
import { useProjects } from "../../lib/session.ts";
import type { Desk } from "./data.ts";

export function useVisibleDesks() {
  const projects = useProjects();
  const results = useQueries({
    queries: [
      trpc.desks.list.queryOptions({ scope: "personal" }),
      trpc.desks.list.queryOptions({ scope: "organization" }),
      ...(projects.data ?? []).map((p) => trpc.desks.list.queryOptions({ scope: "project", projectId: p.id })),
    ].map((query) => ({ ...query, refetchInterval: false })),
  });
  return {
    data: results.flatMap((r) => r.data ?? []),
    isPending: projects.isPending || results.some((r) => r.isPending),
    isError: results.some((r) => r.isError),
    refetch: () => Promise.all(results.map((r) => r.refetch())),
  };
}
export async function findVisibleDesk(deskId: string): Promise<Desk | undefined> {
  const projects = await queryClient.ensureQueryData(trpc.projects.list.queryOptions({}));
  const results = await Promise.all([
    queryClient.fetchQuery(trpc.desks.list.queryOptions({ scope: "personal" })),
    queryClient.fetchQuery(trpc.desks.list.queryOptions({ scope: "organization" })),
    ...projects.map((p) => queryClient.fetchQuery(trpc.desks.list.queryOptions({ scope: "project", projectId: p.id }))),
  ]);
  return results.flat().find((d) => d.id === deskId);
}
