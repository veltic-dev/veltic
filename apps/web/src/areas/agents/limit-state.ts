import type { Workspace, WorkspaceBody } from "@veltic/shared";

/* Why an agent is paused at its spending limit. "reached": the limit is spent. "shortfall":
   it is not, but the next model call's reservation (the most it could cost) needs more than
   is left. Either way the one action is raising the limit. */
export type LimitPause = "reached" | "shortfall";

export function limitPause(w: Pick<Workspace, "status" | "body">): LimitPause | null {
  const b = w.body as Partial<WorkspaceBody>;
  if (w.status !== "paused" || b.pauseReason !== "limit") return null;
  return b.limitShortfall ? "shortfall" : "reached";
}

export const limitBadge: Record<LimitPause, string> = {
  reached: "Limit reached",
  shortfall: "Not enough left",
};

export const limitLine: Record<LimitPause, string> = {
  reached: "Paused · spending limit reached, app processes keep running",
  shortfall: "Paused · not enough left for the next model call; raise the limit to continue",
};
