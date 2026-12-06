import { expect, it } from "vitest";
import { detectedStack } from "./stack.ts";

it("labels imported monorepos from all manifests and config files", () => {
  expect(
    detectedStack({
      "package.json": JSON.stringify({ devDependencies: { turbo: "2" } }),
      "pnpm-lock.yaml": "lockfileVersion: 9",
      "apps/web/package.json": JSON.stringify({ dependencies: { next: "16", react: "19" } }),
      "apps/api/package.json": JSON.stringify({ dependencies: { fastify: "5", postgres: "3" } }),
    }),
  ).toBe("Next.js · React · Fastify · Postgres · pnpm · Turborepo");
});

it("does not invent React, Fastify or Postgres for a Node repository", () => {
  expect(detectedStack({ "package.json": '{"scripts":{"start":"node server.mjs"}}' })).toBe("Node.js");
  expect(detectedStack({ "package.json": "invalid", "index.html": "<main>Hello</main>" })).toBe("HTML");
  expect(detectedStack({ "README.md": "Undetected source" })).toBe("Repository");
});
