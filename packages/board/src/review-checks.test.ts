import { afterEach, expect, it, vi } from "vitest";
import { candidateOf } from "./diff.ts";
import { checksBlockedReason, checksMatchSnapshots, readBody } from "./reviews.ts";

afterEach(() => vi.unstubAllEnvs());
const changes = [{ repo: "repo", file: "selected.txt", base: "before", content: "after", baseSha: "b".repeat(40) }];
const candidate = candidateOf(changes);
const snapshot = {
  repoId: "repo-id",
  workspaceId: "private-workspace",
  sha: "a".repeat(40),
  base: "b".repeat(40),
  ref: "refs/reviews/review",
};
const body = () =>
  readBody({
    candidate,
    changes: changes.map((c) => ({ ...c })),
    gitSnapshots: { repo: snapshot },
    checkRuns: [
      {
        name: "test",
        status: "passed",
        result: "passed",
        candidate,
        mode: "live",
        snapshotShas: { repo: snapshot.sha },
      },
    ],
  });

it("accepts live results only for the exact immutable commit set", () => {
  expect(checksMatchSnapshots(body())).toBe(true);
  expect(checksBlockedReason(body())).toBe("");
  const moved = body();
  moved.gitSnapshots = { repo: { ...snapshot, sha: "c".repeat(40) } };
  expect(checksBlockedReason(moved)).toContain("outdated");
  const missing = body();
  missing.gitSnapshots = {};
  expect(checksMatchSnapshots(missing)).toBe(false);
  const injected = body();
  injected.checkRuns[0]!.snapshotShas = { repo: snapshot.sha, unrelated: "d".repeat(40) };
  expect(checksMatchSnapshots(injected)).toBe(false);
});

it("requires declared checks and keeps failed or running results out of merge eligibility", () => {
  const empty = body();
  empty.checkRuns = [];
  expect(checksBlockedReason(empty)).toContain("Required checks");
  for (const status of ["failed", "running", "pending"] as const) {
    const failed = body();
    failed.checkRuns[0]!.status = status;
    expect(checksBlockedReason(failed)).not.toBe("");
  }
  const changed = body();
  changed.changes[0] = { ...changed.changes[0]!, content: "another version" };
  expect(checksBlockedReason(changed)).toContain("outdated");
});

it("retains scripted mock results while refusing them for live merge gating", () => {
  vi.stubEnv("MODEL_MODE", "mock");
  const scripted = body();
  scripted.checkRuns = [{ name: "demo", status: "passed", result: "passed", candidate, output: "scripted" }];
  expect(checksBlockedReason(scripted)).toBe("");
  vi.stubEnv("MODEL_MODE", "live");
  expect(checksBlockedReason(scripted)).toContain("outdated");
});

it("reads old undeclared-check errors as setup needed while keeping merge blocked", () => {
  const legacy = body();
  legacy.checkRuns = [
    {
      name: "Review runner",
      status: "failed",
      result: "failed",
      candidate,
      mode: "live",
      snapshotShas: { repo: snapshot.sha },
      output: "No review checks are declared. Add package.json scripts or app setup checks.",
    },
  ];
  const current = readBody(legacy);
  expect(current.checkRuns).toEqual([
    expect.objectContaining({ declarationMissing: true, repoId: snapshot.repoId, status: "pending" }),
  ]);
  expect(checksBlockedReason(current)).toContain("Required checks must pass");
});
