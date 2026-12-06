import { savedAppSetup } from "@veltic/shared";
import type { Agentd } from "@veltic/sandbox";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { appSetupChecks, ensureAppSetupChecks } from "./app-checks.ts";

describe("agent app setup checks", () => {
  it("uses actual Node scripts including build and rejects placeholder scripts", () => {
    expect(
      appSetupChecks({
        "package.json": JSON.stringify({
          packageManager: "pnpm@10.29.3",
          scripts: { dev: "vite", typecheck: "tsc --noEmit", test: "echo 'No tests yet'", build: "vite build" },
        }),
      }),
    ).toEqual(["pnpm run typecheck", "pnpm run build"]);
    expect(
      appSetupChecks({
        "yarn.lock": "lock",
        "apps/web/package.json": JSON.stringify({ scripts: { test: "vitest run", lint: "eslint src" } }),
      }),
    ).toEqual(["cd 'apps/web' && yarn run lint", "cd 'apps/web' && yarn run test"]);
  });

  it("preserves explicit checks and fills empty or no-op check lists", async () => {
    expect(appSetupChecks({}, ["python3 -m pytest"])).toEqual(["python3 -m pytest"]);
    const exec = vi.fn<Agentd["exec"]>().mockResolvedValue({
      code: 0,
      timedOut: false,
      stderr: "",
      stdout: JSON.stringify({ "package.json": JSON.stringify({ scripts: { test: "node --test" } }) }),
    });
    const setup = savedAppSetup.parse({ checks: ["true", "echo 'All good'", "exit 0"] });
    expect((await ensureAppSetupChecks({ exec }, "app", setup)).checks).toEqual(["npm run test"]);
    expect(exec).toHaveBeenCalledWith(expect.stringContaining("node -e"), { cwd: "app", timeoutMs: 20_000 });
    exec.mockClear();
    expect((await ensureAppSetupChecks({ exec }, "app", { ...setup, checks: ["python3 -m pytest"] })).checks).toEqual([
      "python3 -m pytest",
    ]);
    expect(exec).not.toHaveBeenCalled();
  });

  it("checks the static entry file and exact expected title without shell interpolation", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "veltic-static-check-"));
    const title = "Builder's $(touch should-not-exist) `page`";
    const html = `<html><head><title>${title}</title></head></html>`;
    const [command] = appSetupChecks({ "index.html": html });
    const execute = promisify(execFile);
    try {
      await writeFile(path.join(dir, "index.html"), html);
      await expect(execute("/bin/sh", ["-c", command!], { cwd: dir })).resolves.toBeDefined();
      await writeFile(path.join(dir, "index.html"), `<html><title>Wrong</title><p>${title}</p></html>`);
      await expect(execute("/bin/sh", ["-c", command!], { cwd: dir })).rejects.toMatchObject({ code: 1 });
      await rm(path.join(dir, "index.html"));
      await expect(execute("/bin/sh", ["-c", command!], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses saving when no meaningful check can be inferred", async () => {
    expect(() => appSetupChecks({ "index.html": "<p>No title</p>" })).toThrow("at least one meaningful check");
    const exec = vi.fn<Agentd["exec"]>().mockResolvedValue({ code: 0, timedOut: false, stderr: "", stdout: "{}" });
    await expect(ensureAppSetupChecks({ exec }, "app", savedAppSetup.parse({}))).rejects.toThrow(
      "at least one meaningful check",
    );
    exec.mockResolvedValue({ code: 1, timedOut: false, stderr: "missing", stdout: "" });
    await expect(ensureAppSetupChecks({ exec }, "app", savedAppSetup.parse({}))).rejects.toThrow(
      "Could not inspect repository checks",
    );
  });
});
