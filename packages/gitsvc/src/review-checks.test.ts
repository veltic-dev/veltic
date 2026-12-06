import type { Executor } from "@veltic/db";
import { Agentd, sandboxDriver, type ExecResult, type SandboxDriver } from "@veltic/sandbox";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  reviewBundle,
  reviewCheckPlan,
  REVIEW_CHECK_LIMITS,
  runLiveReviewChecks,
  stopProjectReviewChecks,
  type ReviewCheckDependencies,
} from "./review-checks.ts";
import { commitFiles, ensurePrivate, git, gitCommand, initializePublished, privatePath } from "./storage.ts";

afterEach(() => vi.unstubAllEnvs());
const sha = "a".repeat(40);
const input = {
  accountId: "account",
  projectId: "project",
  ownerUserId: "owner",
  candidate: "candidate",
  snapshots: {
    repo: {
      repoId: "repo-id",
      workspaceId: "private-workspace",
      sha,
      base: "b".repeat(40),
      ref: "refs/reviews/review-id",
    },
  },
};
const ok: ExecResult = { code: 0, stdout: "ok\n", stderr: "", timedOut: false };
function fixture() {
  const ref = { driver: "test", externalId: "check-compute", url: "http://unused", headers: {} };
  const driver = {
    name: "test",
    create: vi.fn<SandboxDriver["create"]>(async () => ref),
    start: vi.fn<SandboxDriver["start"]>(async () => ref),
    stop: vi.fn<SandboxDriver["stop"]>(async () => undefined),
    destroy: vi.fn<SandboxDriver["destroy"]>(async () => undefined),
    status: vi.fn<SandboxDriver["status"]>(async () => "running"),
  } satisfies SandboxDriver;
  const client = {
    ready: vi.fn<Agentd["ready"]>(async () => undefined),
    writeFiles: vi.fn<Agentd["writeFiles"]>(async () => ({ ok: true as const })),
    readFile: vi.fn<Agentd["readFile"]>(async (file) => ({
      content: file.endsWith("package.json")
        ? JSON.stringify({ scripts: { test: "node check.mjs", build: "node build.mjs" } })
        : null,
    })),
    exec: vi.fn<Agentd["exec"]>(async () => ok),
  };
  const deps: ReviewCheckDependencies = {
    driver,
    client: () => client,
    bundle: vi.fn<typeof reviewBundle>(async () => Buffer.from("selected snapshot")),
    commands: async () => [],
    now: Date.now,
  };
  return { deps, driver, client, run: () => runLiveReviewChecks({} as Executor, input, deps) };
}

it("interrupts a project's pending check call and destroys its compute before deletion", async () => {
  const f = fixture();
  f.client.ready.mockImplementation(() => new Promise<void>(() => undefined));
  const running = f.run();
  await vi.waitFor(() => expect(f.client.ready).toHaveBeenCalledOnce());
  await stopProjectReviewChecks(input.accountId, input.projectId);
  expect(await running).toContainEqual(expect.objectContaining({ name: "Review runner", result: "failed" }));
  expect(f.driver.destroy).toHaveBeenCalledOnce();
});

it("discovers declared scripts in a stable order and installs only from committed lockfiles", () => {
  const pkg = JSON.stringify({
    scripts: { build: "build", test: "test", start: "start", typecheck: "tsc", lint: "lint" },
    dependencies: { example: "1.0.0" },
  });
  expect(reviewCheckPlan({ "package.json": pkg, "pnpm-lock.yaml": "lock" })).toEqual({
    commands: ["typecheck", "lint", "test"].map((name) => ({ name, command: `pnpm run ${name}` })),
    install: "pnpm install --frozen-lockfile",
  });
  expect(reviewCheckPlan({ "package.json": pkg, "package-lock.json": "lock" }).install).toContain("npm ci");
  expect(() => reviewCheckPlan({ "package.json": pkg })).toThrow(/lockfile/);
  expect(reviewCheckPlan({ "package.json": "{}" })).toEqual({ commands: [], install: null });
  expect(reviewCheckPlan({}, ["cargo test"])).toEqual({
    commands: [{ name: "Configured check 1", command: "cargo test" }],
    install: null,
  });
  expect(() => reviewCheckPlan({}, [""])).toThrow(/.+/);
});

