import { admitWorkspaceStart, schema, type Executor } from "@veltic/db";
import {
  Agentd,
  driverFor,
  type EgressPolicy,
  type ExecResult,
  type SandboxDriver,
  type SandboxRef,
} from "@veltic/sandbox";
import { reviewCheckCommands, sandboxEgressPolicy, VelticError, type SavedAppSetup } from "@veltic/shared";
import { and, eq, inArray } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { effectiveAppSetup } from "./setup.ts";
import { cacheDependencies, dependencyCacheKey, restoreDependencies } from "./dependency-cache.ts";
import { snapshotFiles } from "./hosted.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitSnapshot } from "./hosted.ts";
import { git, privatePath, publishedPath } from "./storage.ts";

const SCRIPTS = ["typecheck", "lint", "test"] as const;
export const REVIEW_CHECK_LIMITS = {
  totalMs: 101 * 60_000,
  commandMs: 600_000,
  installMs: 900_000,
  output: 8000,
  bundleBytes: 32_000_000,
};
const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

export interface ReviewCheckPlan {
  commands: Array<{ name: string; command: string }>;
  install: string | null;
}

/* Read declarations from the immutable commit, never the private working tree. */
export function reviewCheckPlan(
  files: Record<string, string>,
  configured: string[] = [],
  installCommand?: string,
): ReviewCheckPlan {
  const custom = reviewCheckCommands.parse(configured);
  const pkg = files["package.json"]
    ? (JSON.parse(files["package.json"]) as {
        packageManager?: string;
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
      })
    : null;
  const manager =
    pkg?.packageManager?.startsWith("pnpm@") || "pnpm-lock.yaml" in files
      ? "pnpm"
      : "yarn.lock" in files
        ? "yarn"
        : "npm";
  const commands = custom.length
    ? custom.map((command, i) => ({ name: `Configured check ${i + 1}`, command }))
    : SCRIPTS.filter((name) => typeof pkg?.scripts?.[name] === "string").map((name) => ({
        name,
        command: `${manager} run ${name}`,
      }));
  if (!commands.length) return { commands, install: null };
  if (installCommand !== undefined) return { commands, install: installCommand || null };
  const dependencies = Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies });
  if (!dependencies.length && !["pnpm-lock.yaml", "package-lock.json", "yarn.lock"].some((p) => p in files))
    return { commands, install: null };
  if (manager === "pnpm" && "pnpm-lock.yaml" in files) return { commands, install: "pnpm install --frozen-lockfile" };
  if (manager === "npm" && ("package-lock.json" in files || "npm-shrinkwrap.json" in files))
    return { commands, install: "npm ci --no-audit --no-fund" };
  if (manager === "yarn" && "yarn.lock" in files)
    return {
      commands,
      install: pkg?.packageManager?.startsWith("yarn@1.")
        ? "yarn install --frozen-lockfile"
        : "yarn install --immutable",
    };
  throw new Error("Commit an npm, yarn or pnpm lockfile before running dependency-based review checks.");
}

