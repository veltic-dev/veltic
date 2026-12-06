import { describe, expect, it } from "vitest";
import {
  agentDefaults,
  automationInput,
  contracts,
  newProjectShape,
  npFirstTaskTitle,
  npGuessIcon,
  roleInput,
  spendingLimit,
  startAgentInput,
} from "./index.ts";

const workspaceId = "f87d6354-20c7-4d1a-a520-61fe35cc7ef5";
const versioned = { workspaceId, expectedRevision: 0, idempotencyKey: "companion-custom-limit" };

describe("custom spending limits", () => {
  const schemas = [
    spendingLimit,
    agentDefaults.shape.limit,
    roleInput.shape.limit,
    startAgentInput.shape.limit,
    newProjectShape.limit,
  ];

  it.each([0.01, 7.25, 32.75, 1000])("accepts $%s across agent and project defaults", (limit) => {
    for (const schema of schemas) expect(schema.safeParse(limit).success).toBe(true);
    expect(contracts.setLimit.input.safeParse({ ...versioned, limit }).success).toBe(true);
    expect(contracts.updateAgentSettings.input.safeParse({ ...versioned, patch: { limit } }).success).toBe(true);
  });

  it.each([0, -1, 1000.01, Infinity, NaN])("rejects invalid amount %s across the same contracts", (limit) => {
    for (const schema of schemas) expect(schema.safeParse(limit).success).toBe(false);
    expect(contracts.setLimit.input.safeParse({ ...versioned, limit }).success).toBe(false);
    expect(contracts.updateAgentSettings.input.safeParse({ ...versioned, patch: { limit } }).success).toBe(false);
  });

  it("keeps automation inputs within their existing server bounds", () => {
    expect(automationInput.shape.perRun.safeParse(7.25).success).toBe(true);
    expect(automationInput.shape.perRun.safeParse(100).success).toBe(true);
    expect(automationInput.shape.perRun.safeParse(100.01).success).toBe(false);
    expect(automationInput.shape.cap.safeParse(125.5).success).toBe(true);
    expect(automationInput.shape.cap.safeParse(10000).success).toBe(true);
    expect(automationInput.shape.cap.safeParse(10000.01).success).toBe(false);
    expect(automationInput.shape.perRun.safeParse(0).success).toBe(false);
    expect(automationInput.shape.cap.safeParse(0).success).toBe(false);
  });
});

describe("new project brief summaries", () => {
  it("uses the first sentence or line as a compact task title", () => {
    expect(npFirstTaskTitle("  Build an iPhone companion. Keep the full implementation brief.  ")).toBe(
      "Build an iPhone companion.",
    );
    expect(npFirstTaskTitle("Build an iPhone companion\nAdd workspace switching and notifications.")).toBe(
      "Build an iPhone companion",
    );
    expect(npFirstTaskTitle(" ")).toBe("First steps");
  });

  it("bounds both long sentences and unbroken strings to 80 characters", () => {
    for (const brief of [
      "Build a companion app with project switching, private conversations and native previews ".repeat(5),
      "A".repeat(150),
    ]) {
      const title = npFirstTaskTitle(brief);
      expect(title.length).toBeLessThanOrEqual(80);
      expect(title.endsWith("…")).toBe(true);
      expect(brief.startsWith(title.slice(0, -1))).toBe(true);
    }
  });

  it.each([
    ["A booking page for a yoga studio.", "🧘"],
    ["A recipe app for home cooks.", "🍳"],
    ["A shop for handmade furniture.", "🛒"],
  ])("chooses an icon from the project's domain: %s", (brief, icon) => {
    expect(npGuessIcon(brief)).toBe(icon);
  });

  it("uses the default glyph for an unknown domain and ignores later implementation instructions", () => {
    expect(npGuessIcon("An iPhone companion for builders. Read the repository, run tests and report results.")).toBe(
      "",
    );
    expect(npGuessIcon("A workspace companion for builders. Build previews and run tests.")).toBe("");
    expect(npGuessIcon("A Swift iPhone companion for multiple projects.\nRead all project files.")).toBe("");
  });
});

// Truncation must not split a Unicode surrogate pair before persistence.
it("keeps a task title well-formed when an emoji crosses its length boundary", () => {
  const title = npFirstTaskTitle("A".repeat(78) + "🚀" + "B".repeat(20));
  expect(title.length).toBeLessThanOrEqual(80);
  expect(title.isWellFormed()).toBe(true);
});
