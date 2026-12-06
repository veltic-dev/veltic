import type { Agentd, ExecResult } from "@veltic/sandbox";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { cacheDependencies, dependencyCacheKey, restoreDependencies } from "./dependency-cache.ts";

const exec = promisify(execFile);
afterEach(() => vi.unstubAllEnvs());
it("reuses root and monorepo dependency artifacts only for the same owner, lockfile and install command", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-dependency-cache-"));
  vi.stubEnv("VELTIC_GIT_DIR", path.join(root, "control"));
  const work = path.join(root, "sandbox");
  const client: Pick<Agentd, "exec" | "writeFiles" | "readFile"> = {
    exec: async (command, options) => {
      try {
        const result = await exec("bash", ["-c", command], {
          cwd: path.join(work, options?.cwd ?? "."),
          timeout: options?.timeoutMs,
        });
        return { code: 0, ...result, timedOut: false };
      } catch {
        return { code: 1, stdout: "", stderr: "command failed", timedOut: false } satisfies ExecResult;
      }
    },
    writeFiles: async (files, options) => {
      for (const [name, contents] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(work, name)), { recursive: true });
        await writeFile(path.join(work, name), options?.base64 ? Buffer.from(contents, "base64") : contents);
      }
      return { ok: true };
    },
    readFile: async (name) => ({ content: null, base64: (await readFile(path.join(work, name))).toString("base64") }),
  };
  try {
    await mkdir(path.join(work, "repo/node_modules/root"), { recursive: true });
    await mkdir(path.join(work, "repo/apps/web/node_modules/child"), { recursive: true });
    await writeFile(path.join(work, "repo/node_modules/root/index.js"), "module.exports = 42");
    await writeFile(path.join(work, "repo/apps/web/node_modules/child/index.js"), "nested");
    const files = { "pnpm-lock.yaml": "lock", "apps/web/package.json": "{}" };
    const key = dependencyCacheKey(files, "pnpm install");
    await cacheDependencies(client, "repo", "account/owner/repo", key);
    await rm(path.join(work, "repo/node_modules"), { recursive: true });
    await rm(path.join(work, "repo/apps/web/node_modules"), { recursive: true });
    expect(await restoreDependencies(client, "repo", "account/other/repo", key)).toBe(false);
    expect(
      await restoreDependencies(
        client,
        "repo",
        "account/owner/repo",
        dependencyCacheKey({ ...files, "pnpm-lock.yaml": "changed" }, "pnpm install"),
      ),
    ).toBe(false);
    expect(await restoreDependencies(client, "repo", "account/owner/repo", key)).toBe(true);
    expect(await readFile(path.join(work, "repo/node_modules/root/index.js"), "utf8")).toContain("42");
    expect(await readFile(path.join(work, "repo/apps/web/node_modules/child/index.js"), "utf8")).toBe("nested");
    expect(dependencyCacheKey(files, "npm ci")).not.toBe(key);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
