import { compactWorkspaceFiles } from "@veltic/agents";
import { schema } from "@veltic/db";
import { hydrateRepository } from "@veltic/gitsvc";
import { encodeBinaryFile, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { authorizeProxy, previewWorkspaceColumns } from "../src/preview-server.ts";
import { issueTicket } from "@veltic/agents";
import { liveSecret } from "../src/live.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, member: Session, foreign: Session;
let workspaceId: string;
let repoSlug: string;
const PRIVATE = "workspace-file-private-value-1234";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l4cAAAAASUVORK5CYII=";

beforeAll(async () => {
  ctx = await startApp();
  [owner, member, foreign] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const ids = await loadIds(ctx.app, owner, member);
  const [template] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.projectId, ids.lumen));
  repoSlug = `files-${crypto.randomUUID()}`;
  const [created] = await ctx.db
    .insert(schema.repositories)
    .values({
      ...repo!,
      id: crypto.randomUUID(),
      slug: repoSlug,
      name: "Files fixture",
      settings: {},
      files: {
        "unchanged.txt": `Published text ${PRIVATE}`,
        "image.png": encodeBinaryFile(PNG),
        "archive.bin": encodeBinaryFile(Buffer.from([0, 255, 0, 1]).toString("base64")),
        ...Object.fromEntries(Array.from({ length: 7 }, (_, n) => [`src/${n}.ts`, `export const value = ${n};`])),
      },
    })
    .returning();
  const published = await hydrateRepository(ctx.db, created!);
  workspaceId = crypto.randomUUID();
  const body: WorkspaceBody = {
    ...(template!.body as WorkspaceBody),
    repos: [repoSlug],
    files: { [repoSlug]: { ...(published.files as Record<string, string>), "changed.txt": "Private working change" } },
    baseSha: { [repoSlug]: published.sha },
    checkpoints: [],
  };
  await compactWorkspaceFiles(ctx.db, { id: workspaceId, accountId: template!.accountId, projectId: ids.lumen }, body);
  await ctx.db.insert(schema.agentWorkspaces).values({ ...template!, id: workspaceId, slug: repoSlug, body });
  const secret = await trpc(ctx.app, owner, "mutation", "secrets.set", {
    scope: "personal",
    name: "FILES_TEST_SECRET",
    value: PRIVATE,
    mode: "app",
    hosts: [],
    idempotencyKey: key(),
  });
  if (secret.status !== 200) throw new Error(secret.message);
});
afterAll(() => ctx?.stop());

it("pages metadata without file contents and reads unchanged and changed text on demand with redaction", async () => {
  const first = await trpc(ctx.app, owner, "query", "agents.files", { workspaceId, repo: repoSlug, limit: 4 });
  expect(first.status, first.message).toBe(200);
  expect(first.data.entries).toHaveLength(4);
  expect(first.data.nextCursor).toBe(first.data.entries[3].path);
  expect(JSON.stringify(first.data)).not.toContain(PRIVATE);
  expect(first.data.entries.every((file: object) => !("content" in file))).toBe(true);
  const next = await trpc(ctx.app, owner, "query", "agents.files", {
    workspaceId,
    repo: repoSlug,
    limit: 4,
    cursor: first.data.nextCursor,
  });
  expect(next.data.entries[0].path > first.data.nextCursor).toBe(true);
  const text = await trpc(ctx.app, owner, "query", "agents.file", {
    workspaceId,
    repo: repoSlug,
    path: "unchanged.txt",
  });
  expect(text.status, text.message).toBe(200);
  expect(text.data).toMatchObject({
    path: "unchanged.txt",
    kind: "text",
    changed: false,
    content: "Published text [secret:FILES_TEST_SECRET]",
  });
  const changed = await v1(
    ctx.app,
    owner,
    "GET",
    `/v1/workspaces/${workspaceId}/file?repo=${repoSlug}&path=changed.txt`,
  );
  expect(changed.status).toBe(200);
  expect(changed.body).toMatchObject({ changed: true, content: "Private working change" });
});

it("fetches image previews only for opened files and sends generic binary metadata", async () => {
  const image = await trpc(ctx.app, owner, "query", "agents.file", { workspaceId, repo: repoSlug, path: "image.png" });
  expect(image.data).toMatchObject({ kind: "image", src: `data:image/png;base64,${PNG}` });
  expect(image.data).not.toHaveProperty("content");
  const binary = await trpc(ctx.app, owner, "query", "agents.file", {
    workspaceId,
    repo: repoSlug,
    path: "archive.bin",
  });
  expect(binary.data).toMatchObject({ kind: "binary", size: 4 });
  expect(binary.data).not.toHaveProperty("content");
  expect(binary.data).not.toHaveProperty("src");
  const workspace = await trpc(ctx.app, owner, "query", "agents.get", { workspaceId });
  expect(workspace.data.body.files).toEqual({});
  expect(JSON.stringify(workspace.data)).not.toContain("Private working change");
  expect(JSON.stringify(workspace.data)).not.toContain(PNG);
});

