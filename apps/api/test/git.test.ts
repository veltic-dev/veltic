import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import {
  backfillGit,
  ensurePrivate,
  git,
  gitCommand,
  head,
  hydrateRepository,
  privatePath,
  publishedPath,
  publishToMain,
} from "@veltic/gitsvc";
import { and, eq } from "drizzle-orm";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let sarah: Session;
let origin: string;
let repo: typeof schema.repositories.$inferSelect;
let workspace: typeof schema.agentWorkspaces.$inferSelect;
let otherWorkspace: typeof schema.agentWorkspaces.$inferSelect;
let token: string;
let otherToken: string;
let client: string;
const request = (session: Session, op: string, input: object) =>
  trpc(ctx.app, session, "mutation", op, { ...input, idempotencyKey: key() });
const scope = () => ({ repoId: repo.id, workspaceId: workspace.id, expectedRevision: workspace.revision });
const gitHttp = (auth: string, args: string[], dir = client, protocol = 2) =>
  gitCommand(["-c", `http.extraHeader=Authorization: Bearer ${auth}`, "-c", `protocol.version=${protocol}`, ...args], {
    cwd: dir,
    env: { GIT_TERMINAL_PROMPT: "0" },
  });

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  sarah = await signIn(ctx.app, "sarah");
  repo = (await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web")))[0]!;
  workspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "email-signin"))
  )[0]!;
  otherWorkspace = (
    await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, "sarah-webhooks"))
  )[0]!;
  // Both owners get independent work repositories for this shared repository.
  const otherBody = otherWorkspace.body as { repos: string[] };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...otherBody, repos: [...new Set([...otherBody.repos, repo.slug])] } })
    .where(eq(schema.agentWorkspaces.id, otherWorkspace.id));
  const issued = await request(pawel, "git.issueToken", scope());
  if (issued.status !== 200) throw new Error(issued.message);
  token = issued.data.token;
  const other = await request(sarah, "git.issueToken", {
    repoId: repo.id,
    workspaceId: otherWorkspace.id,
    expectedRevision: otherWorkspace.revision,
  });
  if (other.status !== 200) throw new Error(other.message);
  otherToken = other.data.token;
  origin = await ctx.app.listen({ host: "127.0.0.1", port: 0 });
  client = await mkdtemp(path.join(tmpdir(), "veltic-git-client-"));
  await gitHttp(token, ["clone", `${origin}/git/${repo.id}/w/${workspace.id}.git`, client]);
  await gitCommand(["config", "user.name", "Private worker"], { cwd: client });
  await gitCommand(["config", "user.email", "private@example.com"], { cwd: client });
}, 60_000);
afterAll(async () => {
  await ctx?.stop();
  if (client) await rm(client, { recursive: true, force: true });
});

it("serves real published objects to member sessions and rejects unsigned and foreign fetches", async () => {
  for (const protocol of [0, 2]) {
    const advertisement = await ctx.app.inject({
      url: `/git/${repo.id}.git/info/refs?service=git-upload-pack`,
      headers: { authorization: `Bearer ${pawel.token}`, ...(protocol === 2 ? { "git-protocol": "version=2" } : {}) },
    });
    expect(advertisement.statusCode).toBe(200);
    expect(advertisement.rawPayload.includes(Buffer.from("version 2\n"))).toBe(protocol === 2);
    const fetched = await gitHttp(pawel.token, ["ls-remote", `${origin}/git/${repo.id}.git`], client, protocol);
    expect(fetched.toString()).toContain(repo.sha);
  }
  const ferryman = (
    await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "ferryman-core"))
  )[0]!;
  await expect(gitHttp(sarah.token, ["ls-remote", `${origin}/git/${ferryman.id}.git`])).rejects.toThrow(/.+/);
  await expect(gitHttp(otherToken, ["ls-remote", `${origin}/git/${repo.id}/w/${workspace.id}.git`])).rejects.toThrow(
    /.+/,
  );
  const unsigned = await ctx.app.inject(`/git/${repo.id}.git/info/refs?service=git-upload-pack`);
  expect(unsigned.statusCode).toBe(401);
});

