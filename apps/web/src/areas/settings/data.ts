import { useQuery } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import type { IdlePolicy, Prefs } from "@veltic/shared";
import { idempotencyKey, isCode, queryClient, trpc, trpcClient } from "../../lib/api.ts";
import { useUpdatePrefs } from "../../lib/prefs.ts";

/* The settings area's server state. Reads are TanStack queries over tRPC; writes go through
   `call`, which sends a fresh idempotency key and refreshes what the change affects. */
export const useOrg = () => useQuery(trpc.settings.orgSettings.queryOptions({}));
export const usePolicy = () => useQuery(trpc.settings.orgPolicy.queryOptions({}));
export const useProjectSettings = (projectId: string | undefined) =>
  useQuery({
    ...trpc.settings.projectSettings.queryOptions({ projectId: projectId ?? "" }),
    enabled: Boolean(projectId),
  });
export const useRepoSettings = (repoId: string | undefined) =>
  useQuery({ ...trpc.settings.repoSettings.queryOptions({ repoId: repoId ?? "" }), enabled: Boolean(repoId) });
export const useAgentSettings = (workspaceId: string | undefined) =>
  useQuery({
    ...trpc.settings.agentSettings.queryOptions({ workspaceId: workspaceId ?? "" }),
    enabled: Boolean(workspaceId),
  });
export const useInstructions = () => useQuery(trpc.settings.instructionLayers.queryOptions({}));
export const useRoles = (projectId?: string) =>
  useQuery(trpc.settings.listRoles.queryOptions(projectId ? { projectId } : {}));
export const useTargets = () => useQuery(trpc.settings.listTargets.queryOptions({}));
export const useRepos = (projectId: string | undefined) =>
  useQuery({ ...trpc.repos.list.queryOptions({ projectId: projectId ?? "" }), enabled: Boolean(projectId) });

export function errorMessage(error: unknown) {
  if (error instanceof TRPCClientError) return error.message;
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

/* Everything a settings change can touch: settings themselves, and the names, glyphs, agents
   and preferences other areas show. */
export async function refreshAll() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: trpc.settings.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.repos.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() }),
    queryClient.invalidateQueries({ queryKey: trpc.account.pathKey() }),
  ]);
}

/* Server-managed preference keys (connections, the default model, target defaults) come back
   with the document's new revision; the cached copy takes both at once. */
export function applyPrefs(result: { prefs: Record<string, unknown>; revision: number }) {
  const key = trpc.account.me.queryKey({});
  const me = queryClient.getQueryData(key);
  if (me) queryClient.setQueryData(key, { ...me, prefs: result.prefs as Prefs, prefsRevision: result.revision });
}

type Client = typeof trpcClient.settings;
type Mutations = {
  [K in keyof Client]: Client[K] extends { mutate: (input: infer I) => Promise<infer O> } ? [I, O] : never;
};
type MutationName = { [K in keyof Mutations]: Mutations[K] extends never ? never : K }[keyof Mutations];
type InputOf<K extends MutationName> = Omit<Mutations[K][0], "idempotencyKey">;
type OutputOf<K extends MutationName> = Mutations[K][1];

/* Saves a change to your preferences built from the latest copy. If the document moved on the
   server meanwhile (a connection finished, another tab saved), it reloads once and rebuilds the
   patch from the fresh copy, since patches replace whole keys. */
export function usePrefsSaver() {
  const update = useUpdatePrefs();
  const key = trpc.account.me.queryKey({});
  const current = () => (queryClient.getQueryData(key)?.prefs ?? {}) as Prefs;
  return async (build: (prefs: Prefs) => Prefs | null) => {
    const patch = build(current());
    if (!patch) return null;
    try {
      return await update.mutateAsync(patch);
    } catch (error) {
      if (!isCode(error, "PRECONDITION_FAILED")) throw error;
      await queryClient.refetchQueries({ queryKey: key });
      const retry = build(current());
      return retry ? update.mutateAsync(retry) : null;
    }
  };
}

/* Repository metadata and workspace idle policies belong to the repositories area. */
export async function renameRepo(input: {
  repoId: string;
  name: string;
  description: string;
  expectedRevision: number;
}) {
  const result = await trpcClient.repos.update.mutate({ ...input, idempotencyKey: idempotencyKey() });
  void refreshAll();
  return result;
}
export async function setIdlePolicy(input: {
  workspaceId: string;
  policy: IdlePolicy;
  expectedRevision: number;
}) {
  const result = await trpcClient.repos.setIdlePolicy.mutate({ ...input, idempotencyKey: idempotencyKey() });
  void refreshAll();
  return result;
}
export const useIdlePolicyState = (workspaceId: string | undefined) =>
  useQuery({
    ...trpc.repos.idlePolicy.queryOptions({ workspaceId: workspaceId ?? "" }),
    enabled: Boolean(workspaceId),
  });

export async function call<K extends MutationName>(name: K, input: InputOf<K>): Promise<OutputOf<K>> {
  const procedure = trpcClient.settings[name] as unknown as { mutate: (input: unknown) => Promise<OutputOf<K>> };
  const result = await procedure.mutate({ ...input, idempotencyKey: idempotencyKey() });
  if (result && typeof result === "object" && "prefs" in result && "revision" in result)
    applyPrefs(result as { prefs: Record<string, unknown>; revision: number });
  void refreshAll();
  return result;
}