export async function reviewBundle(snapshot: GitSnapshot) {
  if (
    !/^[a-f0-9]{40}$/.test(snapshot.sha) ||
    !/^[a-f0-9]{40}$/.test(snapshot.base) ||
    !/^refs\/reviews\/[a-zA-Z0-9-]+$/.test(snapshot.ref)
  )
    throw new Error("Invalid review snapshot.");
  const dir = privatePath(snapshot.repoId, snapshot.workspaceId);
  if (
    (await git(dir, "rev-parse", "--verify", snapshot.ref)) !== snapshot.sha ||
    (await git(dir, "show", "-s", "--format=%P", snapshot.sha)) !== snapshot.base
  )
    throw new Error("The immutable review snapshot changed.");
  const published = await git(
    publishedPath(snapshot.repoId),
    "merge-base",
    "--is-ancestor",
    snapshot.base,
    "HEAD",
  ).then(
    () => true,
    () => false,
  );
  if (!published) throw new Error("The immutable review base is unavailable in published history.");
  const temp = await mkdtemp(path.join(tmpdir(), "veltic-review-bundle-"));
  try {
    const file = path.join(temp, "snapshot.bundle");
    // Bundling only this ref excludes other private commits, refs and unreachable objects.
    await git(dir, "bundle", "create", file, snapshot.ref);
    if ((await stat(file)).size > REVIEW_CHECK_LIMITS.bundleBytes)
      throw new Error("Review snapshot exceeds the check runner's 32 MB limit.");
    return await readFile(file);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export interface LiveReviewInput {
  accountId: string;
  projectId: string;
  ownerUserId: string;
  candidate: string;
  snapshots: Record<string, GitSnapshot>;
}
export interface LiveReviewCheck {
  declarationMissing?: boolean;
  command?: string;
  repoId?: string;
  checkId?: string;
  required?: boolean;
  name: string;
  status: "passed" | "failed" | "pending";
  result: "passed" | "failed";
  output: string;
  candidate: string;
  mode: "live";
  snapshotShas: Record<string, string>;
}
type CheckAgentd = Pick<Agentd, "ready" | "writeFiles" | "exec" | "readFile">;
export interface ReviewCheckDependencies {
  driver: SandboxDriver;
  client: (ref: SandboxRef, token: string) => CheckAgentd;
  bundle: typeof reviewBundle;
  commands: (snapshot: GitSnapshot) => Promise<string[]>;
  setup?: (snapshot: GitSnapshot) => Promise<Partial<SavedAppSetup>>;
  cache?: boolean;
  now: () => number;
  egress?: () => Promise<EgressPolicy>;
}

export async function reviewCheckEgress(db: Executor, input: LiveReviewInput): Promise<EgressPolicy> {
  const [org] = await db
    .select()
    .from(schema.sandboxPolicies)
    .where(eq(schema.sandboxPolicies.accountId, input.accountId));
  const policy = sandboxEgressPolicy.parse(org?.policy ?? {});
  const ids = [...new Set(Object.values(input.snapshots).map((s) => s.workspaceId))].filter((id) =>
    /^[0-9a-f-]{36}$/i.test(id),
  );
  const settings =
    policy.allowWorkspaceExtensions && ids.length
      ? await db
          .select({ allowances: schema.sandboxWorkspaceSettings.allowances })
          .from(schema.sandboxWorkspaceSettings)
          .innerJoin(schema.agentWorkspaces, eq(schema.agentWorkspaces.id, schema.sandboxWorkspaceSettings.workspaceId))
          .where(
            and(
              eq(schema.sandboxWorkspaceSettings.accountId, input.accountId),
              eq(schema.sandboxWorkspaceSettings.ownerUserId, input.ownerUserId),
              inArray(schema.sandboxWorkspaceSettings.workspaceId, ids),
              eq(schema.agentWorkspaces.projectId, input.projectId),
              eq(schema.agentWorkspaces.accountId, input.accountId),
              eq(schema.agentWorkspaces.ownerUserId, input.ownerUserId),
            ),
          )
      : [];
  return {
    allowedHosts: [...new Set([...policy.allowedHosts, ...settings.flatMap((s) => s.allowances)])],
    controlPlaneOrigins: [],
  };
}

async function configuredCommands(db: Executor, input: LiveReviewInput, snapshot: GitSnapshot) {
  const [repo] = await db
    .select({ id: schema.repositories.id })
    .from(schema.repositories)
    .where(
      and(
        eq(schema.repositories.id, snapshot.repoId),
        eq(schema.repositories.accountId, input.accountId),
        eq(schema.repositories.projectId, input.projectId),
      ),
    );
  if (!repo) throw new Error("Review repository is unavailable.");
  return (await effectiveAppSetup(db, { accountId: input.accountId, userId: input.ownerUserId }, repo.id)).checks;
}

interface ActiveReview {
  done: Promise<void>;
  finish: () => void;
  interrupted: Promise<void>;
  interrupt: () => void;
  cancelled: boolean;
}
const activeReviews = new Map<string, Set<ActiveReview>>();
const reviewScope = (accountId: string, projectId: string) => `${accountId}/${projectId}`;

/* Interrupt outstanding agentd calls immediately; the run's finally block destroys its VM. */
export async function stopProjectReviewChecks(accountId: string, projectId: string) {
  const runs = [...(activeReviews.get(reviewScope(accountId, projectId)) ?? [])];
  for (const run of runs) {
    run.cancelled = true;
    run.interrupt();
  }
  await Promise.all(runs.map((run) => run.done));
}

export async function runLiveReviewChecks(
  db: Executor,
  input: LiveReviewInput,
  dependencies?: ReviewCheckDependencies,
  resourcesDb?: Executor,
): Promise<LiveReviewCheck[]> {
  const done = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<void>();
  const run: ActiveReview = {
    done: done.promise,
    finish: () => done.resolve(),
    interrupted: interrupted.promise,
    interrupt: () => interrupted.resolve(),
    cancelled: false,
  };
  const key = reviewScope(input.accountId, input.projectId);
  const group = activeReviews.get(key) ?? new Set<ActiveReview>();
  group.add(run);
  activeReviews.set(key, group);
  try {
    return await executeLiveReviewChecks(db, input, dependencies, resourcesDb ?? (dependencies ? undefined : db), run);
  } finally {
    group.delete(run);
    if (!group.size) activeReviews.delete(key);
    run.finish();
  }
}

/* Independent resource transactions make a VM discoverable if a check worker crashes. */
async function executeLiveReviewChecks(
  db: Executor,
  input: LiveReviewInput,
  dependencies: ReviewCheckDependencies | undefined,
  resourcesDb: Executor | undefined,
  run: ActiveReview,
): Promise<LiveReviewCheck[]> {
  const snapshotShas = Object.fromEntries(Object.entries(input.snapshots).map(([slug, s]) => [slug, s.sha]));
  const results: LiveReviewCheck[] = [];
  const result = (name: string, passed: boolean, output: string, command?: string): LiveReviewCheck => ({
    ...(command ? { command } : {}),
    name,
    status: passed ? "passed" : "failed",
    result: passed ? "passed" : "failed",
    candidate: input.candidate,
    mode: "live",
    snapshotShas,
    output: boundedOutput(output),
  });
  const now = dependencies?.now ?? Date.now;
  const configs = new Map<string, Partial<SavedAppSetup>>();
  for (const snapshot of Object.values(input.snapshots)) {
    const setup = dependencies
      ? await dependencies.setup?.(snapshot)
      : await effectiveAppSetup(db, { accountId: input.accountId, userId: input.ownerUserId }, snapshot.repoId);
    configs.set(snapshot.repoId, setup ?? {});
  }
  const duration = [...configs.values()].reduce(
    (total, c) =>
      total +
      (c.installTimeoutSeconds ?? 900) * 1000 +
      Math.max(1, c.checks?.length || 8) * (c.checkTimeoutSeconds ?? 600) * 1000 +
      240_000,
    120_000,
  );
  const until = now() + duration;
  const remaining = (limit = REVIEW_CHECK_LIMITS.commandMs) => {
    if (run.cancelled) throw new Error("Project deletion stopped review checks.");
    const ms = until - now();
    if (ms <= 0) throw new Error("Review checks reached their configured time limit.");
    return Math.min(limit, ms);
  };
  let activeDriver: SandboxDriver | undefined;
  let active: SandboxRef | null = null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  let projectWatch: ReturnType<typeof setInterval> | undefined;
  try {
    const deps =
      dependencies ??
      ({
        driver: driverFor(process.env.SANDBOX_DRIVER ?? "docker"),
        client: (ref, token) => new Agentd(ref, token),
        bundle: reviewBundle,
        commands: (snapshot) => configuredCommands(db, input, snapshot),
        now,
        egress: () => reviewCheckEgress(db, input),
      } satisfies ReviewCheckDependencies);
    activeDriver = deps.driver;
    if (!Object.keys(input.snapshots).length) throw new Error("This review has no immutable Git snapshots.");
    const token = randomBytes(32).toString("base64url");
    const scope = {
      workspaceId: randomUUID(),
      projectId: input.projectId,
      purpose: "review" as const,
      accountId: input.accountId,
      ownerUserId: input.ownerUserId,
      expiresAt: until,
      egress: (await deps.egress?.()) ?? { allowedHosts: [], controlPlaneOrigins: [] },
    };
    remaining();
    if (resourcesDb) {
      active = await resourcesDb.transaction(async (tx) => {
        const lock = await tx.execute<{ acquired: boolean }>(
          sql`select pg_try_advisory_xact_lock_shared(hashtextextended(${input.projectId}::text || ':project-deletion', 0)) as acquired`,
        );
        if (!lock.rows[0]?.acquired) throw new Error("Project deletion stopped review checks.");
        const [project] = await tx
          .select()
          .from(schema.projects)
          .where(and(eq(schema.projects.accountId, input.accountId), eq(schema.projects.id, input.projectId)));
        if (!project || (project.settings as { deletion?: unknown }).deletion)
          throw new Error("Project deletion stopped review checks.");
        remaining();
        await admitWorkspaceStart(tx, { ...input, workspaceId: scope.workspaceId });
        const ref = { ...(await deps.driver.create(scope, token)), workspaceId: scope.workspaceId };
        active = ref;
        try {
          await tx
            .insert(schema.reviewSandboxes)
            .values({ ...ref, accountId: input.accountId, projectId: input.projectId, ownerUserId: input.ownerUserId });
        } catch (error) {
          await deps.driver.destroy(ref);
          throw error;
        }
        return ref;
      });
    } else active = await deps.driver.create(scope, token);
    const ref = active;
    if (resourcesDb)
      projectWatch = setInterval(() => {
        void resourcesDb
          .select({ settings: schema.projects.settings })
          .from(schema.projects)
          .where(and(eq(schema.projects.accountId, input.accountId), eq(schema.projects.id, input.projectId)))
          .then(([project]) => {
            if (project && !(project.settings as { deletion?: unknown }).deletion) return;
            run.cancelled = true;
            run.interrupt();
          })
          .catch(() => undefined);
      }, 500);
    watchdog = setTimeout(
      () => {
        void deps.driver.stop(ref).catch(() => undefined);
      },
      Math.max(1, until - now()),
    );
    const rawClient = deps.client(ref, token);
    const interruptible = <T>(promise: Promise<T>) =>
      Promise.race([
        promise,
        run.interrupted.then(() => {
          throw new Error("Project deletion stopped review checks.");
        }),
      ]);
    const agentd: CheckAgentd = {
      ready: (...args) => interruptible(rawClient.ready(...args)),
      writeFiles: (...args) => interruptible(rawClient.writeFiles(...args)),
      readFile: (...args) => interruptible(rawClient.readFile(...args)),
      exec: (...args) => interruptible(rawClient.exec(...args)),
    };
    await agentd.ready(Math.min(90_000, remaining()));
    const execute = async (command: string, cwd = ".", timeoutMs = REVIEW_CHECK_LIMITS.commandMs) => {
      const executed = await agentd.exec(command, {
        cwd,
        timeoutMs: remaining(timeoutMs),
        env: { CI: "1", NODE_ENV: "test" },
      });
      return {
        run: executed,
        output: `${executed.stdout}${executed.stderr}${executed.timedOut ? "\nCommand timed out." : ""}`,
      };
    };
    for (const [slug, snapshot] of Object.entries(input.snapshots)) {
      remaining();
      const config = configs.get(snapshot.repoId) ?? {};
      const configured = config.checks ?? (await deps.commands(snapshot));
      const bundle = await interruptible(deps.bundle(snapshot));
      const folder = `check-${snapshot.repoId}`;
      if (!/^[a-zA-Z0-9-]+$/.test(folder)) throw new Error("Invalid review repository identity.");
      await agentd.writeFiles({ [`${folder}.bundle`]: bundle.toString("base64") }, { base64: true });
      const checkout = await execute(
        `git init ${quote(folder)} && git -C ${quote(folder)} fetch --no-tags ../${quote(`${folder}.bundle`)} ${quote(snapshot.ref)} && git -C ${quote(folder)} checkout --detach ${quote(snapshot.sha)} && rm ${quote(`${folder}.bundle`)}`,
      );
      if (!passed(checkout.run)) {
        results.push(result(`${slug}: snapshot checkout`, false, `${snapshot.sha}\n${checkout.output}`));
        continue;
      }
      const files: Record<string, string> = dependencies ? {} : (await snapshotFiles(snapshot)).files;
      if (dependencies)
        for (const file of [
          "package.json",
          "pnpm-lock.yaml",
          "package-lock.json",
          "npm-shrinkwrap.json",
          "yarn.lock",
        ]) {
          const read = await agentd.readFile(`${folder}/${file}`, { binary: true });
          if (read.content !== null && !read.missing) files[file] = read.content;
          else if (read.base64) files[file] = Buffer.from(read.base64, "base64").toString("utf8");
        }
      const plan = reviewCheckPlan(files, configured, config.installCommand);
      if (!plan.commands.length) {
        results.push({
          ...result(`${slug}: No checks yet`, false, "Add a check in Configure app before merging."),
          status: "pending",
          declarationMissing: true,
          repoId: snapshot.repoId,
          required: true,
        });
        continue;
      }
      const cacheScope = `${input.accountId}/${input.ownerUserId}/${snapshot.repoId}`;
      if (plan.install) {
        const cache = dependencies ? dependencies.cache === true : true;
        const runtime = cache
          ? await agentd.exec(
              `node -p ${quote("JSON.stringify({platform:process.platform,arch:process.arch,abi:process.versions.modules})")}`,
              { timeoutMs: 10_000 },
            )
          : null;
        const key = dependencyCacheKey(files, plan.install, runtime?.code === 0 ? runtime.stdout.trim() : "unknown");
        const warm = cache && (await restoreDependencies(agentd, folder, cacheScope, key));
        const installed = warm
          ? {
              run: { code: 0, stdout: "", stderr: "", timedOut: false },
              output: "Reused dependencies cached for this lockfile and install command.",
            }
          : await execute(plan.install, folder, (config.installTimeoutSeconds ?? 900) * 1000);
        results.push({
          ...result(
            `${slug}: dependencies`,
            passed(installed.run),
            `${snapshot.sha}\n${installed.output}`,
            plan.install,
          ),
          repoId: snapshot.repoId,
          checkId: "dependencies",
        });
        if (!passed(installed.run)) continue;
        if (cache && !warm) await cacheDependencies(agentd, folder, cacheScope, key);
      }
      for (const check of plan.commands) {
        // Reset tracked content before each command so an earlier script cannot change its input.
        const checked = await execute(
          `git reset --hard ${quote(snapshot.sha)} >/dev/null && ${check.command}`,
          folder,
          (config.checkTimeoutSeconds ?? 600) * 1000,
        );
        results.push({
          ...result(`${slug}: ${check.name}`, passed(checked.run), `${snapshot.sha}\n${checked.output}`, check.command),
          repoId: snapshot.repoId,
          checkId: check.command,
        });
      }
    }
  } catch (error) {
    // Do not publish control-plane errors, which can contain private storage paths or credentials.
    const message =
      error instanceof VelticError
        ? error.message
        : error instanceof Error &&
            /^(No review checks|Commit an npm|Review checks reached|Review snapshot exceeds|This review has no|The immutable review|Invalid review)/.test(
              error.message,
            )
          ? error.message
          : "Review runner failed. Retry the checks or inspect the runner configuration.";
    results.push(result("Review runner", false, message));
  } finally {
    if (watchdog) clearTimeout(watchdog);
    if (projectWatch) clearInterval(projectWatch);
    if (active && activeDriver) {
      try {
        await activeDriver.destroy(active);
        if (resourcesDb && active.workspaceId)
          await resourcesDb
            .delete(schema.reviewSandboxes)
            .where(
              and(
                eq(schema.reviewSandboxes.accountId, input.accountId),
                eq(schema.reviewSandboxes.workspaceId, active.workspaceId),
              ),
            );
      } catch {
        await activeDriver.stop(active).catch(() => undefined);
        results.push(
          result(
            "Review runner cleanup",
            false,
            "The check sandbox could not be deleted. Compute stop was requested; operator cleanup is required.",
          ),
        );
      }
    }
  }
  return results;
}
const passed = (run: ExecResult) => run.code === 0 && !run.timedOut;
const boundedOutput = (output: string) => {
  const revision = /^[a-f0-9]{40}\n/.exec(output)?.[0] ?? "";
  return revision + output.slice(revision.length).slice(-(REVIEW_CHECK_LIMITS.output - revision.length));
};
