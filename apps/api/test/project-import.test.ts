import { runDueJobs, schedule, schema } from "@veltic/db";
import { backfillWorkspaceFiles } from "@veltic/agents";
import { effectiveAppSetup, gitCommand, publishedPath } from "@veltic/gitsvc";
import {
  encodeBinaryFile,
  type Project,
  type ProjectImport,
  type Repository,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { chmod, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { runProjectImportWork } from "../src/domains/projects-import.ts";
import { velticPrompt } from "../../../packages/agents/src/live/prompt.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

const importer = vi.hoisted(() => vi.fn<typeof import("@veltic/gitsvc").importFromGithub>());
const mode = vi.hoisted(() => ({ live: true, failPreparation: false }));
vi.mock("@veltic/gitsvc", async (original) => {
  const actual = await original<typeof import("@veltic/gitsvc")>();
  return {
    ...actual,
    importFromGithub: importer,
    hydrateRepository: (...args: Parameters<typeof actual.hydrateRepository>) => {
      if (mode.failPreparation) throw new Error("private-path preparation failed");
      return actual.hydrateRepository(...args);
    },
  };
});
vi.mock("@veltic/agents", async (original) => ({
  ...(await original<typeof import("@veltic/agents")>()),
  liveMode: () => mode.live,
}));

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
beforeEach(async () => {
  vi.stubEnv("VELTIC_OPERATOR_EMAILS", "pawel@example.com");
  vi.stubEnv("GH_TOKEN", "fake-authorized-import-token");
  importer.mockReset();
  mode.live = true;
  mode.failPreparation = false;
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterEach(async () => {
  await ctx?.stop();
  vi.unstubAllEnvs();
});

const input = () => ({
  idempotencyKey: key(),
  name: "Siftly",
  preset: "repo",
  source: "veltic",
  model: "DeepSeek V4.1 Flash",
  remote: "Larkspur/siftly",
  prompt: "Get the imported app running",
});
const result = () => ({
  files: {
    "package.json": JSON.stringify({ scripts: { start: "node server.mjs" } }),
    "server.mjs": "console.log('app');\n",
  },
  skipped: [],
  sha: "a".repeat(40),
  branch: "main",
  commitCount: 128,
});
async function create(
  request: ReturnType<typeof input> | (Omit<ReturnType<typeof input>, "remote"> & { remotes: string[] }) = input(),
) {
  const response = await trpc(ctx.app, pawel, "mutation", "projects.create", request);
  expect(response.status, response.message).toBe(200);
  return response.data as { project: Project; workspaceId: string; taskId: string };
}
async function project(projectId: string) {
  const response = await trpc(ctx.app, pawel, "query", "projects.list", {});
  return (response.data as Project[]).find((candidate) => candidate.id === projectId)!;
}
const jobs = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 3_600_000));

it("returns the project immediately, stores one import for repeated creates, and exposes committed progress while GitHub is slow", async () => {
  const request = input();
  const created = await create(request);
  expect(created.project.import).toMatchObject({ remote: request.remote, status: "pending", attempt: 1 });
  const duplicate = await create(request);
  expect(duplicate).toEqual(created);
  expect(importer).not.toHaveBeenCalled();
  expect(await ctx.db.select().from(schema.projectImports)).toHaveLength(1);
  expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.kind, "projects.import"))).toHaveLength(1);
  const repositories = await trpc(ctx.app, pawel, "query", "repos.list", { projectId: created.project.id });
  expect(repositories.status).toBe(200);
  const [repo] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, created.project.id));
  expect(repo!.sha).toBe("");
  expect(repo!.files).toEqual({});
  const starting = await trpc(ctx.app, pawel, "mutation", "agents.start", {
    projectId: created.project.id,
    name: "Too early",
    prompt: "Read this repository",
    source: "veltic",
    model: "GPT-6 Astra",
    repoIds: [repo!.id],
    workMode: "build",
    limit: 10,
    target: "managed",
    idempotencyKey: key(),
  });
  expect(starting.message).toContain("This repository is still importing.");
  expect(
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.projectId, created.project.id)),
  ).toHaveLength(1);

  let release!: (value: ReturnType<typeof result>) => void;
  importer.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await jobs();
  const work = runProjectImportWork(ctx.db);
  await vi.waitFor(() => expect(importer).toHaveBeenCalledOnce());
  const running = await project(created.project.id);
  expect(running.import?.steps).toMatchObject([
    { status: "succeeded" },
    { id: "copy", status: "running" },
    { status: "pending" },
  ]);
  expect(
    (await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: created.workspaceId })).data.body.importPending,
  ).toBe(true);
  release(result());
  await work;
  expect((await project(created.project.id)).import).toMatchObject({
    status: "running",
    commitCount: 128,
    steps: [{ status: "succeeded" }, { status: "succeeded" }, { status: "running" }],
  });
  await jobs();
  expect((await project(created.project.id)).import?.status).toBe("succeeded");
  expect(
    (await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: created.workspaceId })).data.body.importPending,
  ).toBeUndefined();
});

