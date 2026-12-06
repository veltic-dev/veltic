import { useQuery } from "@tanstack/react-query";
import { useParams, useRouterState } from "@tanstack/react-router";
import { trpc } from "../lib/api.ts";
import { useProjects } from "../lib/session.ts";

/* Where the current tab is: its page and, from the URL alone, its project. Agent and
   repository pages find their project through the agent or repository. */
export type ShellPage =
  "home" | "agents" | "board" | "repositories" | "project-agents" | "agent" | "repository" | "other";
const pageOf = (path: string, params: Record<string, string | undefined>): ShellPage => {
  if (path === "/") return "home";
  if (path === "/agents") return "agents";
  if (params.agentId) return "agent";
  if (params.repoId) return "repository";
  if (params.projectId) {
    if (path.endsWith("/repositories")) return "repositories";
    if (path.endsWith("/agents")) return "project-agents";
    return "board";
  }
  return "other";
};
/* Set when "Open Veltic to" redirected a fresh open, so the page can say why. */
export const OPENED_KEY = "veltic.opened";
export const PAGE_NAMES: Record<ShellPage, string> = {
  home: "Projects",
  agents: "My agents",
  board: "Board",
  repositories: "Repositories",
  "project-agents": "My agents",
  agent: "Private workspace",
  repository: "Repository",
  other: "Veltic",
};

export function useShellRoute() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const params = useParams({ strict: false }) as { projectId?: string; agentId?: string; repoId?: string };
  const agent = useQuery({
    ...trpc.agents.get.queryOptions({ workspaceId: params.agentId ?? "" }),
    enabled: Boolean(params.agentId),
  });
  const repo = useQuery({
    ...trpc.repos.get.queryOptions({ repoId: params.repoId ?? "" }),
    enabled: Boolean(params.repoId),
  });
  const projects = useProjects();
  const page = pageOf(path, params);
  const projectId =
    params.projectId ?? (params.agentId ? agent.data?.projectId : params.repoId ? repo.data?.projectId : undefined);
  const project = projects.data?.find((p) => p.id === projectId);
  return {
    path,
    page,
    params,
    projectId,
    project,
    agent: params.agentId ? agent.data : undefined,
    repo: params.repoId ? repo.data : undefined,
    /* A project URL you can't open: someone else's, or gone. */
    unavailable: Boolean(params.projectId) && projects.isSuccess && !project,
  };
}