it("issues read-only clone credentials for published history that Git asks for and that revoke on their own", async () => {
  const issued = await request(pawel, "git.issueCloneToken", scope());
  expect(issued.status, issued.message).toBe(200);
  const clone = issued.data.token as string;
  expect(clone).toMatch(/^vgc_/);
  const operations = await ctx.db.select().from(schema.operations);
  expect(JSON.stringify(operations)).not.toContain(clone);
  expect((await request(sarah, "git.issueCloneToken", scope())).status).toBe(404);
  /* The documented flow: a URL without the secret, and Git asking for the password. */
  const dir = await mkdtemp(path.join(tmpdir(), "veltic-git-clone-"));
  try {
    const askpass = path.join(dir, "askpass.sh");
    await writeFile(askpass, '#!/bin/sh\nprintf "%s\\n" "$VELTIC_CLONE_TOKEN"\n');
    await chmod(askpass, 0o755);
    const url = `${origin.replace("http://", "http://veltic@")}/git/${repo.id}.git`;
    await gitCommand(["clone", url, path.join(dir, "copy")], {
      env: { GIT_ASKPASS: askpass, VELTIC_CLONE_TOKEN: clone, GIT_TERMINAL_PROMPT: "0" },
    });
    const cloned = await gitCommand(["rev-parse", "HEAD"], { cwd: path.join(dir, "copy") });
    expect(cloned.toString().trim()).toBe(repo.sha);
    expect(await readFile(path.join(dir, "copy", ".git", "config"), "utf8")).not.toContain(clone);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const refs = (await gitHttp(clone, ["ls-remote", `${origin}/git/${repo.id}.git`])).toString();
  const names = refs
    .trim()
    .split("\n")
    .map((line) => line.split("\t")[1]);
  expect(names).toContain(`refs/heads/${repo.branch}`);
  expect(names.filter((name) => name !== "HEAD" && name !== `refs/heads/${repo.branch}`)).toEqual([]);
  /* Never a push, never the agent's private repository, never as a workspace credential. */
  const push = await ctx.app.inject({
    method: "POST",
    url: `/git/${repo.id}.git/git-receive-pack`,
    headers: { authorization: `Bearer ${clone}`, "content-type": "application/x-git-receive-pack-request" },
    payload: Buffer.from("0000"),
  });
  expect(push.statusCode).toBe(403);
  const pushAdvert = await ctx.app.inject({
    url: `/git/${repo.id}.git/info/refs?service=git-receive-pack`,
    headers: { authorization: `Bearer ${clone}` },
  });
  expect(pushAdvert.statusCode).toBe(403);
  for (const presented of [clone, `vg_${clone.slice(4)}`]) {
    const privateRefs = await ctx.app.inject({
      url: `/git/${repo.id}/w/${workspace.id}.git/info/refs?service=git-upload-pack`,
      headers: { authorization: `Bearer ${presented}` },
    });
    expect(privateRefs.statusCode).toBe(404);
  }
  /* Revoking clone credentials leaves the agent's own credential working. */
  const revoked = await request(pawel, "git.revokeCloneTokens", scope());
  expect(revoked.data).toEqual({ revoked: true });
  await expect(gitHttp(clone, ["ls-remote", `${origin}/git/${repo.id}.git`])).rejects.toThrow(/.+/);
  await gitHttp(token, ["ls-remote", `${origin}/git/${repo.id}/w/${workspace.id}.git`]);
});

let secretSha: string;
it("accepts private work pushes and rejects crafted published, protected and review ref creation", async () => {
  await writeFile(path.join(client, "private.txt"), "private-object-marker\n");
  await gitCommand(["add", "private.txt"], { cwd: client });
  await gitCommand(["-c", "user.name=Worker", "-c", "user.email=w@example.com", "commit", "-m", "Private work"], {
    cwd: client,
  });
  secretSha = (await gitCommand(["rev-parse", "HEAD"], { cwd: client })).toString().trim();
  await gitHttp(token, ["push", "origin", "HEAD:refs/heads/work/main"]);
  expect(await git(privatePath(repo.id, workspace.id), "show", `${secretSha}:private.txt`)).toBe(
    "private-object-marker",
  );
  for (const ref of ["refs/heads/main", "refs/heads/evil", "refs/reviews/injected", "refs/tags/main"]) {
    await expect(gitHttp(token, ["push", "origin", `HEAD:${ref}`])).rejects.toThrow(
      /pre-receive hook declined|deny updating a hidden ref/,
    );
  }
  for (const ref of ["refs/heads/main", "refs/heads/crafted"]) {
    await expect(gitHttp(token, ["push", `${origin}/git/${repo.id}.git`, `HEAD:${ref}`])).rejects.toThrow(/403/);
  }
  const rpc = await ctx.app.inject({
    method: "POST",
    url: `/git/${repo.id}.git/git-receive-pack`,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/x-git-receive-pack-request" },
    payload: Buffer.from("0000"),
  });
  expect(rpc.statusCode).toBe(403);
  expect(await head(publishedPath(repo.id), repo.branch)).toBe(repo.sha);
});

it("proves fetch-by-SHA isolation over protocols v0 and v2 even with permissive upload-pack settings", async () => {
  const victim = privatePath(repo.id, workspace.id);
  const blob = await git(victim, "rev-parse", `${secretSha}:private.txt`);
  const attacker = await ensurePrivate(repo.id, otherWorkspace.id, repo.branch);
  for (const dir of [publishedPath(repo.id), attacker]) {
    await git(dir, "config", "uploadpack.allowAnySHA1InWant", "true");
    await git(dir, "config", "uploadpack.allowReachableSHA1InWant", "true");
    for (const protocol of [0, 2]) {
      const target = await mkdtemp(path.join(tmpdir(), "veltic-git-attack-"));
      try {
        await gitCommand(["init", target]);
        const url =
          dir === attacker ? `${origin}/git/${repo.id}/w/${otherWorkspace.id}.git` : `${origin}/git/${repo.id}.git`;
        for (const object of [secretSha, blob])
          await expect(gitHttp(otherToken, ["fetch", url, object], target, protocol)).rejects.toThrow(
            /not our ref|unadvertised object|does not allow request/,
          );
      } finally {
        await rm(target, { recursive: true, force: true });
      }
    }
    await expect(git(dir, "cat-file", "-t", secretSha)).rejects.toThrow(/could not get object info/);
  }
  expect(await readFile(path.join(victim, "objects/info/alternates"), "utf8")).toBe(
    `${publishedPath(repo.id)}/objects\n`,
  );
  await expect(readFile(path.join(publishedPath(repo.id), "objects/info/alternates"))).rejects.toThrow(/ENOENT/);
});

it("prevents file, diff and blame APIs from reading another workspace's private objects", async () => {
  for (const kind of ["file", "diff", "blame"]) {
    const input = { repoId: repo.id, kind, file: "private.txt", revision: secretSha };
    const result = await trpc(ctx.app, sarah, "query", "git.inspect", input);
    expect(result.status).toBe(404);
    expect(result.data).toBeUndefined();
  }
  const files = await trpc(ctx.app, sarah, "query", "repos.get", { repoId: repo.id });
  expect(files.data.files["private.txt"]).toBeUndefined();
  const inspect = await trpc(ctx.app, sarah, "query", "git.inspect", {
    repoId: repo.id,
    kind: "blame",
    file: "README.md",
  });
  expect(inspect.status).toBe(200);
  expect(inspect.data.sha).toBe(repo.sha);
});

it("backfills twice without losing DB content, work or real commits and ignores poisoned file caches", async () => {
  const before = await git(privatePath(repo.id, workspace.id), "rev-parse", "refs/heads/work/main");
  await backfillGit(ctx.db);
  await backfillGit(ctx.db);
  expect(await head(publishedPath(repo.id), repo.branch)).toBe(repo.sha);
  expect(await git(privatePath(repo.id, workspace.id), "rev-parse", "refs/heads/work/main")).toBe(before);
  await ctx.db
    .update(schema.repositories)
    .set({ files: { "private.txt": "poisoned-cache" } })
    .where(eq(schema.repositories.id, repo.id));
  const result = await trpc(ctx.app, pawel, "query", "repos.get", { repoId: repo.id });
  expect(result.data.files["private.txt"]).toBeUndefined();
  expect(result.data.files["README.md"]).toBeDefined();
});

it("issues credentials idempotently, checks revisions, rejects cross-owner issuance, and revokes access immediately", async () => {
  const input = { ...scope(), idempotencyKey: key() };
  const one = await trpc(ctx.app, pawel, "mutation", "git.issueToken", input);
  const retry = await trpc(ctx.app, pawel, "mutation", "git.issueToken", input);
  expect(retry.data).toEqual(one.data);
  expect((await request(pawel, "git.issueToken", { ...scope(), expectedRevision: 999 })).status).toBe(412);
  expect((await request(sarah, "git.issueToken", scope())).status).toBe(404);
  const controlPlane = await ctx.app.inject({
    method: "POST",
    url: "/v1/shared-changes/00000000-0000-0000-0000-000000000000/merge",
    headers: {
      authorization: `Bearer ${token}`,
      "idempotency-key": key(),
      "if-match": "0",
      "content-type": "application/json",
    },
    payload: {},
  });
  expect(controlPlane.statusCode).toBe(401);
  const revoked = await request(pawel, "git.revokeTokens", scope());
  expect(revoked.data).toEqual({ revoked: true });
  await expect(gitHttp(token, ["ls-remote", `${origin}/git/${repo.id}.git`])).rejects.toThrow(/.+/);
  await expect(
    gitHttp(one.data.token, ["ls-remote", `${origin}/git/${repo.id}/w/${workspace.id}.git`]),
  ).rejects.toThrow(/.+/);
  await gitHttp(otherToken, ["ls-remote", `${origin}/git/${repo.id}.git`]);
});

it("expires credentials and applies membership removal to existing workspace credentials", async () => {
  await ctx.db
    .update(schema.gitTokens)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.gitTokens.workspaceId, otherWorkspace.id));
  await expect(gitHttp(otherToken, ["ls-remote", `${origin}/git/${repo.id}.git`])).rejects.toThrow(/.+/);
  const issued = await request(sarah, "git.issueToken", {
    repoId: repo.id,
    workspaceId: otherWorkspace.id,
    expectedRevision: otherWorkspace.revision,
  });
  await ctx.db
    .delete(schema.projectMembers)
    .where(
      and(eq(schema.projectMembers.projectId, repo.projectId), eq(schema.projectMembers.userId, SEED_USERS.sarah.id)),
    );
  await expect(gitHttp(issued.data.token, ["ls-remote", `${origin}/git/${repo.id}.git`])).resolves.toBeDefined();
  await ctx.db
    .delete(schema.teamMembers)
    .where(and(eq(schema.teamMembers.accountId, repo.accountId), eq(schema.teamMembers.userId, SEED_USERS.sarah.id)));
  await expect(gitHttp(issued.data.token, ["ls-remote", `${origin}/git/${repo.id}.git`])).rejects.toThrow(/.+/);
});

