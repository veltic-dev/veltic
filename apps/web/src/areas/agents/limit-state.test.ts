import type { Workspace } from "@veltic/shared";
import { describe, expect, it } from "vitest";
import { limitBadge, limitLine, limitPause } from "./limit-state.ts";

const workspace = (status: Workspace["status"], body: Record<string, unknown>) =>
  ({ status, body }) as unknown as Pick<Workspace, "status" | "body">;

describe("limit pauses", () => {
  /* The self-hosted test, 2026-11-14: a $0.02 agent that had spent $0.0025 was refused its next
     call because $0.0193 had to be set aside with $0.0175 left, and the header said "Limit
     reached". */
  it("tells a reservation that did not fit apart from a spent limit", () => {
    const short = limitPause(
      workspace("paused", {
        pauseReason: "limit",
        usage: { model: 0.0025, compute: 0, limit: 0.02 },
        limitShortfall: { leftUsd: 0.0175, neededUsd: 0.0193 },
      }),
    );
    expect(short).toBe("shortfall");
    expect(limitBadge[short!]).toBe("Not enough left");
    expect(limitLine[short!]).not.toMatch(/limit reached/i);
    expect(limitLine[short!]).toMatch(/raise the limit/i);

    const spent = limitPause(workspace("paused", { pauseReason: "limit", usage: { model: 0.02, limit: 0.02 } }));
    expect(spent).toBe("reached");
    expect(limitLine[spent!]).toBe("Paused · spending limit reached, app processes keep running");
  });
  it("is not a limit pause once resumed or paused by the owner", () => {
    expect(limitPause(workspace("running", { limitShortfall: { leftUsd: 0, neededUsd: 1 } }))).toBeNull();
    expect(limitPause(workspace("paused", { pauseReason: "user" }))).toBeNull();
  });
});
