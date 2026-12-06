import { mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { secureFlyApi } from "../agentd/isolation.mjs";

it("removes agent traversal permission from the Fly API directory before agent startup", async () => {
  const directory = await mkdtemp(join(tmpdir(), "veltic-fly-api-"));
  try {
    secureFlyApi(directory, process.getuid!());
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect(() => secureFlyApi(directory, process.getuid!() + 1)).toThrow("root-owned directory");
    await symlink(directory, join(directory, "link"));
    expect(() => secureFlyApi(join(directory, "link"), process.getuid!())).toThrow("root-owned directory");
    expect(() => secureFlyApi(join(directory, "missing"))).not.toThrow();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
