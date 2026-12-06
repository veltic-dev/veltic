import { schema, type Db } from "@veltic/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildSandboxServer } from "../src/sandbox-server.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let internal: Awaited<ReturnType<typeof buildSandboxServer>>;
let pawel: Session;
let workspaceId: string;
let repoId: string;
let token: string;
beforeAll(async () => {
  ctx = await startApp();
  internal = await buildSandboxServer(ctx.db);
  pawel = await signIn(ctx.app, "pawel");
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.slug, "email-signin"));
  const [repo] = await ctx.db.select().from(schema.repositories).where(eq(schema.repositories.slug, "lumen-web"));
  workspaceId = workspace!.id;
  repoId = repo!.id;
  const issued = await trpc(ctx.app, pawel, "mutation", "git.issueToken", {
    repoId,
    workspaceId,
    expectedRevision: workspace!.revision,
    idempotencyKey: key(),
  });
  if (issued.status !== 200) throw new Error(issued.message);
  token = issued.data.token;
});
afterAll(async () => {
  await internal?.close();
  await ctx?.stop();
});

it("exposes only scoped Git, MCP and health, never the full API or webhook ingress", async () => {
  expect((await internal.inject("/health")).json()).toEqual({ ok: true });
  for (const url of [
    "/v1/projects",
    "/trpc/projects.list",
    "/api/auth/get-session",
    "/gateway/fireworks/chat/completions",
    "/integrations/hooks/linear",
    "/v1/openapi.json",
    "/v1/events",
    "/preview",
  ]) {
    for (const method of ["GET", "POST"] as const)
      expect((await internal.inject({ url, method, headers: { cookie: pawel.cookie } })).statusCode).toBe(404);
  }
});

it("accepts only scoped workspace capabilities, rejects sessions and protects published Git", async () => {
  const published = `/git/${repoId}.git/info/refs?service=git-upload-pack`;
  expect((await internal.inject(published)).statusCode).toBe(401);
  for (const headers of [
    { cookie: pawel.cookie },
    { authorization: `Bearer ${pawel.token}` },
    { authorization: "Bearer vg_invalid" },
  ])
    expect((await internal.inject({ url: published, headers })).statusCode).toBe(404);
  const headers = { authorization: `Bearer ${token}` };
  expect((await internal.inject({ url: published, headers })).statusCode).toBe(200);
  expect(
    (await internal.inject({ url: `/git/${repoId}/w/${workspaceId}.git/info/refs?service=git-upload-pack`, headers }))
      .statusCode,
  ).toBe(200);
  expect(
    (
      await internal.inject({
        url: `/git/${repoId}/w/00000000-0000-0000-0000-000000000000.git/info/refs?service=git-upload-pack`,
        headers,
      })
    ).statusCode,
  ).toBe(404);
  expect(
    (await internal.inject({ url: `/git/${repoId}.git/info/refs?service=git-receive-pack`, headers })).statusCode,
  ).toBe(403);
  await ctx.db
    .update(schema.gitTokens)
    .set({ revokedAt: new Date() })
    .where(eq(schema.gitTokens.workspaceId, workspaceId));
  expect((await internal.inject({ url: published, headers })).statusCode).toBe(404);
});

it("does not expose internal errors on the container-reachable listener", async () => {
  const broken = await buildSandboxServer({
    select: () => {
      throw new Error("database password=private-detail");
    },
  } as unknown as Db);
  try {
    const response = await broken.inject({
      method: "POST",
      url: "/integrations/mcp/linear",
      headers: { authorization: "Bearer vmcp_test" },
      payload: { tool: "tools/list" },
    });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "Sandbox service unavailable" });
    expect(response.body).not.toContain("private-detail");
    const malformed = await broken.inject({
      method: "POST",
      url: "/integrations/mcp/linear",
      headers: { "content-type": "application/json" },
      payload: "{",
    });
    expect(malformed.statusCode).toBe(400);
  } finally {
    await broken.close();
  }
});