it("retains a failed import and retries idempotently without another project, repository or workspace", async () => {
  const created = await create();
  importer.mockRejectedValueOnce(new Error("credential=secret-provider-token private/path"));
  await jobs();
  await runProjectImportWork(ctx.db);
  const failed = (await project(created.project.id)).import!;
  expect(failed.status).toBe("failed");
  expect(failed.steps[1]).toMatchObject({
    status: "failed",
    error: "The repository history could not be copied. Check repository access and try again.",
  });
  expect(JSON.stringify(failed)).not.toContain("secret-provider-token");
  const stale = await trpc(ctx.app, pawel, "mutation", "projects.retryImport", {
    projectId: created.project.id,
    expectedRevision: failed.revision - 1,
    idempotencyKey: key(),
  });
  expect(stale.code).toBe("PRECONDITION_FAILED");
  const retryInput = { projectId: created.project.id, expectedRevision: failed.revision, idempotencyKey: key() };
  const retry = await trpc(ctx.app, pawel, "mutation", "projects.retryImport", retryInput);
  expect(retry.data).toMatchObject({ status: "pending", attempt: 2 });
  expect((await trpc(ctx.app, pawel, "mutation", "projects.retryImport", retryInput)).data).toEqual(retry.data);
  expect(
    await ctx.db
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.kind, "projects.import"), eq(schema.jobs.status, "pending"))),
  ).toHaveLength(1);
  const [importRow] = await ctx.db.select().from(schema.projectImports);
  await schedule(ctx.db, {
    accountId: importRow!.accountId,
    kind: "projects.import",
    payload: { projectId: created.project.id, attempt: 1, stage: "complete" },
  });
  importer.mockResolvedValue(result());
  await jobs();
  await runProjectImportWork(ctx.db);
  await jobs();
  expect((await project(created.project.id)).import).toMatchObject({
    status: "succeeded",
    attempt: 2,
    commitCount: 128,
  });
  expect(await ctx.db.select().from(schema.projects).where(eq(schema.projects.name, "Siftly"))).toHaveLength(1);
  expect(
    await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, created.project.id)),
  ).toHaveLength(1);
  expect(
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.projectId, created.project.id)),
  ).toHaveLength(1);
  expect(await runProjectImportWork(ctx.db)).toBe(false);
  expect(importer).toHaveBeenCalledTimes(2);
});

it("recovers an expired lease and stops retrying repeated interruptions", async () => {
  const created = await create();
  await jobs();
  await ctx.db
    .update(schema.projectImports)
    .set({ leaseToken: crypto.randomUUID(), leaseExpiresAt: new Date(0), recoveries: 3 });
  await runProjectImportWork(ctx.db);
  expect((await project(created.project.id)).import).toMatchObject({
    status: "failed",
    steps: [{ status: "succeeded" }, { status: "failed" }, { status: "pending" }],
  });
  expect(importer).not.toHaveBeenCalled();
});

