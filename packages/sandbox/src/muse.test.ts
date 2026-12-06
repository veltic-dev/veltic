import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it } from "vitest";

const run = promisify(execFile);
const wrapper = new URL("../../../images/sandbox/muse", import.meta.url).pathname;
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "veltic-muse-"));
  directories.push(home);
  const installation = path.join(home, "data/muse/launcher");
  await mkdir(installation, { recursive: true });
  await writeFile(
    path.join(installation, "muse"),
    [
      "#!/bin/sh",
      "set -eu",
      'printf "%s|%s|%s|%s\\n" "${MUSE_LAUNCHER_INSTALL:-0}" "${MUSE_NO_AUTO_UPDATE:-0}" "${MUSE_LOGIN:-0}" "$*" >> "$HOME/calls"',
      'if [ "${MUSE_LAUNCHER_INSTALL:-0}" = 1 ]; then',
      '  printf "%s\\n" "test-version" > "$(dirname "$0")/.muse-version"',
      "fi",
    ].join("\n"),
    { mode: 0o755 },
  );
  const env = { PATH: process.env.PATH, HOME: home, XDG_DATA_HOME: path.join(home, "data"), MUSE_LOGIN: "1" };
  return { home, installation, env };
}

it("bootstraps Muse once on the private volume and freezes updates on later invocations", async () => {
  const { home, env } = await fixture();
  await run("sh", [wrapper, "login"], { env });
  await run("sh", [wrapper, "exec", "--json"], { env: { ...env, MUSE_LOGIN: "0" } });
  expect((await readFile(path.join(home, "calls"), "utf8")).trim().split("\n")).toEqual([
    "1|0|1|",
    "0|1|1|login",
    "0|1|0|exec --json",
  ]);
});

it("does not download or ask for login during launcher-only capability discovery", async () => {
  const { home, installation, env } = await fixture();
  await expect(run("sh", [wrapper, "--version"], { env: { ...env, MUSE_NO_AUTO_UPDATE: "1" } })).rejects.toMatchObject({
    code: 1,
    stderr: expect.stringContaining("binary is not installed"),
  });
  await expect(readFile(path.join(home, "calls"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(path.join(installation, ".muse-version"))).rejects.toMatchObject({ code: "ENOENT" });
});
