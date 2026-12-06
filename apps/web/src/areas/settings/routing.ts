import type { AnyRouter } from "@tanstack/react-router";
import type { RouteContext } from "./store.ts";

/* Dialogs render outside the router's React tree, so the area keeps the router instance
   (set once by SettingsEffects) to read the current route and to navigate. */
let router: AnyRouter | null = null;
export const setRouter = (next: AnyRouter) => {
  router = next;
};
export const getRouter = () => router;
export function go(path: string) {
  if (router) void router.history.push(path);
  else location.assign(path);
}
export function routeContext(): RouteContext {
  const params = Object.assign({}, ...(router?.state.matches ?? []).map((m) => m.params ?? {})) as Record<
    string,
    string
  >;
  return { projectId: params.projectId, repoId: params.repoId, agentId: params.agentId };
}
export const pathname = () => router?.state.location.pathname ?? location.pathname;
