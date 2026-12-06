import type { Desk } from "./data.ts";

// Shared handoff to the desk dialog implemented by ui/desks.
export function deskBriefHref(desk: Pick<Desk, "id" | "scope" | "projectId">, runId?: string, itemId?: string) {
  const search = new URLSearchParams({ desk: desk.id, view: "briefs" });
  if (desk.projectId) search.set("id", desk.projectId);
  if (runId) search.set("run", runId);
  if (itemId) search.set("item", itemId);
  return `/settings/${desk.scope}/desks?${search}`;
}
