import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { detectRepoConfiguration } from "@veltic/shared";
import { expect, it } from "vitest";

const execute = promisify(execFile);
it("collects linked-worktree ignore metadata without reading credential files or symlinks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-file-key-detection-"));
  try {
    const repository = path.join(root, "repo");
    const git = path.join(root, ".veltic/private.git");
    await mkdir(repository);
    await mkdir(path.join(git, "worktrees/repo"), { recursive: true });
    await mkdir(path.join(git, "info"));
    await writeFile(path.join(repository, ".git"), "gitdir: ../.veltic/private.git/worktrees/repo\n");
    await writeFile(path.join(git, "worktrees/repo/commondir"), "../..\n");
    await writeFile(path.join(git, "info/exclude"), "*-key.txt\n*.pem\ncredentials.json\n.dev.vars\n");
    await writeFile(
      path.join(repository, "server.mjs"),
      'const key = process.env.SERVICE_API_KEY || readFileSync("service-key.txt", "utf8");',
    );
    const hidden = "synthetic-value-that-must-not-enter-detection";
    for (const file of ["service-key.txt", "private.pem", "credentials.json", ".dev.vars"])
      await writeFile(path.join(repository, file), hidden);
    await symlink(path.join(repository, "service-key.txt"), path.join(repository, "leak.ts"));
    const script =
      'const {collectRepoConfiguration}=await import(process.argv[1]); process.stdout.write(JSON.stringify(await collectRepoConfiguration(process.argv[2], "repo")));';
    const { stdout } = await execute(process.execPath, [
      "--input-type=module",
      "-e",
      script,
      new URL("../agentd/configuration.mjs", import.meta.url).href,
      root,
    ]);
    expect(stdout).not.toContain(hidden);
    const files = JSON.parse(stdout) as Record<string, string>;
    expect(Object.keys(files)).toEqual(["server.mjs", ".git/info/exclude"]);
    expect(detectRepoConfiguration(files, { repository: "repo" }).secrets).toEqual([
      expect.objectContaining({ name: "SERVICE_API_KEY", delivery: { repo: "repo", path: "service-key.txt" } }),
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