it("persists a failed preparation step and retries its rolled-back work", async () => {
  mode.live = false;
  mode.failPreparation = true;
  const created = await create();
  await jobs();
  const failed = (await project(created.project.id)).import!;
  expect(failed.status).toBe("failed");
  expect(failed.steps[2]).toMatchObject({
    status: "failed",
    error: "The project board could not be prepared. Try again to finish the import.",
  });
  const [repo] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, created.project.id));
  expect(repo!.settings).toMatchObject({ importPending: true });
  mode.failPreparation = false;
  const retry = await trpc(ctx.app, pawel, "mutation", "projects.retryImport", {
    projectId: created.project.id,
    expectedRevision: failed.revision,
    idempotencyKey: key(),
  });
  expect(retry.status, retry.message).toBe(200);
  await jobs();
  expect((await project(created.project.id)).import).toMatchObject({ status: "succeeded", attempt: 2 });
});

it("claims one copy when two workers race and recovers an expired worker lease", async () => {
  const created = await create();
  await jobs();
  await ctx.db.update(schema.projectImports).set({ leaseToken: crypto.randomUUID(), leaseExpiresAt: new Date(0) });
  importer.mockResolvedValue(result());
  const work = await Promise.all([runProjectImportWork(ctx.db), runProjectImportWork(ctx.db)]);
  expect(work.filter(Boolean)).toHaveLength(1);
  expect(importer).toHaveBeenCalledOnce();
  await jobs();
  expect((await project(created.project.id)).import?.status).toBe("succeeded");
});

it("waits for an active copy before finishing project deletion and never publishes its late result", async () => {
  const created = await create();
  let release!: (value: ReturnType<typeof result>) => void;
  importer.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  await jobs();
  const work = runProjectImportWork(ctx.db);
  await vi.waitFor(() => expect(importer).toHaveBeenCalledOnce());
  const deletion = await trpc(ctx.app, pawel, "mutation", "projects.delete", {
    projectId: created.project.id,
    confirmation: created.project.name,
    expectedRevision: created.project.revision,
    idempotencyKey: key(),
  });
  expect(deletion.status, deletion.message).toBe(200);
  await jobs();
  expect(
    (
      await trpc(ctx.app, pawel, "query", "projects.deletion", {
        projectId: created.project.id,
        jobId: deletion.data.jobId,
      })
    ).data.status,
  ).toBe("pending");
  release(result());
  await work;
  await jobs();
  expect(
    (
      await trpc(ctx.app, pawel, "query", "projects.deletion", {
        projectId: created.project.id,
        jobId: deletion.data.jobId,
      })
    ).data.status,
  ).toBe("succeeded");
  expect(await ctx.db.select().from(schema.projectImports)).toHaveLength(0);
  expect(
    await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, created.project.id)),
  ).toHaveLength(0);
});

