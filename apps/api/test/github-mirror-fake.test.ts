import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { command } from "./github-mirror-fake.ts";

it("retains successful output when Git closes stdin before an oversized body is written", async () => {
  const result = await command(["--version"], Buffer.alloc(4 * 1024 * 1024));
  expect(result.toString()).toMatch(/^git version /);
});

it("preserves nonzero Git failures when the child also closes stdin early", async () => {
  await expect(command(["veltic-unknown-command"], Buffer.alloc(4 * 1024 * 1024))).rejects.toThrow("not a git command");
});

it("preserves receive-pack protocol failures", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-fake-git-protocol-"));
  try {
    await command(["init", "--bare", root]);
    await expect(command(["receive-pack", "--stateless-rpc", root], Buffer.from("zzzz"))).rejects.toThrow(
      "protocol error",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
