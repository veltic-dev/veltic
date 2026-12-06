import { can, requireOwnWorkspace, schema } from "@veltic/db";
import { hydrateRepository } from "@veltic/gitsvc";
import { encodeBinaryFile, type WorkspaceBody } from "@veltic/shared";
import { and, eq, gt, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, expect, it } from "vitest";
import { redactWorkspaceData } from "../../../packages/agents/src/redaction.ts";
import { toWorkspace } from "../../../packages/agents/src/store.ts";
import { installWorkspaceBudget } from "../../../packages/db/src/workspace-budget-install.ts";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { authorizeProxy } from "../src/preview-server.ts";
import { cloneDatabase } from "./database.ts";
import { key, signIn, trpc, WEB } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  ctx = await cloneDatabase();
});
afterAll(async () => {
  await app?.close();
  await ctx?.drop();
});

function repositoryFixture() {
  return {
    ...Object.fromEntries(
      Array.from({ length: 70 }, (_, i) => [
        `src/file-${i}.ts`,
        `export const file${i} = ${JSON.stringify("fixture ".repeat(64))};\n`,
      ]),
    ),
    "mockups/landing/hero.png": encodeBinaryFile(Buffer.alloc(5 * 1024 * 1024, 0x89).toString("base64")),
    "public/media/demo.mp4": encodeBinaryFile(Buffer.alloc(5 * 1024 * 1024, 0x12).toString("base64")),
  };
}

it("keeps imported repository bytes out of workspace rows and measures authorization with 20 concurrent requests", async () => {
  const [seed] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.ownerUserId, "user_pawel"))
    .limit(1);
  if (!seed) throw new Error("Seed workspace missing");
  const [source] = await ctx.db
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.projectId, seed.projectId))
    .limit(1);
  if (!source) throw new Error("Seed repository missing");
  const files = repositoryFixture();
  const [imported] = await ctx.db
    .insert(schema.repositories)
    .values({
      ...source,
      id: randomUUID(),
      slug: `fixture-${randomUUID()}`,
      name: "Large media fixture",
      sha: "fixture-base",
      files,
      settings: {},
    })
    .returning();
  if (!imported) throw new Error("Fixture repository missing");
  const repo = await hydrateRepository(ctx.db, imported);
  const body = structuredClone(seed.body) as WorkspaceBody;
  delete body.fileManifest;
  delete body.fileStorageVersion;
  delete body.checkpoints;
  body.repos = [repo.slug];
  body.baseSha = { [repo.slug]: repo.sha };
  body.files = { [repo.slug]: files };
  body.fileOrder = { [repo.slug]: Object.keys(files) };
  body.engine = "live";
  const workspace = { ...seed, id: randomUUID(), slug: `legacy-${randomUUID()}`, body };
  // Reproduce a pre-upgrade row only in this disposable test database.
  await ctx.db.execute(sql`drop trigger agent_workspaces_body_budget on agent_workspaces`);
  await ctx.db.insert(schema.agentWorkspaces).values(workspace);
  await installWorkspaceBudget(ctx.db);
  const sessionId = randomUUID();
  await ctx.db.insert(schema.session).values({
    id: sessionId,
    userId: seed.ownerUserId,
    token: randomUUID(),
    expiresAt: new Date(Date.now() + 120_000),
  });
  const ticket = { w: workspace.id, u: seed.ownerUserId, s: sessionId, p: 3000, e: Date.now() + 120_000 };
  const who = { id: workspace.id, url: new URL("http://preview/asset.js"), ticket, fromQuery: null };
  const viewer = { userId: seed.ownerUserId, accountId: seed.accountId };
  const rowBytes = async () => {
    const [size] = await ctx.db
      .select({ bytes: sql<number>`octet_length(${schema.agentWorkspaces.body}::text)` })
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspace.id));
    return Number(size?.bytes);
  };
  // The pre-upgrade authorizeProxy path, preserved here to measure the actual SQL and JSON decoding.
  const legacyAuthorize = async () => {
    const [session] = await ctx.db
      .select({ id: schema.session.id })
      .from(schema.session)
      .where(
        and(
          eq(schema.session.id, ticket.s),
          eq(schema.session.userId, ticket.u),
          gt(schema.session.expiresAt, new Date()),
        ),
      );
    if (!session) return { error: 401 };
    const [owned] = await ctx.db
      .select({
        id: schema.agentWorkspaces.id,
        accountId: schema.agentWorkspaces.accountId,
        body: schema.agentWorkspaces.body,
      })
      .from(schema.agentWorkspaces)
      .where(and(eq(schema.agentWorkspaces.id, who.id), eq(schema.agentWorkspaces.ownerUserId, ticket.u)));
    if (
      !owned ||
      (owned.body as WorkspaceBody).projectDeletion ||
      !(await can(ctx.db, viewer, "workspace.read", { workspaceId: who.id }))
    )
      return { error: 404 };
    const [box] = await ctx.db.select().from(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, who.id));
    return { error: !box || box.state !== "running" ? 503 : 0 };
  };
  const concurrentTime = async (authorize: () => Promise<{ error?: number }>) => {
    await authorize();
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: 20 }, authorize));
    expect(results.every((result) => result.error === 503)).toBe(true);
    return Math.round(performance.now() - started);
  };
  const legacyRow = await requireOwnWorkspace(ctx.db, viewer, workspace.id);
  const beforePayload = JSON.stringify({
    result: { data: await redactWorkspaceData(ctx.db, legacyRow, { ...toWorkspace(legacyRow), body: legacyRow.body }) },
  });
  const before = {
    rowBytes: await rowBytes(),
    agentsGetBytes: Buffer.byteLength(beforePayload),
    authorize20Ms: await concurrentTime(legacyAuthorize),
  };
  app = await buildApp({ db: ctx.db, config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }) });
  const owner = await signIn(app, "pawel");
  const response = await app.inject({
    method: "GET",
    url: `/trpc/agents.get?input=${encodeURIComponent(JSON.stringify({ workspaceId: workspace.id }))}`,
    headers: { cookie: owner.cookie },
  });
  expect(response.statusCode).toBe(200);
  const after = {
    rowBytes: await rowBytes(),
    agentsGetBytes: Buffer.byteLength(response.body),
    authorize20Ms: await concurrentTime(() => authorizeProxy(ctx.db, "test-only", who)),
  };
  expect(after.rowBytes).toBeLessThan(100_000);
  expect(after.agentsGetBytes).toBeLessThan(100_000);
  expect(response.json().result.data.body.files).toEqual({});
  expect(response.body).not.toContain("fixture ".repeat(64));
  const created = await trpc(app, owner, "mutation", "agents.start", {
    idempotencyKey: key(),
    projectId: seed.projectId,
    name: "Large imported repository",
    prompt: "Inspect the imported repository.",
    source: "veltic",
    model: "GPT-6 Astra",
    repoIds: [repo.id],
    workMode: "build",
    limit: 10,
    target: "managed",
  });
  expect(created.status, created.message).toBe(200);
  const [fresh] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, created.data.id as string));
  if (!fresh) throw new Error("Imported workspace missing");
  expect(Buffer.byteLength(JSON.stringify(fresh.body))).toBeLessThan(100_000);
  expect(Object.keys((fresh.body as WorkspaceBody).fileManifest?.[repo.slug] ?? {})).toHaveLength(72);
  if (process.env.WORKSPACE_FILES_MEASURE === "1")
    await writeFile(
      "/tmp/veltic-workspace-files-measurements.json",
      JSON.stringify({ fixture: "two 5 MiB binary files + 70 0.5 KiB text files", before, after }, null, 2),
    );
}, 60_000);