it("hides import progress and retry from non-members and other accounts, while realtime invalidations contain no private import data", async () => {
  const created = await create();
  for (const session of [sarah, olga]) {
    const list = await trpc(ctx.app, session, "query", "projects.list", {});
    expect((list.data as Project[]).some((candidate) => candidate.id === created.project.id)).toBe(false);
    expect(
      (
        await trpc(ctx.app, session, "mutation", "projects.retryImport", {
          projectId: created.project.id,
          expectedRevision: 0,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, session, "query", "agents.get", { workspaceId: created.workspaceId })).code).toBe(
      "NOT_FOUND",
    );
  }
  expect(
    (
      await trpc(ctx.app, null, "mutation", "projects.retryImport", {
        projectId: created.project.id,
        expectedRevision: 0,
        idempotencyKey: key(),
      })
    ).code,
  ).toBe("UNAUTHORIZED");
  await jobs();
  const invalidations = await ctx.db.execute<{ scope_key: string; topic: string }>(
    sql`select scope_key, topic from realtime_pending where scope_key like ${`%:project:${created.project.id}`}
      union all select scope_key, topic from realtime_events where scope_key like ${`%:project:${created.project.id}`}`,
  );
  expect(invalidations.rows.some((event) => event.scope_key.endsWith(`:project:${created.project.id}`))).toBe(true);
  const publicState = JSON.stringify((await project(created.project.id)).import as ProjectImport);
  expect(publicState).not.toContain(created.workspaceId);
  expect(publicState).not.toContain("user_pawel");
});

it.each(["live", "mock"])(
  "imports large binaries in %s mode with metadata only and reads setup, keys and files from Git",
  async (modelMode) => {
    mode.live = modelMode === "live";
    const created = await create();
    const [repo] = await ctx.db
      .select()
      .from(schema.repositories)
      .where(eq(schema.repositories.projectId, created.project.id));
    if (!repo) throw new Error("Imported repository missing");
    const media = Buffer.alloc(5 * 1024 * 1024, 0x89);
    const source = "const port = 4321; console.log(process.env.STRIPE_SECRET_KEY);\n";
    const files = {
      ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`a-${i}.txt`, "f".repeat(256 * 1024)])),
      "package.json": JSON.stringify({ scripts: { start: "node z-server.mjs" }, packageManager: "pnpm@10.0.0" }),
      "pnpm-lock.yaml": "# lockfile\n" + "x".repeat(400_000),
      "z-server.mjs": source,
      "first.png": encodeBinaryFile(media.toString("base64")),
      "second.bin": encodeBinaryFile(media.toString("base64")),
    };
    const root = await mkdtemp(path.join(tmpdir(), "veltic-import-regression-"));
    try {
      // A startup migration must leave a pending import's storage identity available.
      await ctx.db
        .update(schema.agentWorkspaces)
        .set({
          body: sql`${schema.agentWorkspaces.body} - 'fileStorageVersion'`,
        })
        .where(eq(schema.agentWorkspaces.id, created.workspaceId));
      await backfillWorkspaceFiles(ctx.db);
      expect(await lstat(publishedPath(repo.id)).catch(() => null)).toBeNull();

      if (mode.live) {
        const work = path.join(root, "remote");
        const bin = path.join(root, "bin");
        await mkdir(bin);
        await gitCommand(["init", "--initial-branch=main", work]);
        for (const [file, content] of Object.entries(files))
          await writeFile(path.join(work, file), file === "first.png" || file === "second.bin" ? media : content);
        await gitCommand(["add", "-A"], { cwd: work });
        await gitCommand(
          ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Large imported repository"],
          { cwd: work },
        );
        await writeFile(
          path.join(bin, "git"),
          '#!/bin/sh\nif [ "$1" = "clone" ]; then exec /usr/bin/git clone --quiet "$VELTIC_TEST_IMPORT_REMOTE" "$3"; fi\nexec /usr/bin/git "$@"\n',
        );
        await chmod(path.join(bin, "git"), 0o755);
        vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
        vi.stubEnv("VELTIC_TEST_IMPORT_REMOTE", work);
        const actual = await vi.importActual<typeof import("@veltic/gitsvc")>("@veltic/gitsvc");
        importer.mockImplementation(actual.importFromGithub);
      } else {
        await ctx.db.update(schema.repositories).set({ files }).where(eq(schema.repositories.id, repo.id));
      }
      await jobs();
      expect(await runProjectImportWork(ctx.db)).toBe(mode.live);
      await jobs();
      expect((await project(created.project.id)).import?.status).toBe("succeeded");
      const [workspace] = await ctx.db
        .select()
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.id, created.workspaceId));
      const body = workspace!.body as WorkspaceBody;
      expect(body.importPending).toBeUndefined();
      expect(body.files).toEqual({ [repo.slug]: {} });
      expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(30_000);
      expect(body.fileManifest?.[repo.slug]?.["first.png"]).toMatchObject({
        size: media.length,
        kind: "image",
        changed: false,
      });
      expect(body.fileManifest?.[repo.slug]?.["second.bin"]).toMatchObject({
        size: media.length,
        kind: "binary",
        changed: false,
      });
      expect(Object.keys(body.fileManifest![repo.slug]!)).toHaveLength(Object.keys(files).length);
      const [published] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
      expect(body.baseSha?.[repo.slug]).toBe(published!.sha);
      expect(published!.files).not.toHaveProperty("package.json");
      expect(published!.files).not.toHaveProperty("z-server.mjs");
      const stored = await gitCommand(["--git-dir", publishedPath(repo.id), "show", `${published!.sha}:second.bin`]);
      expect(stored.equals(media)).toBe(true);

      const setup = await effectiveAppSetup(ctx.db, { accountId: repo.accountId, userId: "user_pawel" }, repo.id);
      expect(setup.installCommand).toBe("pnpm install --frozen-lockfile");
      expect(setup.processes).toMatchObject([{ command: "pnpm run start", port: 4321 }]);
      expect(setup.configuration?.secrets).toMatchObject([{ name: "STRIPE_SECRET_KEY" }]);
      const detected = await trpc(ctx.app, pawel, "query", "repos.appSetup", { repoId: repo.id });
      expect(detected.data.configuration.secrets).toMatchObject([{ name: "STRIPE_SECRET_KEY" }]);
      const listed = await trpc(ctx.app, pawel, "query", "agents.files", {
        workspaceId: created.workspaceId,
        repo: repo.slug,
        limit: 100,
      });
      expect(listed.data.entries).toHaveLength(Object.keys(files).length);
      const text = await trpc(ctx.app, pawel, "query", "agents.file", {
        workspaceId: created.workspaceId,
        repo: repo.slug,
        path: "z-server.mjs",
      });
      expect(text.data.content).toBe(source);
      const binary = await trpc(ctx.app, pawel, "query", "agents.file", {
        workspaceId: created.workspaceId,
        repo: repo.slug,
        path: "second.bin",
      });
      expect(binary.data).toMatchObject({ kind: "binary", size: media.length });
      expect(binary.data.content).toBeUndefined();
      for (const session of [sarah, olga]) {
        expect(
          (
            await trpc(ctx.app, session, "query", "agents.file", {
              workspaceId: created.workspaceId,
              repo: repo.slug,
              path: "z-server.mjs",
            })
          ).code,
        ).toBe("NOT_FOUND");
        expect((await trpc(ctx.app, session, "query", "repos.appSetup", { repoId: repo.id })).code).toBe("NOT_FOUND");
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

it("imports two repositories, binds both to one setup agent and names their detected stacks in its prompt", async () => {
  const { remote: _remote, ...base } = input();
  const request = { ...base, remotes: ["Larkspur/siftly", "Larkspur/siftly-web"] };
  const created = await create(request);
  expect(await create(request)).toEqual(created);
  expect(created.project.imports).toHaveLength(2);
  const repos = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, created.project.id));
  expect(repos.map((repo) => repo.github).sort()).toEqual([...request.remotes].sort());
  const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, created.taskId));
  expect(task!.repos).toEqual(repos.map((repo) => repo.slug));
  importer.mockImplementation(async (remote) => ({
    ...result(),
    files: {
      "package.json": JSON.stringify({
        dependencies: remote.endsWith("-web") ? { react: "1", vite: "1" } : { fastify: "1", pg: "1" },
      }),
      "README.md": remote,
    },
  }));
  await jobs();
  await runProjectImportWork(ctx.db);
  await jobs();
  expect((await project(created.project.id)).import?.status).not.toBe("succeeded");
  let [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, created.workspaceId));
  expect((workspace!.body as WorkspaceBody).importPending).toBe(true);
  await runProjectImportWork(ctx.db);
  await jobs();
  expect((await project(created.project.id)).imports?.every((entry) => entry.status === "succeeded")).toBe(true);
  [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, created.workspaceId));
  const body = workspace!.body as WorkspaceBody;
  expect(body.repos).toEqual(repos.map((repo) => repo.slug));
  expect(body.importPending).toBeUndefined();
  for (const repo of repos) {
    const [published] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repo.id));
    expect(body.files?.[repo.slug]).toEqual({});
    expect(body.baseSha?.[repo.slug]).toBe(published!.sha);
    expect(body.fileManifest?.[repo.slug]?.["README.md"]).toMatchObject({ storage: "git", changed: false });
    const read = await trpc(ctx.app, pawel, "query", "agents.file", {
      workspaceId: created.workspaceId,
      repo: repo.slug,
      path: "README.md",
    });
    expect(read.status, read.message).toBe(200);
    expect(read.data.content).toBe(repo.github);
  }
  const prompt = await velticPrompt(ctx.db, workspace!);
  expect(prompt).toContain("siftly · Fastify · Postgres");
  expect(prompt).toContain("siftly-web · React · Vite");
  expect(importer).toHaveBeenCalledTimes(2);
  expect(
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.projectId, created.project.id)),
  ).toHaveLength(1);
});

