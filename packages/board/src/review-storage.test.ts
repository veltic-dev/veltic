import { encodeBinaryFile } from "@veltic/shared";
import { expect, it } from "vitest";
import { candidateOf, reviewFileDiff } from "./diff.ts";
import { configureBoardGit } from "./git.ts";
import { compactReviewChanges, hydrateReviewChanges, readBody } from "./reviews.ts";
import { feedbackWorkingChanges, workingOverlay } from "./sharing.ts";

it("retains binary and large selected contents only in immutable Git, preserving exact review reads", async () => {
  const binary = encodeBinaryFile(Buffer.alloc(5 * 1024 * 1024, 1).toString("base64"));
  const changes = [
    { repo: "repo", file: "photo.png", base: binary, content: binary, baseSha: "a".repeat(40) },
    { repo: "repo", file: "large.txt", base: "before", content: "x".repeat(256 * 1024 + 1), baseSha: "a".repeat(40) },
    { repo: "repo", file: "unchanged.txt", base: "same", content: "same", baseSha: "a".repeat(40) },
  ];
  const stored = compactReviewChanges(changes);
  expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThan(1_000);
  expect(stored[0]).toMatchObject({
    content: "",
    base: "",
    contentHash: expect.any(String),
    baseHash: expect.any(String),
  });
  expect(candidateOf(compactReviewChanges([{ ...changes[0]!, content: encodeBinaryFile("AA==") }]))).not.toBe(
    candidateOf([stored[0]!]),
  );
  const requests: string[][] = [];
  configureBoardGit({
    hydrate: async (_db, row) => row,
    resolveBase: (_row, sha) => sha,
    snapshot: async () => ({}),
    baseFiles: async () => ({}),
    files: async (_snapshot, paths) => {
      requests.push(paths ?? []);
      const selected = changes.filter((change) => paths?.includes(change.file));
      return {
        base: Object.fromEntries(selected.map((change) => [change.file, change.base])),
        files: Object.fromEntries(selected.map((change) => [change.file, change.content])),
      };
    },
  });
  const body = readBody({
    changes: stored,
    gitSnapshots: {
      repo: {
        repoId: "id",
        workspaceId: "private",
        sha: "b".repeat(40),
        base: "a".repeat(40),
        ref: "refs/reviews/selected",
      },
    },
  });
  const hydrated = await hydrateReviewChanges(body);
  expect(hydrated.map((change) => change.content)).toEqual(changes.map((change) => change.content));
  expect(candidateOf(hydrated)).toBe(candidateOf(stored));
  expect(requests).toEqual([["photo.png", "large.txt"]]);
});

it("bounds review diffs for large text instead of building a quadratic line matrix", () => {
  const diff = reviewFileDiff("before\n".repeat(50_000), "after\n".repeat(50_000), "generated.txt");
  expect(diff.rows).toEqual([
    { type: "ctx", old: null, new: null, text: "This text file is too large to display in a diff." },
  ]);
});

it("reads mixed feedback files from their sources and binds confirmation to current contents", async () => {
  const binary = encodeBinaryFile("AAEC");
  const changes = compactReviewChanges([
    { repo: "repo", file: "photo.png", base: "", content: binary, baseSha: "base" },
    { repo: "repo", file: "text.ts", base: "before", content: "reviewed", baseSha: "base" },
  ]);
  const working = await feedbackWorkingChanges(changes, async (_repo, file) =>
    file === "photo.png" ? binary : "working",
  );
  expect(working.map((change) => change.content)).toEqual([binary, "working"]);
  expect(working[0]!.contentHash).toBeUndefined();
  const edited = await feedbackWorkingChanges(changes, async (_repo, file) =>
    file === "photo.png" ? encodeBinaryFile("BAUG") : "working",
  );
  expect(candidateOf(edited)).not.toBe(candidateOf(working));
  const deleted = await feedbackWorkingChanges(changes, async () => null);
  expect(deleted.every((change) => change.deleted)).toBe(true);
  expect(candidateOf(deleted)).not.toBe(candidateOf(working));
});

it("retains private binary overlays while rebasing a sparse workspace and refuses mutable references", async () => {
  const binary = encodeBinaryFile("AQID");
  const revisions: Array<string | undefined> = [];
  configureBoardGit({
    hydrate: async (_db, row) => row,
    resolveBase: (_row, sha) => sha,
    snapshot: async () => ({}),
    baseFiles: async () => ({}),
    files: async () => ({ base: {}, files: {} }),
    workingFile: async (_row, _workspaceId, _file, revision) => {
      revisions.push(revision);
      return binary;
    },
  });
  const workspace = { id: "private-workspace" } as Parameters<typeof workingOverlay>[0];
  const heads = new Map([["repo", {}]]) as Parameters<typeof workingOverlay>[3];
  const body = {
    files: { repo: { "text.ts": "private inline edit" } },
    fileManifest: {
      repo: {
        "image.png": {
          size: 3,
          kind: "image" as const,
          hash: "blob",
          changed: true,
          storage: "git" as const,
          gitSha: "immutable",
        },
      },
    },
  };
  expect(await workingOverlay(workspace, body, "repo", heads)).toEqual({
    "text.ts": "private inline edit",
    "image.png": binary,
  });
  expect(revisions).toEqual(["immutable"]);
  await expect(
    workingOverlay(
      workspace,
      {
        ...body,
        fileManifest: { repo: { "image.png": { ...body.fileManifest.repo["image.png"], gitSha: undefined } } },
      },
      "repo",
      heads,
    ),
  ).rejects.toThrow("private Git checkpoint");
});
