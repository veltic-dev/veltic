import { createRoute, redirect } from "@tanstack/react-router";
import type { Prefs } from "@veltic/shared";
import { queryClient, trpc } from "../../lib/api.ts";
import { OPENED_KEY } from "../../shell/context.ts";
import { appRoute } from "../../shell/routes.tsx";
/* cleanup area: route-level code splitting. */
import { lazyRouteComponent } from "@tanstack/react-router";

const Launcher = lazyRouteComponent(() => import("./launcher.tsx"), "Launcher");

/* "Open Veltic to" (Personal → Layout) redirects only a fresh open of Home: a new tab or a
   bookmark of the bare address. Deep links, reloads and navigation inside Veltic, including
   the Veltic mark, always land where they point. */
const initial = typeof location === "undefined" ? "" : location.pathname + location.search;
let fresh = initial === "/";

function freshOpen() {
  const first = fresh;
  fresh = false;
  if (!first) return false;
  const nav = performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;
  if (nav && nav.type !== "navigate") return false;
  return !document.referrer || new URL(document.referrer).origin !== location.origin;
}

export const launcherRoutes = [
  createRoute({
    getParentRoute: () => appRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>): { newProject?: boolean } =>
      search.newProject === true || search.newProject === "true" ? { newProject: true } : {},
    beforeLoad: async () => {
      if (!freshOpen()) return;
      const me = await queryClient.ensureQueryData(trpc.account.me.queryOptions({}));
      const prefs = me.prefs as Prefs;
      const open = prefs.layout?.open;
      if (open === "agents") {
        sessionStorage.setItem(OPENED_KEY, "agents");
        throw redirect({ to: "/agents", replace: true });
      }
      if (open !== "last" || !prefs.lastProject) return;
      const projects = await queryClient.ensureQueryData(trpc.projects.list.queryOptions({}));
      const last = projects.find((p) => p.id === prefs.lastProject);
      if (!last) return;
      sessionStorage.setItem(OPENED_KEY, "last");
      throw redirect({ to: "/projects/$projectId", params: { projectId: last.id }, replace: true });
    },
    component: Launcher,
  }),
];