it("preserves a successful sibling import and retries only the failed repository before starting setup", async () => {
  const { remote: _remote, ...base } = input();
  const created = await create({ ...base, remotes: ["Larkspur/siftly", "Larkspur/siftly-web"] });
  importer.mockImplementation(async (remote) => {
    if (remote === "Larkspur/siftly") throw new Error("provider secret must stay private");
    return result();
  });
  await jobs();
  await runProjectImportWork(ctx.db);
  await runProjectImportWork(ctx.db);
  await jobs();
  const progress = await project(created.project.id);
  const failed = progress.imports!.find((entry) => entry.status === "failed")!;
  const succeeded = progress.imports!.find((entry) => entry.status === "succeeded")!;
  expect(progress.import?.status).toBe("failed");
  expect(JSON.stringify(progress.imports)).not.toContain("provider secret");
  expect(
    (await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: created.workspaceId })).data.body.importPending,
  ).toBe(true);
  const request = {
    projectId: created.project.id,
    repositoryId: failed.repositoryId,
    expectedRevision: failed.revision,
    idempotencyKey: key(),
  };
  const retry = await trpc(ctx.app, pawel, "mutation", "projects.retryImport", request);
  expect(retry.status, retry.message).toBe(200);
  expect((await trpc(ctx.app, pawel, "mutation", "projects.retryImport", request)).data).toEqual(retry.data);
  importer.mockResolvedValue(result());
  await jobs();
  await runProjectImportWork(ctx.db);
  await jobs();
  const complete = await project(created.project.id);
  expect(complete.import?.status).toBe("succeeded");
  expect(complete.imports!.find((entry) => entry.repositoryId === succeeded.repositoryId)).toEqual(succeeded);
  expect(complete.imports!.find((entry) => entry.repositoryId === failed.repositoryId)?.attempt).toBe(2);
  expect(importer.mock.calls.filter(([remote]) => remote === "Larkspur/siftly-web")).toHaveLength(1);
  expect(
    (await trpc(ctx.app, pawel, "query", "agents.get", { workspaceId: created.workspaceId })).data.body.importPending,
  ).toBeUndefined();
});

