import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { signIn } from "./helpers.ts";

/* Cloning published main with Git from the repository screen: a one-hour, read-only credential
   issued through one of your own agents, used by a real git client through the app's own
   origin. The command carries no secret; Git asks for it as the password (askpass here). Without
   askpass or a credential helper an unauthenticated request fails, never prompts. */
const { GIT_ASKPASS: _git, SSH_ASKPASS: _ssh, ...inherited } = process.env;
const env = { ...inherited, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1" };
const run = (args: string[], cwd?: string, extra: Record<string, string> = {}) =>
  execFileSync("git", ["-c", "credential.helper=", ...args], {
    cwd,
    env: { ...env, ...extra },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

async function repoId(page: Page, project: string, slug: string) {
  return page.evaluate(
    async ({ project, slug }) => {
      const projects = await (await fetch("/v1/projects")).json();
      const id = projects.find((p: { slug: string }) => p.slug === project).id;
      const repos = await (await fetch(`/v1/projects/${id}/repositories`)).json();
      return repos.find((r: { slug: string }) => r.slug === slug).id as string;
    },
    { project, slug },
  );
}

test("Clone gives a working read-only git clone command for published main", async ({ page }) => {
  await signIn(page, "Pawel");
  await page.goto(`/repositories/${await repoId(page, "lumen", "lumen-web")}`);
  await page.getByRole("button", { name: "Clone", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Clone lumen-web" });
  await expect(dialog).toContainText("pushing to it is refused");
  await dialog.getByRole("button", { name: "Create a one-hour credential" }).click();
  const codes = dialog.locator(".copy-code code");
  await expect(codes).toHaveCount(2);
  const command = (await codes.nth(0).textContent())!;
  const credential = (await codes.nth(1).textContent())!;
  expect(credential).toMatch(/^vgc_[\w-]+$/);
  expect(command).not.toContain(credential);
  const match = /^git clone (\S+) lumen-web$/.exec(command);
  expect(match, command).not.toBeNull();
  const url = match![1]!;
  const origin = new URL(page.url()).origin;
  expect(url).toBe(`${origin.replace("://", "://veltic@")}/git/${url.split("/git/")[1]}`);

  const dir = mkdtempSync(path.join(tmpdir(), "veltic-clone-"));
  try {
    const askpass = path.join(dir, "askpass.sh");
    writeFileSync(askpass, '#!/bin/sh\nprintf "%s\\n" "$VELTIC_CLONE_CREDENTIAL"\n');
    chmodSync(askpass, 0o755);
    const asks = { GIT_ASKPASS: askpass, VELTIC_CLONE_CREDENTIAL: credential };
    run(["clone", url, "lumen-web"], dir, asks);
    const repo = path.join(dir, "lumen-web");
    expect(existsSync(path.join(repo, "AGENTS.md"))).toBe(true);
    run(["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--allow-empty", "-m", "x"]);
    expect(() => run(["-C", repo, "push", "origin", "HEAD:main"], undefined, asks)).toThrow(
      /403|rejected|denied|failed/i,
    );
    expect(() => run(["ls-remote", url])).toThrow(/401|Authentication|could not read/i);
    await dialog.getByRole("button", { name: "Revoke clone credentials" }).click();
    await expect(dialog.getByRole("button", { name: "Create a one-hour credential" })).toBeVisible();
    expect(() => run(["ls-remote", url], undefined, asks)).toThrow(/.+/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
