import { describe, expect, it } from "vitest";
import { idleDue } from "./idle.ts";

const minute = 60_000;
const now = 1_000 * minute;

describe("idleDue", () => {
  it("stops after the idle minutes since the last event", () => {
    expect(idleDue({ minutes: 60, lastEventAt: now - 61 * minute, activeAt: null, now })).toBe(true);
    expect(idleDue({ minutes: 60, lastEventAt: now - 59 * minute, activeAt: null, now })).toBe(false);
  });

  it("counts a fresh start, so a long-idle workspace doesn't stop again right after starting", () => {
    expect(idleDue({ minutes: 60, lastEventAt: now - 300 * minute, activeAt: now - minute, now })).toBe(false);
  });

  it("counts a page load through an app link that keeps the app running", () => {
    expect(
      idleDue({
        minutes: 60,
        lastEventAt: now - 300 * minute,
        activeAt: now - 300 * minute,
        visitedAt: now - 5 * minute,
        now,
      }),
    ).toBe(false);
    expect(
      idleDue({ minutes: 60, lastEventAt: now - 300 * minute, activeAt: null, visitedAt: now - 61 * minute, now }),
    ).toBe(true);
  });

  it("never stops a workspace kept running", () => {
    expect(idleDue({ minutes: null, lastEventAt: now - 10_000 * minute, activeAt: null, now })).toBe(false);
  });
});
