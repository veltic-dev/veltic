import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RouterContextProvider, useRouter } from "@tanstack/react-router";
import type { Repository } from "@veltic/shared";
import { TRPCClientError } from "@trpc/client";
import { useCallback, useMemo } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";

/* Pieces the board's screens and dialogs share. */
type DialogContent = Parameters<ReturnType<typeof useDialog>["open"]>[0];

/* The dialog renders outside the router, so board dialogs carry it along for links. */
export function useBoardDialog() {
  const dialog = useDialog();
  const router = useRouter();
  return useMemo(
    () => ({
      ...dialog,
      open: (content: DialogContent) =>
        dialog.open({
          ...content,
          body: <RouterContextProvider router={router}>{content.body}</RouterContextProvider>,
          footer: content.footer && <RouterContextProvider router={router}>{content.footer}</RouterContextProvider>,
        }),
    }),
    [dialog, router],
  );
}

/* Board state changes ripple into repositories (merge) and your workspaces (sharing,
   feedback, reconciliation), so those refresh too when asked. */
export function useRefresh() {
  const queryClient = useQueryClient();
  return useCallback(
    (...also: Array<"repos" | "agents" | "projects">) => {
      void queryClient.invalidateQueries({ queryKey: trpc.board.pathKey() });
      if (also.includes("repos")) void queryClient.invalidateQueries({ queryKey: trpc.repos.pathKey() });
      if (also.includes("agents")) void queryClient.invalidateQueries({ queryKey: trpc.agents.pathKey() });
      if (also.includes("projects")) void queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
    },
    [queryClient],
  );
}

/* The server's own words for a refused request, which are written for people. */
export function errorText(error: unknown, fallback: string) {
  if (!(error instanceof TRPCClientError)) return fallback;
  return error.data?.code === "BAD_REQUEST" && error.message !== "Invalid input" ? error.message : fallback;
}

export function useRepos(projectId: string) {
  return useQuery(trpc.repos.list.queryOptions({ projectId }));
}

/* The mockups' repoOptions(): a checkbox per project repository. */
export function RepoOptions({
  repos,
  selected,
  onChange,
}: {
  repos: Repository[] | undefined;
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  if (!repos?.length) return <p>Add a repository to this project first.</p>;
  return (
    <>
      {repos.map((r) => (
        <label key={r.id} className="check-option">
          <input
            type="checkbox"
            name="repos"
            value={r.slug}
            checked={selected.includes(r.slug)}
            onChange={(e) => onChange(e.target.checked ? [...selected, r.slug] : selected.filter((s) => s !== r.slug))}
          />
          <span>
            {r.name}
            <small>{r.stack}</small>
          </span>
        </label>
      ))}
    </>
  );
}

/* "Now" for the last minute, then the time of day, then the date. */
export function timeLabel(iso: string, now = Date.now()) {
  const at = new Date(iso);
  if (now - at.getTime() < 60_000) return "Now";
  const sameDay = new Date(now).toDateString() === at.toDateString();
  return sameDay
    ? at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : at.toLocaleDateString([], { month: "short", day: "numeric" });
}

export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