it("adds several repositories with the same durable jobs while preserving the existing board and rejecting duplicates", async () => {
  const created = await create();
  importer.mockResolvedValue(result());
  await jobs();
  await runProjectImportWork(ctx.db);
  await jobs();
  const initial = (await project(created.project.id)).import;
  const request = {
    projectId: created.project.id,
    remotes: ["Larkspur/siftly-web", "Larkspur/siftly-docs"],
    idempotencyKey: key(),
  };
  const response = await trpc(ctx.app, pawel, "mutation", "repos.import", request);
  expect(response.status, response.message).toBe(200);
  expect(response.data as Repository[]).toHaveLength(2);
  expect((await trpc(ctx.app, pawel, "mutation", "repos.import", request)).data).toEqual(response.data);
  expect((await project(created.project.id)).imports).toHaveLength(3);
  expect((await project(created.project.id)).import).toEqual(initial);
  const pending = await ctx.db
    .select()
    .from(schema.projectImports)
    .where(eq(schema.projectImports.projectId, created.project.id));
  expect(pending.filter((row) => !row.workspaceId)).toHaveLength(2);
  expect(
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.projectId, created.project.id)),
  ).toHaveLength(1);
  const duplicate = await trpc(ctx.app, pawel, "mutation", "repos.import", { ...request, idempotencyKey: key() });
  expect(duplicate.code).toBe("BAD_REQUEST");
  expect(duplicate.message).toContain("already in the project");
  for (const session of [sarah, olga])
    expect((await trpc(ctx.app, session, "mutation", "repos.import", { ...request, idempotencyKey: key() })).code).toBe(
      "NOT_FOUND",
    );
  await jobs();
  await Promise.all([runProjectImportWork(ctx.db), runProjectImportWork(ctx.db)]);
  await jobs();
  expect((await project(created.project.id)).imports?.every((entry) => entry.status === "succeeded")).toBe(true);
  expect(
    await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, created.project.id)),
  ).toHaveLength(3);
  expect(importer).toHaveBeenCalledTimes(3);
});

