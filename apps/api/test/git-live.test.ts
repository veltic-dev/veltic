import { schema } from "@veltic/db";
import { Agentd } from "@veltic/sandbox";
import { git, privatePath, publishedPath } from "@veltic/gitsvc";
import { eq } from "drizzle-orm";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc } from "./helpers.ts";
import { buildSandboxServer } from "../src/sandbox-server.ts";

const AGENTD_DIR = new URL("../../../packages/sandbox/agentd/", import.meta.url).pathname;
let ctx: Awaited<ReturnType<typeof startApp>>;
let internal: Awaited<ReturnType<typeof buildSandboxServer>>;
let daemon: ChildProcess;
let root: string;
let agentd: Agentd;
let input: Parameters<Agentd["hostedRepo"]>[0];
let repoId: string;
let workspaceId: string;
let sha: string;
beforeAll(async () => {
  ctx = await startApp();
  const session = await signIn(ctx.app, "pawel");
  const repo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web")))[0]!;
  const workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "email-signin"))
  )[0]!;
  repoId = repo.id;
  workspaceId = workspace.id;
  sha = repo.sha;
  const result = await trpc(ctx.app, session, "mutation", "git.issueToken", {
    repoId,
    workspaceId,
    expectedRevision: workspace.revision,
    idempotencyKey: key(),
  });
  if (result.status !== 200) throw new Error(result.message);
  internal = await buildSandboxServer(ctx.db);
  const origin = await internal.listen({ port: 0, host: "127.0.0.1" });
  root = await mkdtemp(path.join(tmpdir(), "veltic-git-agentd-"));
  const temporary = http.createServer();
  temporary.listen(0, "127.0.0.1");
  await once(temporary, "listening");
  const address = temporary.address();
  if (!address || typeof address === "string") throw new Error("No port");
  await new Promise<void>((resolve) => temporary.close(() => resolve()));
  daemon = spawn(process.execPath, [path.join(AGENTD_DIR, "agentd.mjs")], {
    env: {
      ...process.env,
      VELTIC_AGENTD_PORT: String(address.port),
      VELTIC_AGENTD_HOST: "127.0.0.1",
      VELTIC_HOST: "1",
      VELTIC_ROOT: root,
      VELTIC_AGENTD_DIR: AGENTD_DIR,
      VELTIC_AGENTD_SOCKET: path.join(root, "agentd.sock"),
      VELTIC_AGENTD_TOKEN: "test-only",
    },
    stdio: "ignore",
  });
  agentd = new Agentd(
    { driver: "local", externalId: "git-test", url: `http://127.0.0.1:${address.port}`, headers: {} },
    "test-only",
  );
  await agentd.ready(10_000);
  input = {
    repo: repo.slug,
    publishedUrl: `${origin}/git/${repoId}.git`,
    privateUrl: `${origin}/git/${repoId}/w/${workspaceId}.git`,
    token: result.data.token,
    base: sha,
  };
}, 60_000);
afterAll(async () => {
  if (daemon && daemon.exitCode === null) {
    const done = once(daemon, "exit");
    daemon.kill("SIGTERM");
    await done;
  }
  await internal?.close();
  await ctx?.stop();
  if (root) await rm(root, { recursive: true, force: true });
});

it("clones Veltic Git, pushes private work, restores committed files, and keeps its published base", async () => {
  expect(await agentd.hostedRepo(input)).toMatchObject({ ok: true });
  expect((await agentd.exec("git remote get-url origin", { cwd: input.repo })).stdout.trim()).toBe(input.privateUrl);
  await agentd.writeFiles({ [`${input.repo}/retained.txt`]: "private durable checkpoint\n" });
  await agentd.syncGit(input.repo);
  const privateSha = await git(privatePath(repoId, workspaceId), "rev-parse", "refs/heads/work/main");
  expect(await git(privatePath(repoId, workspaceId), "show", `${privateSha}:retained.txt`)).toBe(
    "private durable checkpoint",
  );
  await expect(git(publishedPath(repoId), "cat-file", "-t", privateSha)).rejects.toThrow(/could not get object info/);
  await rm(path.join(root, input.repo), { recursive: true, force: true });
  expect(await agentd.hostedRepo(input)).toMatchObject({ restored: true });
  expect(await readFile(path.join(root, input.repo, "retained.txt"), "utf8")).toBe("private durable checkpoint\n");
  const changes = await agentd.changes(input.repo);
  expect(changes.changed["retained.txt"]).toBe("private durable checkpoint\n");
  expect((await agentd.exec("git rev-parse veltic-base", { cwd: input.repo })).stdout.trim()).toBe(sha);
});

