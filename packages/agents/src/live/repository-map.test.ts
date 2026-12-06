import { describe, expect, it } from "vitest";
import { mapRepositories } from "./repository-map.ts";

describe("mapping a workspace's repositories", () => {
  it("maps static mockups, detected app commands and explicit design and API relationships", () => {
    const [design, server, web] = mapRepositories([
      {
        slug: "design",
        files: {
          "mockups/index.html": "<title>Mockups</title>",
          "mockups/server.mjs": "const PORT = Number(process.env.PORT || 4001); createServer(handler).listen(PORT);",
          "docs/brief.md": "",
        },
      },
      {
        slug: "api",
        files: {
          "package.json": JSON.stringify({ name: "@siftly/api", scripts: { dev: "node server.mjs" } }),
          "server.mjs": "app.listen({port: 4000})",
        },
      },
      {
        slug: "siftly-web",
        files: {
          "package.json": JSON.stringify({
            scripts: { dev: "vite" },
            dependencies: { vite: "1", "@siftly/api": "workspace:*" },
          }),
          "pnpm-lock.yaml": "present",
          ".env.example": "API_BASE_URL=http://localhost:4000/api",
          "README.md": "Implements the mockups from ../design.",
        },
      },
    ]);
    expect(design).toMatchObject({
      kinds: ["app", "design/mockups", "docs"],
      staticDirectories: [{ dir: "mockups", entry: "mockups/index.html" }],
    });
    expect(server?.setup.processes[0]).toMatchObject({ command: "npm run dev", port: 4000 });
    expect(design?.serverEntries).toEqual([
      { file: "mockups/server.mjs", command: "node server.mjs", cwd: "mockups", port: 4001 },
    ]);
    expect(web?.setup.installCommand).toBe("pnpm install --frozen-lockfile");
    expect(web?.relationships).toEqual(
      expect.arrayContaining([
        { repo: "api", kind: "workspace", evidence: "package.json: @siftly/api" },
        { repo: "api", kind: "api", evidence: ".env.example: references this service's URL" },
        { repo: "design", kind: "design", evidence: "README.md: references the design repository" },
      ]),
    );
  });

  it("identifies libraries and infrastructure without inventing cross-repository relationships", () => {
    const [library, infra, docs] = mapRepositories([
      {
        slug: "shared",
        files: { "package.json": JSON.stringify({ name: "@siftly/shared", exports: "./src/index.js" }) },
      },
      { slug: "infra", files: { "main.tf": "resource demo" } },
      { slug: "notes", files: { "README.md": "Project notes" } },
    ]);
    expect(library?.kinds).toEqual(["library"]);
    expect(infra?.kinds).toEqual(["infrastructure"]);
    expect(docs?.kinds).toEqual(["docs"]);
    expect([library, infra, docs].flatMap((entry) => entry?.relationships ?? [])).toEqual([]);
  });

  it("finds static HTML without an index and respects saved app setup over detected suggestions", () => {
    const [mapped] = mapRepositories([
      { slug: "site", files: { "pages/demo.html": "", "pages/index.html": "", "other.html": "" } },
    ]);
    expect(mapped?.staticDirectories).toEqual([
      { dir: ".", entry: "other.html" },
      { dir: "pages", entry: "pages/index.html" },
    ]);
  });
});
