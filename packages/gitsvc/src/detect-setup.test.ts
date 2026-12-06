import { expect, it } from "vitest";
import { detectAppSetup } from "./detect-setup.ts";

it("detects pnpm monorepo app commands and keeps declared ports", () => {
  const pkg = (dev: string) => JSON.stringify({ scripts: { dev }, dependencies: { next: "16" } });
  const result = detectAppSetup({
    "package.json": JSON.stringify({
      packageManager: "pnpm@10",
      scripts: { dev: "turbo dev", typecheck: "turbo typecheck", lint: "turbo lint", test: "turbo test" },
    }),
    "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - examples/*",
    "pnpm-lock.yaml": "a".repeat(444000),
    "apps/web/package.json": pkg("next dev -p 12000"),
    "apps/admin/package.json": pkg("next dev --port 12001"),
    "examples/web/package.json": pkg("next dev --port 12002"),
  });
  expect(result.installCommand).toBe("pnpm install --frozen-lockfile");
  expect(result.checks).toEqual(["pnpm run typecheck", "pnpm run lint", "pnpm run test"]);
  expect(result.processes.map((p) => [p.cwd, p.port])).toEqual([
    ["apps/admin", 12001],
    ["apps/web", 12000],
    ["examples/web", 12002],
  ]);
  expect(new Set(result.processes.map((p) => p.name)).size).toBe(3);
  expect(result.envFile).toBe(".env.local");
});
it("reads Vite config, Procfile and container hints without inventing secrets", () => {
  expect(
    detectAppSetup({
      "package.json": '{"scripts":{"dev":"vite"}}',
      "vite.config.ts": "export default {server:{port:8888}}",
    }).processes[0]?.port,
  ).toBe(8888);
  expect(detectAppSetup({ Procfile: "web: node server.mjs\nworker: node worker.mjs" }).processes).toHaveLength(2);
  expect(detectAppSetup({ Dockerfile: "FROM node:24\nEXPOSE 8080" }).processes[0]?.port).toBe(8080);
});

it("uses README and entry-file port hints and tolerates malformed manifests", () => {
  expect(
    detectAppSetup({ "README.md": "Run:\nnode server.mjs\nOpen http://localhost:6789" }).processes[0],
  ).toMatchObject({ command: "node server.mjs", port: 6789 });
  expect(
    detectAppSetup({
      "package.json": '{"scripts":{"start":"node server.mjs"}}',
      "server.mjs": "const port = process.env.PORT || 6788",
    }).processes[0]?.port,
  ).toBe(6788);
  expect(detectAppSetup({ "package.json": "null" }).processes).toEqual([]);
  expect(detectAppSetup({ "package.json": '{"packageManager":123,"scripts":{"dev":12}}' }).processes).toEqual([]);
});