it("shares an immutable selected commit, merges only its public ancestry, and rejects a moved base", async () => {
  const { runDueJobs } = await import("@veltic/db");
  const { jobHandlers } = await import("../src/jobs.ts");
  const disk = await hydrateRepository(ctx.db, repo);
  const task = (await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.key, "LUM-24")))[0]!;
  const old = workspace.body as { repos: string[]; files: Record<string, Record<string, string>> };
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...old,
        repos: [repo.slug],
        baseSha: { [repo.slug]: disk.sha },
        files: {
          [repo.slug]: {
            ...(disk.files as Record<string, string>),
            "selected.txt": "selected-review-content\n",
            "unselected.txt": "never-publish\n",
          },
        },
      },
    })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  const shared = await request(pawel, "board.shareChanges", {
    workspaceId: workspace.id,
    taskId: task.id,
    files: [{ repo: repo.slug, file: "selected.txt" }],
  });
  expect(shared.status, shared.message).toBe(200);
  const stored = (
    await ctx.db.select().from(schema.sharedChanges).where(eq(schema.sharedChanges.id, shared.data.id))
  )[0]!;
  const body = stored.body as { gitSnapshots: Record<string, { sha: string; base: string; ref: string }> };
  const snapshot = body.gitSnapshots[repo.slug]!;
  expect(snapshot.sha).toMatch(/^[0-9a-f]{40}$/);
  expect(await git(privatePath(repo.id, workspace.id), "rev-parse", `${snapshot.sha}^`)).toBe(disk.sha);
  await expect(git(privatePath(repo.id, workspace.id), "show", `${snapshot.sha}:private.txt`)).rejects.toThrow(
    /does not exist/,
  );
  await expect(git(privatePath(repo.id, workspace.id), "show", `${snapshot.sha}:unselected.txt`)).rejects.toThrow(
    /does not exist/,
  );
  expect(await head(publishedPath(repo.id), repo.branch)).toBe(disk.sha);
  const merge = await request(pawel, "board.merge", {
    shareId: shared.data.id,
    expectedRevision: shared.data.revision,
  });
  expect(merge.status, merge.message).toBe(200);
  const [approved] = await ctx.db
    .select()
    .from(schema.sharedChanges)
    .where(eq(schema.sharedChanges.id, shared.data.id));
  type MergeMetadata = NonNullable<NonNullable<Parameters<typeof publishToMain>[4]>["metadata"]>;
  const metadata = (approved!.body as { merge: { metadata: MergeMetadata } }).merge.metadata;
  await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000));
  const publishedSha = await head(publishedPath(repo.id), repo.branch);
  expect(await git(publishedPath(repo.id), "rev-parse", `${publishedSha}^{tree}`)).toBe(
    await git(privatePath(repo.id, workspace.id), "rev-parse", `${snapshot.sha}^{tree}`),
  );
  expect(await git(publishedPath(repo.id), "rev-parse", `${publishedSha}^`)).toBe(disk.sha);
  expect(await git(publishedPath(repo.id), "show", "-s", "--format=%an%n%ae", publishedSha)).toBe(
    await git(privatePath(repo.id, workspace.id), "show", "-s", "--format=%an%n%ae", snapshot.sha),
  );
  expect(await git(publishedPath(repo.id), "show", "-s", "--format=%cn%n%ce", publishedSha)).toBe(
    [metadata.frozenCommitter!.name, metadata.frozenCommitter!.email].join("\n"),
  );
  expect(await git(publishedPath(repo.id), "show", "-s", "--format=%s", publishedSha)).toBe(
    `${task.key}: ${task.title} (#review ${shared.data.id})`,
  );
  expect(await git(publishedPath(repo.id), "show", `${snapshot.sha}:selected.txt`)).toBe("selected-review-content");
  await expect(git(publishedPath(repo.id), "cat-file", "-t", secretSha)).rejects.toThrow(/could not get object info/);
  // Simulate a DB rollback after the disk CAS, then retry publication with the same immutable commit.
  const retry = await ctx.db.transaction((tx) =>
    publishToMain(
      tx,
      repo.accountId,
      repo.id,
      { "selected.txt": "selected-review-content\n" },
      { expectedHead: disk.sha, snapshot: { ...snapshot, repoId: repo.id, workspaceId: workspace.id }, metadata },
    ),
  );
  expect(retry.sha).toBe(publishedSha);
  const second = await request(pawel, "board.shareChanges", {
    workspaceId: workspace.id,
    taskId: task.id,
    files: [{ repo: repo.slug, file: "unselected.txt" }],
  });
  expect(second.status, second.message).toBe(200);
  expect(second.data).toMatchObject({ stale: false, blocked: "" });
  await publishToMain(
    ctx.db,
    repo.accountId,
    repo.id,
    { "another-owner.txt": "main moved again\n" },
    { expectedHead: publishedSha },
  );
  const moved = await request(pawel, "board.merge", {
    shareId: second.data.id,
    expectedRevision: second.data.revision,
  });
  expect(moved.status).toBe(400);
  expect(moved.message).toContain("Project main changed since this snapshot");
});

