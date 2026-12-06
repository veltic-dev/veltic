import { mkdtemp, rm, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import {
  checkpointWorkspaceFiles,
  initializeWorkspaceRepository,
  publishedFile,
  publishedFileManifest,
  snapshotFiles,
} from "./hosted.ts";
import type { RepoRow } from "./common.ts";
import { BINARY_FILE_MAX_BYTES, encodeBinaryFile } from "@veltic/shared";
import { afterAll, beforeAll, expect, it } from "vitest";
import { commitFiles, git, gitCommand, initBare, initializePublished, publishedPath, readFiles } from "./storage.ts";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "veltic-git-storage-"));
  process.env.VELTIC_GIT_DIR = root;
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

it("preserves executable modes when selected files change and commits deterministically", async () => {
  const work = path.join(root, "work");
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "run.sh"), "echo before\n");
  await chmod(path.join(work, "run.sh"), 0o755);
  await gitCommand(["add", "run.sh"], { cwd: work });
  await gitCommand(
    ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Initial executable"],
    { cwd: work },
  );
  const dir = publishedPath("mode-test");
  await initBare(dir);
  await git(dir, "fetch", work, "HEAD:refs/heads/main");
  const base = await git(dir, "rev-parse", "refs/heads/main");
  const changes = { "run.sh": "echo after\n" };
  const one = await commitFiles(dir, base, changes, "Review");
  expect(await commitFiles(dir, base, changes, "Review")).toBe(one);
  expect(await git(dir, "ls-tree", one, "run.sh")).toMatch(/^100755 blob/);
  expect(await readFiles(dir, one)).toEqual(changes);
});

it("retains historical content without resurrecting deleted files in current main", async () => {
  const row = {
    id: "legacy-test",
    branch: "main",
    sha: "abc1234",
    files: { "now.txt": "current\n" },
    settings: { mainHistory: { def5678: { "removed.txt": "historical\n" } } },
  };
  const first = await initializePublished(row);
  const second = await initializePublished(row);
  expect(second).toEqual(first);
  expect(first.files).toEqual(row.files);
  expect(await readFiles(publishedPath(row.id), first.aliases.def5678!)).toEqual({ "removed.txt": "historical\n" });
});

