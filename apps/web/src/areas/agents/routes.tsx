/* cleanup area: route-level code splitting. */
import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { appRoute } from "../../shell/routes.tsx";

const AgentList = lazyRouteComponent(() => import("./agent-list.tsx"), "AgentList");
const Workspace = lazyRouteComponent(() => import("./workspace/workspace.tsx"), "Workspace");

export const agentRoutes = [
  createRoute({ getParentRoute: () => appRoute, path: "/agents", component: AgentList }),
  createRoute({ getParentRoute: () => appRoute, path: "/projects/$projectId/agents", component: AgentList }),
  createRoute({
    getParentRoute: () => appRoute,
    path: "/agents/$agentId",
    validateSearch: (search: Record<string, unknown>): { question?: number } => ({
      question: /^\d+$/.test(String(search.question)) ? Number(search.question) : undefined,
    }),
    component: Workspace,
  }),
];
