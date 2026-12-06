import type { AgentEvent } from "@veltic/shared";

export class EventUpdates {
  private pending = new Map<string, Map<number, number>>();
  private version = 0;

  mark(workspaceId: string, seq: string | number) {
    const value = Number(seq);
    if (!Number.isSafeInteger(value) || value < 1) return;
    const changes = this.pending.get(workspaceId) ?? new Map<number, number>();
    changes.set(value, ++this.version);
    this.pending.set(workspaceId, changes);
  }

  snapshot(workspaceId: string) {
    return new Map(this.pending.get(workspaceId));
  }

  completed(workspaceId: string, snapshot: Map<number, number>) {
    const changes = this.pending.get(workspaceId);
    if (!changes) return;
    for (const [seq, version] of snapshot) if (changes.get(seq) === version) changes.delete(seq);
    if (!changes.size) this.pending.delete(workspaceId);
  }
}

export const eventUpdates = new EventUpdates();

export function eventCanChange(event: AgentEvent) {
  const tool = event.data.tool as { status?: unknown } | undefined;
  return Boolean(event.data.destination || event.data.backupAlert || tool?.status === "running");
}

export function mergeEventUpdates(before: AgentEvent[], pages: AgentEvent[][]) {
  if (!pages.some((page) => page.length)) return before;
  const events = new Map(before.map((event) => [event.seq, event]));
  for (const event of pages.flat()) events.set(event.seq, event);
  return [...events.values()].sort((a, b) => a.seq - b.seq);
}

export async function refreshEvents(
  workspaceId: string,
  before: AgentEvent[],
  fetchAfter: (after: number) => Promise<AgentEvent[]>,
  updates = eventUpdates,
  signal?: AbortSignal,
) {
  const after = before.at(-1)?.seq ?? 0;
  const changed = updates.snapshot(workspaceId);
  const pages = await Promise.all([
    fetchAfter(after),
    ...[...changed.keys()]
      .filter((seq) => seq <= after)
      .sort((a, b) => a - b)
      .map((seq) => fetchAfter(seq - 1)),
  ]);
  if (signal?.aborted) throw new DOMException("Event refresh cancelled", "AbortError");
  updates.completed(workspaceId, changed);
  return mergeEventUpdates(before, pages);
}
