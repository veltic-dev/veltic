// Realtime
import { preserveRevision } from "../../lib/cache.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AppSetup, Repository, RepositoryWithFiles } from "@veltic/shared";
import { useSyncExternalStore } from "react";
import { isCode, trpc } from "../../lib/api.ts";

/* Queries and cache updates shared by the repositories screens and dialogs. Simulated work
   (a GitHub sync, app setup checks) settles in a server job and arrives through realtime. */

export function useRepo(repoId: string) {
  return useQuery({
    ...trpc.repos.get.queryOptions({ repoId }),
    enabled: Boolean(repoId),
  });
}
export function useRepos(projectId: string) {
  return useQuery({
    ...trpc.repos.list.queryOptions({ projectId }),
    enabled: Boolean(projectId),
  });
}
export function useAppSetup(repoId: string) {
  return useQuery({
    ...trpc.repos.appSetup.queryOptions({ repoId }),
    structuralSharing: preserveRevision,
  });
}

/* A mutation's result is the server's word: write it into both repository caches. */
export function useRepoCache() {
  const queryClient = useQueryClient();
  return (repo: Repository) => {
    queryClient.setQueryData(trpc.repos.get.queryKey({ repoId: repo.id }), (old: RepositoryWithFiles | undefined) =>
      old ? { ...old, ...repo } : old,
    );
    queryClient.setQueryData(trpc.repos.list.queryKey({ projectId: repo.projectId }), (all: Repository[] | undefined) =>
      all?.map((r) => (r.id === repo.id ? repo : r)),
    );
    void queryClient.invalidateQueries({ queryKey: trpc.repos.list.queryKey({ projectId: repo.projectId }) });
  };
}
export function useSetupCache() {
  const queryClient = useQueryClient();
  return (setup: AppSetup) => queryClient.setQueryData(trpc.repos.appSetup.queryKey({ repoId: setup.repoId }), setup);
}

/* The server's message for a refusal it explains (a duplicate name, a missing step). */
export const reason = (error: unknown, fallback: string) =>
  isCode(error, "BAD_REQUEST", "CONFLICT") && error instanceof Error ? error.message : fallback;
export const stale = (error: unknown) => isCode(error, "PRECONDITION_FAILED");

/* Dialog bodies and footers render as siblings, so state they share lives in a small store. */
export interface Store<T> {
  get: () => T;
  set: (patch: Partial<T>) => void;
  subscribe: (listener: () => void) => () => void;
}
export function createStore<T extends object>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (patch) => {
      value = { ...value, ...patch };
      listeners.forEach((l) => l());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
export const useStore = <T extends object>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.get);

/* Dialogs render outside the router, so the screens that open them pass navigation in. */
export interface Nav {
  agent: (agentId: string) => void;
  task: (projectId: string, taskId: string) => void;
  repo: (repoId: string, options?: { setup?: boolean }) => void;
}
