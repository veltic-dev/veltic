/* cleanup area: route-level code splitting. */
import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { appRoute } from "../../shell/routes.tsx";

const Board = lazyRouteComponent(() => import("./board.tsx"), "Board");

/* The board keeps its filter and search in the URL; ?task=<taskId> opens that task's
   dialog over the board. */
export interface BoardSearch {
  task?: string;
  suggestion?: string;
  filter?: "mine";
  q?: string;
}
export const boardRoutes = [
  createRoute({
    getParentRoute: () => appRoute,
    path: "/projects/$projectId",
    validateSearch: (search: Record<string, unknown>): BoardSearch => ({
      ...(typeof search.suggestion === "string" ? { suggestion: search.suggestion } : {}),
      ...(typeof search.task === "string" ? { task: search.task } : {}),
      ...(search.filter === "mine" ? { filter: "mine" as const } : {}),
      ...(typeof search.q === "string" && search.q ? { q: search.q } : {}),
    }),
    component: Board,
  }),
];