it("exports only the immutable selected snapshot closure, preserving its exact commit and excluding private work", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "veltic-review-check-git-"));
  vi.stubEnv("VELTIC_GIT_DIR", root);
  try {
    const published = await initializePublished({
      id: "repo",
      branch: "main",
      sha: "",
      files: { "public.txt": "published" },
      settings: {},
    });
    const dir = await ensurePrivate("repo", "workspace", "main");
    const secret = await commitFiles(
      dir,
      published.sha,
      { "private.txt": "must never reach the runner" },
      "Private work",
    );
    await git(dir, "update-ref", "refs/heads/work/main", secret);
    const selected = await commitFiles(dir, published.sha, { "selected.txt": "review" }, "Review");
    const snapshot = {
      repoId: "repo",
      workspaceId: "workspace",
      sha: selected,
      base: published.sha,
      ref: "refs/reviews/review",
    };
    await git(dir, "update-ref", snapshot.ref, selected);
    const bundle = path.join(root, "selected.bundle");
    await writeFile(bundle, await reviewBundle(snapshot));
    const checkout = path.join(root, "checkout");
    await gitCommand(["init", checkout]);
    await gitCommand(["fetch", bundle, snapshot.ref], { cwd: checkout });
    expect((await gitCommand(["rev-parse", "FETCH_HEAD"], { cwd: checkout })).toString().trim()).toBe(selected);
    expect((await gitCommand(["show", `${selected}:selected.txt`], { cwd: checkout })).toString()).toBe("review");
    await expect(gitCommand(["cat-file", "-t", secret], { cwd: checkout })).rejects.toThrow(
      /could not get object info/,
    );
    await expect(gitCommand(["show", `${selected}:private.txt`], { cwd: checkout })).rejects.toThrow(/does not exist/);
    const unsafe = await commitFiles(dir, secret, { "selected.txt": "private ancestry" }, "Invalid review");
    await git(dir, "update-ref", "refs/reviews/private-ancestry", unsafe);
    await expect(
      reviewBundle({ ...snapshot, ref: "refs/reviews/private-ancestry", sha: unsafe, base: secret }),
    ).rejects.toThrow(/published history/);
    await git(privatePath("repo", "workspace"), "update-ref", snapshot.ref, secret);
    await expect(reviewBundle(snapshot)).rejects.toThrow(/snapshot changed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses separate disposable compute, executes the exact SHA, and binds all results to it", async () => {
  const f = fixture();
  f.deps.egress = async () => ({ allowedHosts: ["registry.example.com"], controlPlaneOrigins: [] });
  const results = await f.run();
  expect(f.driver.create).toHaveBeenCalledOnce();
  const [scope, token] = f.driver.create.mock.calls[0]!;
  expect(scope.workspaceId).not.toBe(input.snapshots.repo.workspaceId);
  expect(scope.ownerUserId).toBe(input.ownerUserId);
  expect(scope.egress?.allowedHosts).toEqual(["registry.example.com"]);
  expect(scope.expiresAt).toBeGreaterThan(Date.now());
  expect(scope.expiresAt).toBeLessThanOrEqual(Date.now() + REVIEW_CHECK_LIMITS.totalMs);
  expect(token.length).toBeGreaterThan(30);
  expect(f.client.writeFiles).toHaveBeenCalledWith(
    { "check-repo-id.bundle": Buffer.from("selected snapshot").toString("base64") },
    { base64: true },
  );
  expect(f.client.exec.mock.calls[0]?.[0]).toContain(`checkout --detach '${sha}'`);
  expect(f.client.exec.mock.calls[1]?.[0]).toContain(`git reset --hard '${sha}'`);
  expect(results.map((r) => [r.name, r.status])).toEqual([["repo: test", "passed"]]);
  for (const result of results) {
    expect(result.snapshotShas).toEqual({ repo: sha });
    expect(result.command).toMatch(/^npm run (test|build)$/);
    expect(result.candidate).toBe(input.candidate);
    expect(result.mode).toBe("live");
  }
  for (const [, options] of f.client.exec.mock.calls)
    expect(options).toMatchObject({ timeoutMs: REVIEW_CHECK_LIMITS.commandMs });
  expect(f.driver.destroy).toHaveBeenCalledOnce();
});

it("fails timed-out checks, caps their output and still deletes compute", async () => {
  const f = fixture();
  f.client.exec.mockImplementation(async (command) =>
    command.includes("npm run test") ? { ...ok, stdout: "x".repeat(20_000), code: 0, timedOut: true } : ok,
  );
  const results = await f.run();
  expect(results[0]?.status).toBe("failed");
  expect(results[0]?.output.length).toBe(REVIEW_CHECK_LIMITS.output);
  expect(results[0]?.output.startsWith(sha)).toBe(true);
  expect(results[0]?.output).toContain("timed out");
  expect(f.driver.destroy).toHaveBeenCalledOnce();
});

