import { createRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";
import { isCode, queryClient, trpc } from "../../lib/api.ts";
import { rootRoute } from "../../shell/routes.tsx";

export interface PhoneSearch {
  insets?: 1;
  start?: 1;
  ask?: 1;
  compose?: 1;
  project?: string;
  task?: string;
  q?: string;
  tab?: "progress" | "changes" | "preview";
}
export const companionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/m",
  validateSearch: (input: Record<string, unknown>): PhoneSearch => ({
    ...(import.meta.env.DEV && (input.insets === 1 || input.insets === "1") ? { insets: 1 as const } : {}),
    ...Object.fromEntries(
      ["project", "task", "q"].flatMap((key) => (typeof input[key] === "string" ? [[key, input[key]]] : [])),
    ),
    ...(input.start === 1 || input.start === "1" ? { start: 1 as const } : {}),
    ...(input.ask === 1 || input.ask === "1" ? { ask: 1 as const } : {}),
    ...(input.compose === 1 || input.compose === "1" ? { compose: 1 as const } : {}),
    ...(input.tab === "changes" || input.tab === "preview" ? { tab: input.tab } : {}),
  }),
  beforeLoad: async () => {
    try {
      await queryClient.ensureQueryData(trpc.account.me.queryOptions({}));
    } catch (error) {
      if (isCode(error, "UNAUTHORIZED")) throw redirect({ to: "/sign-in" });
      throw error;
    }
  },
  component: lazyRouteComponent(() => import("./shell.tsx"), "CompanionShell"),
});
export const companionRoutes = companionRoute.addChildren([
  createRoute({
    getParentRoute: () => companionRoute,
    path: "/",
    component: lazyRouteComponent(() => import("./home.tsx"), "Home"),
  }),
  createRoute({
    getParentRoute: () => companionRoute,
    path: "agents",
    component: lazyRouteComponent(() => import("./agents.tsx"), "Agents"),
  }),
  createRoute({
    getParentRoute: () => companionRoute,
    path: "agents/$workspaceId",
    remountDeps: ({ params }) => params.workspaceId,
    component: lazyRouteComponent(() => import("./agent.tsx"), "Agent"),
  }),
  createRoute({
    getParentRoute: () => companionRoute,
    path: "projects",
    component: lazyRouteComponent(() => import("./projects.tsx"), "Projects"),
  }),
  createRoute({
    getParentRoute: () => companionRoute,
    path: "projects/$projectId",
    remountDeps: ({ params }) => params.projectId,
    component: lazyRouteComponent(() => import("./projects.tsx"), "ProjectBoard"),
  }),
  createRoute({
    getParentRoute: () => companionRoute,
    path: "you",
    component: lazyRouteComponent(() => import("./you.tsx"), "You"),
  }),
]);
