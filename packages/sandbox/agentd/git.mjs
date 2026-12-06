import { execFile } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
export function hostedGit(inside) {
  const command = async (dir, args) => {
    try {
      const result = await exec(
        "git",
        [
          "-c",
          "core.hooksPath=/dev/null",
          "-c",
          "user.name=Veltic agent",
          "-c",
          "user.email=agent@veltic.dev",
          ...args,
        ],
        {
          cwd: dir,
          env: {
            ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
            VELTIC_AGENTD_TOKEN: "",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_TERMINAL_PROMPT: "0",
          },
          timeout: 120_000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      return result.stdout.trim();
    } catch (error) {
      const message = typeof error.stderr === "string" ? error.stderr.trim() : "Git command failed";
      // oxlint-disable-next-line preserve-caught-error -- execFile errors include credential-bearing arguments
      throw new Error(message.replace(/vg_[A-Za-z0-9_-]+/g, "[redacted]"));
    }
  };
  const exists = (file) =>
    access(file).then(
      () => true,
      () => false,
    );
  // Writes committed files missing from the working tree, never replacing one that is there.
  const checkoutMissing = async (dir) => {
    const missing = (await command(dir, ["ls-files", "-z", "--deleted"])).split("\0").filter(Boolean);
    for (let start = 0; start < missing.length; start += 500)
      await command(dir, ["checkout-index", "--", ...missing.slice(start, start + 500)]);
  };
  const configure = async (dir, input) => {
    for (const [name, url] of [
      ["published", input.publishedUrl],
      ["origin", input.privateUrl],
    ]) {
      await command(dir, ["remote", "remove", name]).catch(() => undefined);
      await command(dir, ["remote", "add", name, url]);
    }
    await command(dir, [
      "config",
      `http.${new URL(input.publishedUrl).origin}/.extraHeader`,
      `Authorization: Bearer ${input.token}`,
    ]);
    await command(dir, ["config", "veltic.hosted", "true"]);
  };
  return {
    async setup(input) {
      const dir = inside(input.repo);
      if ((await command(dir, ["config", "--get", "veltic.hosted"]).catch(() => "")) === "true") {
        await configure(dir, input);
        if (!input.reset) return { ok: true };
        await command(dir, ["fetch", "--no-tags", "published", input.base]);
        await command(dir, ["checkout", "--force", "-B", "work/main", input.base]);
        await command(dir, ["reset", "--hard", input.base]);
        await command(dir, ["clean", "-fd"]);
        await command(dir, ["tag", "-f", "veltic-base", input.base]);
        await command(dir, ["push", "--force", "origin", "HEAD:refs/heads/work/main"]);
        return { ok: true };
      }
      const parent = path.dirname(dir);
      await mkdir(parent, { recursive: true });
      const temp = await mkdtemp(path.join(parent, ".veltic-clone-"));
      try {
        await command(parent, [
          "-c",
          `http.extraHeader=Authorization: Bearer ${input.token}`,
          "clone",
          "--no-checkout",
          "--origin",
          "published",
          input.publishedUrl,
          temp,
        ]);
        await configure(temp, input);
        await command(temp, ["fetch", "--no-tags", "origin", "refs/heads/work/main"]);
        const work = await command(temp, ["rev-parse", "FETCH_HEAD"]);
        await command(temp, ["checkout", "-B", "work/main", input.reset ? input.base : work]);
        await command(temp, ["tag", "-f", "veltic-base", input.base]);
        const retained = await exists(dir);
        if (retained) {
          // A new volume can already hold this folder before the clone, with only files Veltic
          // delivered (a secret's Git exclude, .env.local). It has no checkout to preserve, and
          // adopting its empty tree would commit every file as deleted.
          const checkout = await exists(path.join(dir, ".git", "HEAD"));
          const exclude = path.join(dir, ".git", "info", "exclude");
          const excluded = checkout ? null : await readFile(exclude, "utf8").catch(() => null);
          // Preserve existing files and the old Git database when adopting a retained sandbox.
          if (await exists(path.join(dir, ".git"))) {
            const backup = inside(`.veltic/git-backups/${input.repo}-${Date.now()}`);
            await mkdir(path.dirname(backup), { recursive: true });
            await rename(path.join(dir, ".git"), backup);
          }
          await cp(path.join(temp, ".git"), path.join(dir, ".git"), { recursive: true });
          if (excluded !== null) await writeFile(exclude, excluded, { mode: 0o600 });
          await command(dir, ["reset", "--mixed", input.reset ? input.base : work]);
          if (!checkout) await checkoutMissing(dir);
        } else await rename(temp, dir);
        if (input.reset) {
          await command(dir, ["reset", "--hard", input.base]);
          await command(dir, ["clean", "-fd"]);
          await command(dir, ["push", "--force", "origin", "HEAD:refs/heads/work/main"]);
        }
        return { ok: true, restored: (retained || work !== input.base) && !input.reset };
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    async sync(repo) {
      const dir = inside(repo);
      if ((await command(dir, ["config", "--get", "veltic.hosted"]).catch(() => "")) !== "true") return { ok: true };
      await command(dir, ["add", "-A"]);
      const dirty = await command(dir, ["status", "--porcelain"]);
      if (dirty) await command(dir, ["commit", "--no-verify", "-m", "Workspace checkpoint"]);
      await command(dir, ["push", "origin", "HEAD:refs/heads/work/main"]);
      return { ok: true };
    },
  };
}