it("backfills legacy Git caches idempotently while preserving content and historical revisions", async () => {
  const [legacy] = await ctx.db
    .insert(schema.repositories)
    .values({
      accountId: repo.accountId,
      projectId: repo.projectId,
      name: "legacy",
      slug: "legacy-backfill",
      sha: "abc1234",
      files: { "saved.txt": "retained database content\n" },
      settings: {
        mainHistory: { def5678: { "saved.txt": "older published content\n", "removed.txt": "historical only" } },
        custom: "preserve",
      },
    })
    .returning();
  if (!legacy) throw new Error("Missing legacy repository");
  await backfillGit(ctx.db);
  const [first] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, legacy.id));
  await backfillGit(ctx.db);
  const [after] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.id, legacy.id));
  expect(after).toEqual(first);
  expect(after).toMatchObject({
    ...legacy,
    sha: expect.stringMatching(/^[0-9a-f]{40}$/),
    settings: expect.objectContaining(legacy.settings as Record<string, unknown>),
  });
  const real = await hydrateRepository(ctx.db, legacy);
  expect(real.sha).toMatch(/^[0-9a-f]{40}$/);
  expect(real.files).toEqual(legacy.files);
  expect((real.files as Record<string, string>)["removed.txt"]).toBeUndefined();
  const aliases = (real.settings as { gitAliases: Record<string, string> }).gitAliases;
  expect(await git(publishedPath(legacy.id), "show", `${aliases.def5678}:saved.txt`)).toBe("older published content");
  for (const kind of ["file", "diff", "blame"]) {
    const result = await trpc(ctx.app, pawel, "query", "git.inspect", {
      repoId: legacy.id,
      kind,
      file: "saved.txt",
      from: aliases.def5678,
    });
    expect(result.status, result.message).toBe(200);
    expect(result.data.text).toContain("retained database content");
  }
});