it("checks out saved work into a new volume where secret files were delivered before the clone", async () => {
  await rm(path.join(root, input.repo), { recursive: true, force: true });
  await agentd.writeFiles(
    { [`${input.repo}/.git/info/exclude`]: ".env.local\n", [`${input.repo}/.env.local`]: "KEY=delivered\n" },
    { mode: 0o600 },
  );
  await agentd.hostedRepo(input);
  expect(await readFile(path.join(root, input.repo, "retained.txt"), "utf8")).toBe("private durable checkpoint\n");
  expect(await readFile(path.join(root, input.repo, ".env.local"), "utf8")).toBe("KEY=delivered\n");
  await agentd.syncGit(input.repo);
  const privateSha = await git(privatePath(repoId, workspaceId), "rev-parse", "refs/heads/work/main");
  expect(await git(privatePath(repoId, workspaceId), "show", `${privateSha}:retained.txt`)).toBe(
    "private durable checkpoint",
  );
  expect(await git(privatePath(repoId, workspaceId), "ls-tree", "--name-only", privateSha)).not.toContain(".env.local");
});

it("adopts a retained sandbox without deleting its working files or old Git database", async () => {
  const adopted = { ...input, repo: "retained-repo" };
  await agentd.seed(adopted.repo, { "old.txt": "retained local file\n" });
  await agentd.hostedRepo(adopted);
  expect(await readFile(path.join(root, adopted.repo, "old.txt"), "utf8")).toBe("retained local file\n");
  expect((await agentd.exec("find .veltic/git-backups -name HEAD", { cwd: "." })).stdout).toContain("HEAD");
  await agentd.syncGit(adopted.repo);
  const privateSha = await git(privatePath(repoId, workspaceId), "rev-parse", "refs/heads/work/main");
  expect(await git(privatePath(repoId, workspaceId), "show", `${privateSha}:old.txt`)).toBe("retained local file");
});

it("discards conflicting tracked changes only when reset is explicitly requested", async () => {
  await agentd.writeFiles({ [`${input.repo}/README.md`]: "conflicting private edit\n" });
  await agentd.hostedRepo({ ...input, reset: true });
  expect((await agentd.exec("git rev-parse HEAD", { cwd: input.repo })).stdout.trim()).toBe(sha);
  expect(await readFile(path.join(root, input.repo, "README.md"), "utf8")).not.toContain("conflicting private edit");
});

it("restores DB-only private work at its historical base after published main advances", async () => {
  const { publishToMain } = await import("@veltic/gitsvc");
  const repo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, repoId)))[0]!;
  const oldFiles = repo.files as Record<string, string>;
  await ctx.db.transaction((tx) =>
    publishToMain(tx, repo.accountId, repoId, { "README.md": "newer published README\n" }, { expectedHead: sha }),
  );
  const [workspace] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: repo.accountId,
      projectId: repo.projectId,
      ownerUserId: "user_pawel",
      slug: "historical-private",
      name: "Historical work",
      status: "paused",
      model: "mock",
      body: {
        repos: [repo.slug],
        baseSha: { [repo.slug]: sha },
        files: { [repo.slug]: { ...oldFiles, "cached.txt": "DB-only retained private work\n" } },
      },
    })
    .returning();
  if (!workspace) throw new Error("No workspace");
  const session = await signIn(ctx.app, "pawel");
  const result = await trpc(ctx.app, session, "mutation", "git.issueToken", {
    repoId,
    workspaceId: workspace.id,
    expectedRevision: 0,
    idempotencyKey: key(),
  });
  expect(result.status, result.message).toBe(200);
  const privateSha = await git(privatePath(repoId, workspace.id), "rev-parse", "refs/heads/work/main");
  expect(await git(privatePath(repoId, workspace.id), "rev-parse", `${privateSha}^`)).toBe(sha);
  const historical = {
    ...input,
    repo: "historical",
    token: result.data.token,
    privateUrl: input.privateUrl.replace(workspaceId, workspace.id),
  };
  await agentd.hostedRepo(historical);
  expect(await readFile(path.join(root, "historical/cached.txt"), "utf8")).toBe("DB-only retained private work\n");
  expect(await readFile(path.join(root, "historical/README.md"), "utf8")).toBe(oldFiles["README.md"]);
});

it("resets a retained checkout on its first hosted adoption when explicitly requested", async () => {
  const adopted = { ...input, repo: "discard-first-adoption", reset: true };
  await agentd.seed(adopted.repo, { "discarded.txt": "discard this attempt\n" });
  await agentd.hostedRepo(adopted);
  await expect(readFile(path.join(root, adopted.repo, "discarded.txt"))).rejects.toThrow(/ENOENT/);
  expect((await agentd.exec("git rev-parse HEAD", { cwd: adopted.repo })).stdout.trim()).toBe(sha);
});

it("keeps scoped credentials out of clone failure messages", async () => {
  const rejected = "vg_invalid-secret-never-log";
  const failure = await agentd
    .hostedRepo({ ...input, repo: "failed-clone", token: rejected })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).not.toContain(rejected);
});