it("refuses another owner, foreign account, foreign repository and traversal on both file operations", async () => {
  for (const who of [member, foreign])
    for (const operation of ["agents.files", "agents.file"]) {
      const denied = await trpc(ctx.app, who, "query", operation, {
        workspaceId,
        repo: repoSlug,
        path: "unchanged.txt",
      });
      expect(denied.code, operation).toBe("NOT_FOUND");
    }
  for (const path of ["../unchanged.txt", "/unchanged.txt", ".git/config", "src/../unchanged.txt"])
    expect((await trpc(ctx.app, owner, "query", "agents.file", { workspaceId, repo: repoSlug, path })).code).toBe(
      "NOT_FOUND",
    );
  expect((await trpc(ctx.app, owner, "query", "agents.files", { workspaceId, repo: "another-repo" })).code).toBe(
    "NOT_FOUND",
  );
});

it("reads a live working file from the scoped sandbox without copying it into the record", async () => {
  const requests: unknown[] = [];
  const sandbox = http.createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    requests.push(JSON.parse(body));
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ content: `Latest working text ${PRIVATE}` }));
  });
  sandbox.listen(0, "127.0.0.1");
  await once(sandbox, "listening");
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspaceId));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row!.body as object), engine: "live" } })
    .where(eq(schema.agentWorkspaces.id, workspaceId));
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId,
    accountId: row!.accountId,
    ownerUserId: row!.ownerUserId,
    driver: "docker",
    externalId: "files-test",
    url: `http://127.0.0.1:${(sandbox.address() as AddressInfo).port}`,
    headers: {},
    state: "running",
  });
  try {
    const file = await trpc(ctx.app, owner, "query", "agents.file", {
      workspaceId,
      repo: repoSlug,
      path: "changed.txt",
    });
    expect(file.status, file.message).toBe(200);
    expect(file.data.content).toBe("Latest working text [secret:FILES_TEST_SECRET]");
    expect(requests).toEqual([{ path: `${repoSlug}/changed.txt`, binary: false }]);
    const saved = await trpc(ctx.app, owner, "query", "agents.get", { workspaceId });
    expect(JSON.stringify(saved.data)).not.toContain("Latest working text");
  } finally {
    await ctx.db.delete(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, workspaceId));
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: row!.body })
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    sandbox.closeAllConnections();
    await new Promise<void>((resolve) => sandbox.close(() => resolve()));
  }
});

it("authorizes previews using JSON paths and never selects the workspace body", async () => {
  const response = await ctx.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie: owner.cookie },
  });
  const ticket = {
    w: workspaceId,
    u: response.json().user.id as string,
    s: response.json().session.id as string,
    p: 3000,
    e: Date.now() + 60_000,
  };
  expect(issueTicket(liveSecret(), ticket)).toBeTruthy();
  const select = vi.spyOn(ctx.db, "select");
  try {
    const result = await authorizeProxy(ctx.db, liveSecret(), {
      id: workspaceId,
      ticket,
      fromQuery: null,
      url: new URL("http://preview/app.js"),
    });
    expect(result.error).toBe(503);
    expect(select.mock.calls.some(([columns]) => columns === previewWorkspaceColumns)).toBe(true);
    expect(previewWorkspaceColumns).not.toHaveProperty("body");
    const sql = ctx.db.select(previewWorkspaceColumns).from(schema.agentWorkspaces).toSQL().sql;
    expect(sql).toContain("\"body\"->'projectDeletion'");
    expect(sql).toContain("\"body\"->>'engine'");
    expect(sql).not.toMatch(/(?:select|,)\s*"(?:agent_workspaces"\.)?body"\s*(?:,|from)/);
  } finally {
    select.mockRestore();
  }
});

it("reads immutable checkpoint text on demand after the working file changes", async () => {
  const saved = await trpc(ctx.app, owner, "mutation", "agents.saveCheckpoint", { workspaceId, idempotencyKey: key() });
  expect(saved.status, saved.message).toBe(200);
  const checkpoint = saved.data.body.checkpoints.at(-1) as { id: string; files: object };
  expect(checkpoint.files).toEqual({});
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspaceId));
  const body = structuredClone(row!.body as WorkspaceBody);
  body.files[repoSlug]!["changed.txt"] = "A later working revision";
  await compactWorkspaceFiles(ctx.db, row!, body);
  await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, workspaceId));
  try {
    const before = await trpc(ctx.app, owner, "query", "agents.file", {
      workspaceId,
      repo: repoSlug,
      path: "changed.txt",
      checkpointId: checkpoint.id,
    });
    expect(before.status, before.message).toBe(200);
    expect(before.data.content).toBe("Private working change");
    const current = await trpc(ctx.app, owner, "query", "agents.file", {
      workspaceId,
      repo: repoSlug,
      path: "changed.txt",
    });
    expect(current.data.content).toBe("A later working revision");
  } finally {
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: row!.body })
      .where(eq(schema.agentWorkspaces.id, workspaceId));
  }
});
