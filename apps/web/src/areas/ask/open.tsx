import type { AskLink } from "@veltic/shared";
import { useEffect } from "react";

/* Opening Ask Veltic from anywhere: the launcher box, suggestion chips or a sentence typed
   into ⌘K. The shell listens and opens the palette in Ask mode with the question. */
const EVENT = "veltic:ask";
export const openAsk = (question = "") => window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: question }));
export function useAskRequests(onAsk: (question: string) => void) {
  useEffect(() => {
    const listener = (e: Event) => onAsk((e as CustomEvent<string>).detail);
    window.addEventListener(EVENT, listener);
    return () => window.removeEventListener(EVENT, listener);
  }, [onAsk]);
}

/* Where an Ask link goes, as TanStack Router navigate options. */
export function linkTarget(
  link: AskLink,
  phone = false,
): { to: string; params?: Record<string, string>; search?: Record<string, string> } {
  if (phone) {
    switch (link.kind) {
      case "home":
        return { to: "/m" };
      case "agents":
        return { to: "/m/agents", ...(link.projectId ? { search: { project: link.projectId } } : {}) };
      case "project":
        return { to: "/m/projects/$projectId", params: { projectId: link.projectId } };
      case "task":
        return { to: "/m/projects/$projectId", params: { projectId: link.projectId }, search: { task: link.taskId } };
      case "workspace":
        return { to: "/m/agents/$workspaceId", params: { workspaceId: link.workspaceId } };
      case "repo":
        return { to: "/m/projects" };
    }
  }
  switch (link.kind) {
    case "home":
      return { to: "/" };
    case "agents":
      return link.projectId
        ? { to: "/projects/$projectId/agents", params: { projectId: link.projectId } }
        : { to: "/agents" };
    case "project":
      return link.view === "repos"
        ? { to: "/projects/$projectId/repositories", params: { projectId: link.projectId } }
        : { to: "/projects/$projectId", params: { projectId: link.projectId } };
    case "task":
      return { to: "/projects/$projectId", params: { projectId: link.projectId }, search: { task: link.taskId } };
    case "workspace":
      return {
        to: "/agents/$agentId",
        params: { agentId: link.workspaceId },
        ...(link.do ? { search: { do: link.do } } : {}),
      };
    case "repo":
      return {
        to: "/repositories/$repoId",
        params: { repoId: link.repoId },
        ...(link.do ? { search: { do: link.do } } : {}),
      };
  }
}

/* Does a palette query read like a sentence for Ask rather than a search? */
export function looksLikeQuestion(query: string) {
  const n = query.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const count = n.split(" ").length;
  if (/\?$/.test(n) || count >= 5) return true;
  return (
    count >= 3 &&
    /^(what|what's|whats|why|how|who|when|where|which|is|are|did|does|do|can|could|should|will|any|tell|ask|have|start|pause|resume|move|answer|merge|share|summari[sz]e|catch)\b/.test(
      n,
    )
  );
}
