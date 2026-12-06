import { encodeBinaryFile } from "@veltic/shared";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { gitCredentialEnvironment, importFromGithub, pushToGithub } from "./live.ts";
import { git, gitCommand, publishedPath, readFileManifest, readFiles } from "./storage.ts";

let root: string;
const originalPath = process.env.PATH;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "veltic-github-local-"));
  process.env.VELTIC_GIT_DIR = path.join(root, "storage");
  const bin = path.join(root, "bin");
  await mkdir(bin);
  await writeFile(
    path.join(bin, "git"),
    '#!/bin/sh\nif [ "$1" = "clone" ]; then exec /usr/bin/git clone --quiet "$VELTIC_TEST_REMOTE" "$3"; fi\nexec /usr/bin/git "$@"\n',
  );
  await chmod(path.join(bin, "git"), 0o755);
  process.env.PATH = `${bin}${path.delimiter}${originalPath}`;
});
afterAll(async () => {
  process.env.PATH = originalPath;
  delete process.env.VELTIC_TEST_REMOTE;
  await rm(root, { recursive: true, force: true });
});

it("keeps files omitted by viewer limits on the remote while deleting genuinely removed published paths", async () => {
  const work = path.join(root, "work");
  const remote = path.join(root, "remote.git");
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "omitted.txt"), "published but outside viewer projection\n");
  await writeFile(path.join(work, "removed.txt"), "removed from published Git\n");
  await writeFile(path.join(work, "binary.bin"), Buffer.from([0, 1, 2]));
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Published"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  process.env.VELTIC_TEST_REMOTE = remote;
  const sha = await git(remote, "rev-parse", "HEAD");
  const result = await pushToGithub({
    remote: "test/project",
    files: {
      "new.txt": "new published text\n",
      "new.bin": encodeBinaryFile(Buffer.from([0, 255, 128, 1]).toString("base64")),
    },
    lastRemoteSha: sha,
    syncedPaths: ["omitted.txt", "removed.txt", "binary.bin"],
    publishedPaths: ["omitted.txt", "binary.bin", "new.txt", "new.bin"],
    message: "Sync published content",
  });
  expect(result.kind).toBe("pushed");
  expect(await git(remote, "show", "HEAD:omitted.txt")).toBe("published but outside viewer projection");
  expect(await gitCommand(["--git-dir", remote, "show", "HEAD:binary.bin"])).toEqual(Buffer.from([0, 1, 2]));
  await expect(git(remote, "show", "HEAD:removed.txt")).rejects.toThrow(/does not exist/);
  expect(await git(remote, "show", "HEAD:new.txt")).toBe("new published text");
  expect(await gitCommand(["--git-dir", remote, "show", "HEAD:new.bin"])).toEqual(Buffer.from([0, 255, 128, 1]));
});

it("imports real branch objects while refusing to read host files through repository symlinks", async () => {
  const work = path.join(root, "untrusted");
  const remote = path.join(root, "untrusted.git");
  const secret = path.join(root, "host-secret.txt");
  await writeFile(secret, "never import a control-plane secret\n");
  await gitCommand(["init", "--initial-branch=main", work]);
  await symlink(secret, path.join(work, "borrow.txt"));
  await writeFile(path.join(work, "README.md"), "actual repository content\n");
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Untrusted symlink"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  process.env.VELTIC_TEST_REMOTE = remote;
  const result = await importFromGithub("test/untrusted", "import-test");
  expect(result.commitCount).toBe(1);
  expect(result.files).toEqual({ "README.md": "actual repository content\n" });
  expect(result.skipped).toContain("borrow.txt");
  expect(await git(publishedPath("import-test"), "rev-parse", "HEAD")).toBe(result.sha);
  expect(await readFiles(publishedPath("import-test"), result.sha)).toEqual(result.files);
  process.env.VELTIC_TEST_REMOTE = path.join(root, "missing-remote.git");
  expect(await importFromGithub("test/untrusted", "import-test")).toEqual(result);
  await expect(importFromGithub("other/repository", "import-test")).rejects.toThrow("belongs to another repository");
});

