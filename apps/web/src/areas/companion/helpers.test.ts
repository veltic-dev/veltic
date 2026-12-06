import { describe, expect, it } from "vitest";
import type { CompanionNeed, Workspace } from "@veltic/shared";
import {
  agentGroup,
  budgetPercent,
  groupAgents,
  readHidden,
  sortNeeds,
  spendLabel,
  previewSandbox,
} from "./helpers.ts";

describe("phone presentation", () => {
  it("allows preview app storage only on an origin separate from the control plane", () => {
    expect(previewSandbox("https://workspace.preview.test/app", "https://veltic.test")).toContain("allow-same-origin");
    expect(previewSandbox("/preview-app", "https://veltic.test")).not.toContain("allow-same-origin");
    expect(previewSandbox("https://workspace.preview.test/app", "https://veltic.test")).not.toContain(
      "allow-top-navigation",
    );
  });
  it("puts decisions in question, failure, limit, review order without changing the source", () => {
    const needs = ["review", "limit", "failure", "question", "question"].map((kind, index) => ({
      kind,
      text: String(index),
    })) as CompanionNeed[];
    expect(sortNeeds(needs).map((need) => need.text)).toEqual(["3", "4", "2", "1", "0"]);
    expect(needs[0]?.kind).toBe("review");
  });
  it("groups every lifecycle state without dropping paused or failed work", () => {
    const statuses: Workspace["status"][] = ["stopped", "waiting", "running", "starting", "paused", "done", "failed"];
    const groups = groupAgents(statuses.map((status) => ({ status })) as Workspace[]);
    expect(groups.map((group) => [group.name, group.agents.length])).toEqual([
      ["Running", 2],
      ["Waiting for you", 1],
      ["Stopped", 4],
    ]);
    expect(agentGroup("starting")).toBe("Running");
  });
  it("bounds the meter and formats exact money without hiding overspend", () => {
    expect(budgetPercent(12, 10)).toBe(100);
    expect(budgetPercent(-1, 10)).toBe(0);
    expect(budgetPercent(1, 0)).toBe(0);
    expect(budgetPercent(2, 10)).toBe(20);
    expect(spendLabel(12, 10)).toBe("$12.00 of $10");
    expect(spendLabel(0.0025, 0.02)).toBe("$0.0025 of $0.02");
  });
  it("keeps Needs you visible and ignores malformed or obsolete saved layout", () => {
    expect(readHidden('["ask","needs","working",4]')).toEqual(["ask", "working"]);
    expect(readHidden("{}")).toEqual([]);
    expect(readHidden("broken")).toEqual([]);
    expect(readHidden(null)).toEqual([]);
  });
});
