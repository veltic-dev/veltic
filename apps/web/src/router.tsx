import { createRouter } from "@tanstack/react-router";
import { agentRoutes } from "./areas/agents/routes.tsx";
import { boardRoutes } from "./areas/board/routes.tsx";
import { launcherRoutes } from "./areas/launcher/routes.tsx";
import { repoRoutes } from "./areas/repos/routes.tsx";
import { settingsRoutes } from "./areas/settings/routes.tsx";
import { deskRoutes } from "./areas/desks/routes.tsx";
import { companionRoutes } from "./areas/companion/routes.tsx";
// People and joining.
import { deviceRoute } from "./areas/signin/device.tsx";
import { joinRoute } from "./areas/signin/join.tsx";
import { appRoute, rootRoute, signInRoute } from "./shell/routes.tsx";
// Self-host bootstrap.
import { setupRoute } from "./areas/setup/route.tsx";

/* Pages cross-fade (mockups-mvp/motion.js), except with reduced motion, system or personal,
   and in automated browsers, which stay deterministic. */
const motion = () =>
  typeof document !== "undefined" &&
  "startViewTransition" in document &&
  !navigator.webdriver &&
  !matchMedia("(prefers-reduced-motion: reduce)").matches &&
  !document.documentElement.classList.contains("st-reduce-motion");

/* Each area owns its routes file; add the new area here. */
export const router = createRouter({
  routeTree: rootRoute.addChildren([
    setupRoute,
    signInRoute,
    joinRoute,
    deviceRoute,
    companionRoutes,
    appRoute.addChildren([
      ...launcherRoutes,
      ...boardRoutes,
      ...repoRoutes,
      ...agentRoutes,
      ...settingsRoutes,
      ...deskRoutes,
    ]),
  ]),
  defaultViewTransition: { types: ({ pathChanged }) => (pathChanged && motion() ? ["page"] : false) },
});
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