it("stops work when the total budget expires and cleans up failed setup without exposing API errors", async () => {
  const f = fixture();
  let clock = 0;
  f.deps.now = () => clock;
  f.driver.create.mockImplementation(async () => {
    clock = REVIEW_CHECK_LIMITS.totalMs + 1;
    return { driver: "test", externalId: "test", url: "http://unused", headers: {} };
  });
  expect((await f.run())[0]?.output).toContain("configured time limit");
  expect(f.client.exec).not.toHaveBeenCalled();
  expect(f.driver.destroy).toHaveBeenCalledOnce();
  const failed = fixture();
  failed.client.ready.mockRejectedValue(new Error("secret token in /private/storage/path"));
  expect((await failed.run())[0]?.output).not.toContain("secret token");
  expect(failed.driver.destroy).toHaveBeenCalledOnce();
});

it("requests compute stop and blocks merge eligibility when deletion fails", async () => {
  const f = fixture();
  f.driver.destroy.mockRejectedValue(new Error("provider failed"));
  const results = await f.run();
  expect(f.driver.stop).toHaveBeenCalledOnce();
  expect(results.at(-1)).toMatchObject({ name: "Review runner cleanup", status: "failed" });
});

it.skipIf(process.env.SANDBOX_IT !== "1")(
  "runs the selected commit in a real disposable sandbox",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "veltic-review-check-it-"));
    vi.stubEnv("VELTIC_GIT_DIR", root);
    try {
      const publicFiles = {
        "package.json": JSON.stringify({ scripts: { test: "node check.mjs" } }),
        "check.mjs": "process.exit(1)\n",
      };
      const published = await initializePublished({
        id: "repo",
        branch: "main",
        sha: "",
        files: publicFiles,
        settings: {},
      });
      const dir = await ensurePrivate("repo", "workspace", "main");
      const selected = await commitFiles(
        dir,
        published.sha,
        {
          "check.mjs":
            "import { existsSync } from 'node:fs'; import { execFileSync } from 'node:child_process'; if (existsSync('private.txt')) process.exit(1); console.log(execFileSync('git', ['rev-parse', 'HEAD']).toString());\n",
        },
        "Review check",
      );
      const snapshot = {
        repoId: "repo",
        workspaceId: "workspace",
        sha: selected,
        base: published.sha,
        ref: "refs/reviews/review",
      };
      await git(dir, "update-ref", snapshot.ref, selected);
      const secret = await commitFiles(dir, published.sha, { "private.txt": "do not export" }, "Private work");
      await git(dir, "update-ref", "refs/heads/work/main", secret);
      const results = await runLiveReviewChecks(
        {} as Executor,
        { ...input, snapshots: { repo: snapshot } },
        {
          driver: sandboxDriver(),
          client: (ref, token) => new Agentd(ref, token),
          bundle: reviewBundle,
          commands: async () => [],
          now: Date.now,
        },
      );
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({ status: "passed", snapshotShas: { repo: selected } });
      expect(results[0]?.output).toContain(selected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  15 * 60_000,
);

it("uses saved install and checks with separate configurable timeouts", async () => {
  const f = fixture();
  f.deps.setup = async () => ({
    installCommand: "pnpm install --offline",
    checks: ["pnpm turbo test"],
    installTimeoutSeconds: 850,
    checkTimeoutSeconds: 550,
  });
  const results = await f.run();
  expect(results.map((r) => r.checkId)).toEqual(["dependencies", "pnpm turbo test"]);
  expect(f.client.exec.mock.calls.find(([command]) => command === "pnpm install --offline")?.[1]?.timeoutMs).toBe(
    850000,
  );
  expect(f.client.exec.mock.calls.find(([command]) => command.includes("pnpm turbo test"))?.[1]?.timeoutMs).toBe(
    550000,
  );
  expect(results.every((r) => r.repoId === "repo-id")).toBe(true);
});

it("recognizes yarn installs and respects an explicitly empty install command", () => {
  const files = {
    "package.json": JSON.stringify({ packageManager: "yarn@4.9.0", scripts: { test: "test" } }),
    "yarn.lock": "lock",
  };
  expect(reviewCheckPlan(files).install).toBe("yarn install --immutable");
  expect(reviewCheckPlan(files, ["node test.mjs"], "").install).toBeNull();
});

it("reports undeclared checks as setup still needed, without a failed run or install", async () => {
  const f = fixture();
  f.client.readFile.mockResolvedValue({ content: null });
  expect(await f.run()).toEqual([
    expect.objectContaining({ repoId: "repo-id", declarationMissing: true, status: "pending" }),
  ]);
  expect(f.client.exec.mock.calls.map(([command]) => command).some((command) => /npm (ci|install)/.test(command))).toBe(
    false,
  );
  expect(f.driver.destroy).toHaveBeenCalledOnce();
});
