import { classifyKnownHost, type AgentEvent } from "@veltic/shared";
import { describe, expect, it } from "vitest";
import { blockedHostname, groupBlockedEvents } from "./network-events.ts";

const event = (seq: number, host: string, reason = "not allowed", count = 1) =>
  ({
    createdAt: "2026-10-19T00:00:00.000Z",
    seq,
    kind: "system",
    text: `blocked: ${host}`,
    data: { egress: true, reason, count },
  }) as AgentEvent;

describe("blocked host receipts", () => {
  it("updates the first host receipt in place with total count and latest reason", () => {
    const first = event(1, "example.com");
    const input = [first, event(2, "other.example.com"), event(3, "example.com", "policy updated", 200)];
    const grouped = groupBlockedEvents(input);
    expect(grouped).toHaveLength(2);
    expect(grouped[0]).toMatchObject({ seq: 1, data: { count: 201, reason: "policy updated" } });
    expect(first.data.count).toBe(1);
  });

  it("keeps network errors separate without an Allow action", () => {
    const network = { ...event(2, "example.com"), data: { networkError: true, egress: false } };
    expect(blockedHostname(network)).toBeNull();
    expect(groupBlockedEvents([event(1, "example.com"), network])).toHaveLength(2);
  });

  it("retains a known host label when a later receipt has only a count", () => {
    const first = event(1, "sparrow.cloudflare.com");
    first.data = { ...first.data, knownHost: classifyKnownHost("sparrow.cloudflare.com") };
    expect(groupBlockedEvents([first, event(2, "sparrow.cloudflare.com")])[0]?.data).toMatchObject({
      count: 2,
      knownHost: { label: "Wrangler telemetry", category: "telemetry", safeToKeepBlocked: true },
    });
  });
});
