import type { AgentEvent } from "@veltic/shared";
import { describe, expect, it, vi } from "vitest";
import { eventCanChange, EventUpdates, refreshEvents } from "./event-updates.ts";

const event = (seq: number, count = 1): AgentEvent => ({
  seq,
  kind: "system",
  text: `Blocked direct DNS (UDP 53) to 1.1.1.1 · ${count} times`,
  data: { count, destination: { protocol: "UDP", port: 53, address: "1.1.1.1" } },
  createdAt: "2026-10-19T12:00:00Z",
});

describe("conversation event updates", () => {
  it("refreshes a disconnected running tool at its original sequence without refetching completed tools", async () => {
    const tool = (seq: number, status: string): AgentEvent => ({
      ...event(seq),
      kind: "tool",
      data: { tool: { id: String(seq), status } },
    });
    const before = [tool(1, "completed"), tool(2, "running"), tool(3, "failed"), tool(4, "interrupted")];
    const updates = new EventUpdates();
    for (const entry of before.filter(eventCanChange)) updates.mark("workspace", entry.seq);
    const fetchAfter = vi.fn<(after: number) => Promise<AgentEvent[]>>(async (after) =>
      after === 4 ? [] : [tool(2, "completed")],
    );
    const result = await refreshEvents("workspace", before, fetchAfter, updates);
    expect(fetchAfter.mock.calls).toEqual([[4], [1]]);
    expect(result).toHaveLength(4);
    expect(result[1]?.data.tool).toMatchObject({ id: "2", status: "completed" });
  });
  it("fetches changed earlier sequences and replaces counts without duplicate events", async () => {
    const updates = new EventUpdates();
    const before = Array.from({ length: 1_000 }, (_, index) => event(index + 1));
    updates.mark("workspace", "3");
    updates.mark("workspace", "3");
    updates.mark("workspace", "750");
    const fetchAfter = vi.fn<(after: number) => Promise<AgentEvent[]>>(async (after) =>
      after === 1_000 ? [event(1_001)] : [event(after + 1, 7)],
    );
    const result = await refreshEvents("workspace", before, fetchAfter, updates);
    expect(fetchAfter.mock.calls).toEqual([[1_000], [2], [749]]);
    expect(result).toHaveLength(1_001);
    expect(result[2]?.data.count).toBe(7);
    expect(result[749]?.data.count).toBe(7);
    expect(before[2]?.data.count).toBe(1);
    fetchAfter.mockClear();
    await refreshEvents("workspace", result, fetchAfter, updates);
    expect(fetchAfter.mock.calls).toEqual([[1_001]]);
  });

  it("keeps updates received during an in-flight fetch for the next refresh", async () => {
    const updates = new EventUpdates();
    updates.mark("workspace", 1);
    const pending = Promise.withResolvers<AgentEvent[]>();
    const fetchAfter = vi.fn<(after: number) => Promise<AgentEvent[]>>(() => pending.promise);
    const request = refreshEvents("workspace", [event(1), event(2)], fetchAfter, updates);
    updates.mark("workspace", 1);
    pending.resolve([event(1, 7)]);
    const result = await request;
    expect(result.map((entry) => entry.seq)).toEqual([1, 2]);
    expect([...updates.snapshot("workspace").keys()]).toEqual([1]);
  });

  it("retries a failed refresh without dropping new updates or mixing workspaces", async () => {
    const updates = new EventUpdates();
    updates.mark("workspace", 1);
    updates.mark("other", 9);
    const fetchAfter = vi.fn<(after: number) => Promise<AgentEvent[]>>(async () => {
      updates.mark("workspace", 2);
      throw new Error("disconnected");
    });
    await expect(refreshEvents("workspace", [event(1)], fetchAfter, updates)).rejects.toThrow("disconnected");
    expect([...updates.snapshot("workspace").keys()]).toEqual([1, 2]);
    expect([...updates.snapshot("other").keys()]).toEqual([9]);
  });

  it("retains changed sequences when a superseded query is cancelled", async () => {
    const updates = new EventUpdates();
    updates.mark("workspace", 1);
    const pending = Promise.withResolvers<AgentEvent[]>();
    const controller = new AbortController();
    const request = refreshEvents("workspace", [event(1), event(2)], () => pending.promise, updates, controller.signal);
    controller.abort();
    pending.resolve([event(1, 7)]);
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect([...updates.snapshot("workspace").keys()]).toEqual([1]);
  });
});
