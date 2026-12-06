import { describe, expect, it } from "vitest";
import mockup from "../../db/src/seed/mockup.json" with { type: "json" };
import { candidateOf, diffStats, lineDiff } from "./diff.ts";

describe("line diff", () => {
  it("keeps unchanged lines as context and numbers both sides", () => {
    const rows = lineDiff("a\nb\nc", "a\nB\nc\nd");
    expect(rows.map((r) => [r.type, r.old, r.new, r.text])).toEqual([
      ["ctx", 1, 1, "a"],
      ["del", 2, null, "b"],
      ["add", null, 2, "B"],
      ["ctx", 3, 3, "c"],
      ["add", null, 4, "d"],
    ]);
    expect(diffStats(rows)).toEqual({ added: 2, removed: 1 });
  });

  it("treats an empty side as no lines", () => {
    expect(lineDiff("", "")).toEqual([]);
    expect(diffStats(lineDiff("", "x\ny"))).toEqual({ added: 2, removed: 0 });
  });
});

describe("candidate", () => {
  it("matches the mockups' identifier for the seeded snapshot, whatever the file order", () => {
    const changes = mockup.seed.sharedChanges[0]!.changes;
    expect(candidateOf(changes)).toBe("s5e42d0d4");
    expect(candidateOf([...changes].reverse())).toBe("s5e42d0d4");
  });

  it("changes when content or base changes", () => {
    const [first] = mockup.seed.sharedChanges[0]!.changes;
    expect(candidateOf([{ ...first!, content: `${first!.content}\n` }])).not.toBe(candidateOf([first!]));
    expect(candidateOf([{ ...first!, baseSha: "0000000" }])).not.toBe(candidateOf([first!]));
  });
});