it("recovers legacy progress and queued jobs after more repositories are added, including a legacy retry", async () => {
  const created = await create();
  const [original] = await ctx.db
    .select()
    .from(schema.projectImports)
    .where(eq(schema.projectImports.projectId, created.project.id));
  const legacyProgress = { ...original!.progress };
  delete legacyProgress.repositoryId;
  await ctx.db
    .update(schema.projectImports)
    .set({ progress: legacyProgress })
    .where(eq(schema.projectImports.repositoryId, original!.repositoryId));
  await ctx.db
    .update(schema.projects)
    .set({
      settings: sql`(${schema.projects.settings} - 'imports' - 'initialImportIds') || ${JSON.stringify({ import: legacyProgress })}::jsonb`,
    })
    .where(eq(schema.projects.id, created.project.id));
  await ctx.db
    .update(schema.jobs)
    .set({ payload: sql`${schema.jobs.payload} - 'repositoryId'` })
    .where(
      and(eq(schema.jobs.kind, "projects.import"), sql`${schema.jobs.payload}->>'projectId' = ${created.project.id}`),
    );
  const added = await trpc(ctx.app, pawel, "mutation", "repos.import", {
    projectId: created.project.id,
    remotes: ["Larkspur/siftly-web"],
    idempotencyKey: key(),
  });
  expect(added.status, added.message).toBe(200);
  importer.mockImplementation(async (remote) => {
    if (remote === "Larkspur/siftly") throw new Error("legacy failure");
    return result();
  });
  await jobs();
  await runProjectImportWork(ctx.db);
  await runProjectImportWork(ctx.db);
  await jobs();
  const progress = await project(created.project.id);
  expect(progress.import?.status).toBe("failed");
  expect(progress.import?.repositoryId).toBe(original!.repositoryId);
  const retry = await trpc(ctx.app, pawel, "mutation", "projects.retryImport", {
    projectId: created.project.id,
    expectedRevision: progress.import!.revision,
    idempotencyKey: key(),
  });
  expect(retry.status, retry.message).toBe(200);
  importer.mockResolvedValue(result());
  await jobs();
  await runProjectImportWork(ctx.db);
  await jobs();
  expect((await project(created.project.id)).import?.status).toBe("succeeded");
  expect((await project(created.project.id)).imports?.every((entry) => entry.status === "succeeded")).toBe(true);
});
