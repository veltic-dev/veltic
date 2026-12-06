import { describe, expect, it } from "vitest";
import { repoOutline } from "./outline.ts";

describe("repoOutline", () => {
  it("lists every file of a small repository with its length and scripts", () => {
    const outline = repoOutline(["app"], {
      app: {
        "README.md": "# App\n\nHello",
        "package.json": JSON.stringify({ scripts: { dev: "vite", test: "vitest" } }),
      },
    });
    expect(outline).toContain("/workspace/app: 2 files tracked");
    expect(outline).toContain("README.md (3 lines)");
    expect(outline).toContain("package.json scripts: dev (vite); test (vitest)");
  });

  it("summarises a large repository by folder", () => {
    const files = Object.fromEntries(
      Array.from({ length: 90 }, (_, i) => [`src/components/c${i}.tsx`, "x"]).concat([["README.md", "# r"]]),
    );
    const outline = repoOutline(["big"], { big: files });
    expect(outline).toContain("src/components/ (90 files)");
    expect(outline).toContain("  README.md");
    expect(outline).not.toContain("c42.tsx");
  });

  it("says when a repository is empty", () => {
    expect(repoOutline(["new"], {})).toBe("/workspace/new: empty");
  });
});
