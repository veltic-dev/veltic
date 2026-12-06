import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deleteProjectGit } from "./removal.ts";
import { publishedPath } from "./storage.ts";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), "veltic-git-removal-"));
  process.env.VELTIC_GIT_DIR = root;
});
afterAll(() => rm(root, { recursive: true, force: true }));

it("removes interrupted import staging for deleted repositories and preserves unrelated import data", async () => {
  const target = publishedPath("deleted-repo");
  const other = publishedPath("deleted-repo-other");
  await mkdir(path.dirname(target), { recursive: true });
  await mkdir(target);
  const interrupted = await mkdtemp(`${target}.import-`);
  const unrelated = await mkdtemp(`${other}.import-`);
  const similar = `${target}.import-unrelated-files`;
  await mkdir(similar);
  for (const dir of [target, interrupted, unrelated, similar])
    await writeFile(path.join(dir, "content"), "retained Git objects");

  await deleteProjectGit("account", ["deleted-repo"], [], []);
  await expect(readFile(path.join(target, "content"))).rejects.toMatchObject({ code: "ENOENT" });
  await expect(readFile(path.join(interrupted, "content"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(path.join(unrelated, "content"), "utf8")).toBe("retained Git objects");
  expect(await readFile(path.join(similar, "content"), "utf8")).toBe("retained Git objects");
  await deleteProjectGit("account", ["deleted-repo"], [], []);
});