it("preserves binary objects and executable modes when importing a workspace's text cache", async () => {
  const work = path.join(root, "cached-import");
  await gitCommand(["init", "--initial-branch=main", work]);
  await writeFile(path.join(work, "run.sh"), "echo before\n");
  await chmod(path.join(work, "run.sh"), 0o755);
  await writeFile(path.join(work, "logo.bin"), Buffer.from([0, 17, 42]));
  await gitCommand(["add", "-A"], { cwd: work });
  await gitCommand(["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Imported files"], {
    cwd: work,
  });
  const dir = publishedPath("cached-import");
  await initBare(dir);
  await git(dir, "fetch", work, "HEAD:refs/heads/main");
  const sha = await git(dir, "rev-parse", "HEAD");
  const files = await readFiles(dir, sha);
  const row: RepoRow = {
    id: "cached-import",
    accountId: "account",
    projectId: "project",
    slug: "cached-import",
    name: "Cached import",
    description: "",
    stack: "",
    branch: "main",
    sha,
    files,
    settings: {},
    github: null,
    sync: "none",
    ahead: 0,
    revision: 0,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  for (const changed of [false, true]) {
    const working = changed ? { "run.sh": "echo changed\n" } : files;
    const privateDir = await initializeWorkspaceRepository(row, {
      id: changed ? "changed-cache" : "unchanged-cache",
      body: { repos: [row.slug], baseSha: { [row.slug]: sha }, files: { [row.slug]: working } },
    });
    const head = await git(privateDir, "rev-parse", "refs/heads/work/main");
    expect(await gitCommand(["--git-dir", privateDir, "show", `${head}:logo.bin`])).toEqual(Buffer.from([0, 17, 42]));
    expect(await git(privateDir, "ls-tree", head, "run.sh")).toMatch(/^100755 blob/);
    expect(await readFiles(privateDir, head)).toEqual({ ...working, "logo.bin": encodeBinaryFile("ABEq") });
    expect(head === sha).toBe(!changed);
  }
});

it("stores encoded binary cache values as exact Git blobs and preserves them on round trips", async () => {
  const dir = publishedPath("binary-roundtrip");
  await initBare(dir);
  const bytes = Buffer.from([137, 80, 78, 71, 0, 255, 13, 10]);
  const encoded = encodeBinaryFile(bytes.toString("base64"));
  const first = await commitFiles(dir, null, { "icon.png": encoded }, "Binary snapshot");
  expect(await gitCommand(["--git-dir", dir, "show", `${first}:icon.png`])).toEqual(bytes);
  expect(await readFiles(dir, first)).toEqual({ "icon.png": encoded });
  const second = await commitFiles(dir, first, { "icon.png": null }, "Delete binary");
  expect(await readFiles(dir, second)).toEqual({});
});

it("reports omitted imported Git files above the cap instead of silently dropping them", async () => {
  const dir = publishedPath("oversize-binary");
  await initBare(dir);
  const bytes = Buffer.alloc(BINARY_FILE_MAX_BYTES + 1);
  const sha = await commitFiles(
    dir,
    null,
    { "oversize.bin": encodeBinaryFile(bytes.toString("base64")) },
    "Retain imported binary",
  );
  const warnings: Array<{ file: string; size: number; limit: number; reason: string }> = [];
  expect(await readFiles(dir, sha, (warning) => warnings.push(warning))).toEqual({});
  expect(warnings).toEqual([
    {
      file: "oversize.bin",
      size: bytes.length,
      limit: BINARY_FILE_MAX_BYTES,
      reason: expect.stringContaining("cannot be shared"),
    },
  ]);
  expect((await gitCommand(["--git-dir", dir, "show", `${sha}:oversize.bin`])).equals(bytes)).toBe(true);
});

it("keeps a media-heavy repository out of compatibility rows and reads selected blobs on demand", async () => {
  const bytes = Buffer.alloc(5 * 1024 * 1024, 42);
  const encoded = encodeBinaryFile(bytes.toString("base64"));
  const files = Object.fromEntries(
    Array.from({ length: 70 }, (_, index) => [`file-${index}.ts`, `export const value = ${index};\n`]),
  );
  const row = {
    id: "media-heavy",
    branch: "main",
    sha: "abc1234",
    files: { ...files, "first.png": encoded, "second.bin": encoded },
    settings: {},
  } as RepoRow;
  const disk = await initializePublished(row);
  expect(Buffer.byteLength(JSON.stringify(disk.files))).toBeLessThan(8_000);
  expect(disk.files).toEqual(files);
  const manifest = await publishedFileManifest(row);
  expect(Object.keys(manifest)).toHaveLength(72);
  expect(manifest["first.png"]).toMatchObject({ size: bytes.length, kind: "image", storage: "git" });
  expect(manifest["second.bin"]).toMatchObject({ size: bytes.length, kind: "binary" });
  expect(await publishedFile(row, disk.sha, "file-0.ts")).toBe(files["file-0.ts"]);
  expect(await publishedFile(row, disk.sha, "first.png")).toBe(encoded);
  expect(await publishedFile(row, disk.sha, "missing.txt")).toBeNull();
  const changed = encodeBinaryFile(Buffer.from([0, 255, 1]).toString("base64"));
  const retained = await checkpointWorkspaceFiles(row, "media-workspace", { "first.png": changed }, disk.sha);
  const dir = path.join(root, "private", "media-workspace", "media-heavy.git");
  expect(await git(dir, "rev-parse", "refs/heads/work/main")).toBe(disk.sha);
  expect(await git(dir, "rev-parse", `refs/veltic/checkpoints/${retained.sha}`)).toBe(retained.sha);
  const ref = "refs/reviews/media-selected";
  await git(dir, "update-ref", ref, retained.sha);
  const selected = await snapshotFiles(
    { repoId: row.id, workspaceId: "media-workspace", sha: retained.sha, base: disk.sha, ref },
    ["first.png", "file-0.ts"],
  );
  expect(selected.files).toEqual({ "first.png": changed, "file-0.ts": files["file-0.ts"] });
  expect(selected.base).toEqual({ "first.png": encoded, "file-0.ts": files["file-0.ts"] });
  expect(selected.files["second.bin"]).toBeUndefined();
  const controls = encodeBinaryFile(Buffer.from([3, 3, 3]).toString("base64"));
  const binaryOnly = await checkpointWorkspaceFiles(row, "media-workspace", { "control.bin": controls }, disk.sha);
  const { privateWorkspaceFile } = await import("./hosted.ts");
  expect(await privateWorkspaceFile(row, "media-workspace", "control.bin", binaryOnly.sha)).toBe(controls);
});
