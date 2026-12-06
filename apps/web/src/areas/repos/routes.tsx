/* cleanup area: route-level code splitting. */
import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { appRoute } from "../../shell/routes.tsx";

const RepoList = lazyRouteComponent(() => import("./repo-list.tsx"), "RepoList");
const RepoViewer = lazyRouteComponent(() => import("./repo-viewer.tsx"), "RepoViewer");

/* ?do=<dialog> opens one of the area's dialogs once and leaves the URL, like the mockups'
   handoff links (repository.html?…&do=sync). A repository also opens on ?file=<path>, and
   ?setup=1 opens your app setup. */
const LIST_DIALOGS = ["connections", "configure", "export", "usage"] as const;
const REPO_DIALOGS = ["sync", "export"] as const;
export interface RepoListSearch {
  do?: (typeof LIST_DIALOGS)[number];
}
export interface RepoSearch {
  file?: string;
  setup?: "1";
  do?: (typeof REPO_DIALOGS)[number];
}
const pick = <T extends string>(options: readonly T[], value: unknown) => options.find((option) => option === value);

export const repoRoutes = [
  createRoute({
    getParentRoute: () => appRoute,
    path: "/projects/$projectId/repositories",
    validateSearch: (search: Record<string, unknown>): RepoListSearch => {
      const dialog = pick(LIST_DIALOGS, search.do);
      return dialog ? { do: dialog } : {};
    },
    component: RepoList,
  }),
  createRoute({
    getParentRoute: () => appRoute,
    path: "/repositories/$repoId",
    validateSearch: (search: Record<string, unknown>): RepoSearch => {
      const dialog = pick(REPO_DIALOGS, search.do);
      return {
        ...(typeof search.file === "string" ? { file: search.file } : {}),
        ...(search.setup === "1" || search.setup === 1 ? { setup: "1" as const } : {}),
        ...(dialog ? { do: dialog } : {}),
      };
    },
    component: RepoViewer,
  }),
];