it("preserves large lockfiles and every tracked object in hosted Git and published bundles", async () => {
  const { publishedBundle } = await import("./hosted.ts");
  const work = path.join(root, "monorepo");
  const remote = path.join(root, "monorepo.git");
  const lockfile = "# lockfile\n" + "a".repeat(444_000);
  await gitCommand(["init", "--initial-branch=main", work]);
  await mkdir(path.join(work, "dist"));
  await writeFile(path.join(work, "pnpm-lock.yaml"), lockfile);
  await writeFile(path.join(work, "dist", "retained.txt"), "tracked build output\n");
  await writeFile(path.join(work, "binary.bin"), Buffer.from([0, 255, 1]));
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Monorepo"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  process.env.VELTIC_TEST_REMOTE = remote;
  const imported = await importFromGithub("test/monorepo", "monorepo-import");
  expect(imported.files["pnpm-lock.yaml"]).toBeUndefined();
  expect(imported.skipped).toContain("pnpm-lock.yaml");
  expect((await readFiles(publishedPath("monorepo-import"), imported.sha))["pnpm-lock.yaml"]).toBe(lockfile);
  const bundlePath = path.join(root, "published.bundle");
  await writeFile(bundlePath, await publishedBundle("monorepo-import", imported.sha));
  const checkout = path.join(root, "bundle-checkout");
  await gitCommand(["clone", bundlePath, checkout]);
  expect(await gitCommand(["show", "HEAD:binary.bin"], { cwd: checkout })).toEqual(Buffer.from([0, 255, 1]));
  expect((await gitCommand(["show", "HEAD:dist/retained.txt"], { cwd: checkout })).toString()).toBe(
    "tracked build output\n",
  );
});

it("does not persist ambient GH_TOKEN during anonymous imports", async () => {
  const work = path.join(root, "fallback-work");
  const remote = path.join(root, "fallback.git");
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "README.md"), "legacy token import\n");
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Fallback"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  const previous = process.env.GH_TOKEN;
  process.env.GH_TOKEN = "fake-legacy-control-plane-token";
  process.env.VELTIC_TEST_REMOTE = remote;
  try {
    const result = await importFromGithub("legacy/fallback", "token-fallback");
    expect(result.files).toEqual({ "README.md": "legacy token import\n" });
    expect(await readFile(path.join(publishedPath("token-fallback"), "config"), "utf8")).not.toContain(
      process.env.GH_TOKEN,
    );
  } finally {
    if (previous === undefined) delete process.env.GH_TOKEN;
    else process.env.GH_TOKEN = previous;
  }
});

it("imports two 5 MiB binaries and 70 text files without inlining media in the repository projection", async () => {
  const work = path.join(root, "media-import");
  const remote = path.join(root, "media-import.git");
  const media = Buffer.alloc(5 * 1024 * 1024);
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "first.png"), media);
  await writeFile(path.join(work, "second.bin"), media);
  for (let index = 0; index < 70; index++)
    await writeFile(path.join(work, `file-${index}.ts`), `export const value = ${index};\n`);
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Media repository"], {
    cwd: work,
  });
  await gitCommand(["clone", "--bare", work, remote]);
  process.env.VELTIC_TEST_REMOTE = remote;
  const imported = await importFromGithub("test/media", "media-import");
  expect(Object.keys(imported.files)).toHaveLength(70);
  expect(Buffer.byteLength(JSON.stringify(imported.files))).toBeLessThan(8_000);
  expect(imported.skipped).toEqual(expect.arrayContaining(["first.png", "second.bin"]));
  const manifest = await readFileManifest(publishedPath("media-import"), imported.sha);
  expect(Object.keys(manifest)).toHaveLength(72);
  expect(manifest["first.png"]).toMatchObject({ size: media.length, kind: "image" });
  expect(
    (await gitCommand(["--git-dir", publishedPath("media-import"), "show", `${imported.sha}:second.bin`])).equals(
      media,
    ),
  ).toBe(true);
}, 30_000);

it("never passes ambient GitHub credentials or global helper configuration to git", () => {
  const saved = { ...process.env };
  try {
    process.env.GH_TOKEN = "operator-token";
    process.env.GITHUB_TOKEN = "other-token";
    process.env.GIT_ASKPASS = "/secret-helper";
    process.env.GIT_CONFIG_COUNT = "4";
    process.env.GIT_CONFIG_KEY_3 = "http.extraHeader";
    process.env.GIT_CONFIG_VALUE_3 = "secret";
    const anonymous = gitCredentialEnvironment();
    expect(anonymous.GH_TOKEN).toBeUndefined();
    expect(anonymous.GITHUB_TOKEN).toBeUndefined();
    expect(anonymous.GIT_ASKPASS).toBeUndefined();
    expect(anonymous.GIT_CONFIG_VALUE_3).toBeUndefined();
    expect(anonymous.GIT_CONFIG_NOSYSTEM).toBe("1");
    expect(anonymous.GIT_CONFIG_GLOBAL).toBe("/dev/null");
    expect(anonymous.GIT_CONFIG_VALUE_0).toBe("");
    const explicit = gitCredentialEnvironment({ token: "scoped", installationId: "1", githubRepositoryId: "2" });
    expect(explicit.GIT_CONFIG_VALUE_1).toContain(Buffer.from("x-access-token:scoped").toString("base64"));
    expect(explicit.GH_TOKEN).toBeUndefined();
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  }
});
