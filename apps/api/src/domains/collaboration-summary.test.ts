import { describe, expect, it } from "vitest";
import { relativeSummaryText, safeSummary, summaryForViewer } from "./collaboration-summary.ts";

const content = {
  plan: ["Update /Users/builder/Developer/workspaces/123/companion/App.swift"],
  commands: ["cd /Users/builder/workspaces/123/companion && xcodebuild test", "cat /tmp/scratch.txt"],
  checks: [{ name: "Tests in /Users/builder/companion/Tests", status: "passed" as const }],
  decisions: ["Keep the main screen"],
  cost: { model: 0.5, compute: 0.1, total: 0.6 },
};

describe("published run summary privacy", () => {
  it("makes known checkout paths repository-relative and omits unrelated device paths", () => {
    const safe = safeSummary(content, ["companion"]);
    expect(safe.plan).toEqual(["Update App.swift"]);
    expect(safe.commands).toEqual(["cd . && xcodebuild test", "cat [local path]"]);
    expect(safe.checks[0]?.name).toBe("Tests in Tests");
    expect(JSON.stringify(safe)).not.toContain("/Users/");
    expect(relativeSummaryText("See https://example.com/docs", [])).toBe("See https://example.com/docs");
    for (const path of [
      "cwd:/Users/builder/companion/src",
      "file:///Users/builder/companion/src",
      "clang -I/Users/builder/companion/src",
      "C:/Users/builder/companion/src",
    ])
      expect(relativeSummaryText(path, ["companion"])).not.toMatch(/Users|builder/);
    expect(relativeSummaryText("cat src/thing.ts", [])).toBe("cat src/thing.ts");
  });
  it("keeps spend private by default, including legacy summaries", () => {
    expect(summaryForViewer(content, true).cost).toEqual(content.cost);
    expect(summaryForViewer(content, false).cost).toBeNull();
    expect(summaryForViewer({ ...content, includeCost: true }, false).cost).toEqual(content.cost);
    expect(JSON.stringify(summaryForViewer(content, false))).not.toContain("/Users/");
  });
});
