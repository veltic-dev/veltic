import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { liveIntegrationBroker } from "../src/domains/integrations/live-broker.ts";
import { buildSandboxServer } from "../src/sandbox-server.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";
import { sandboxConnectivity } from "../src/sandbox-connectivity.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let internal: Awaited<ReturnType<typeof buildSandboxServer>>;
let pawel: Session, sarah: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
const m = (who: Session, name: string, input: object) =>
  trpc(ctx.app, who, "mutation", name, { idempotencyKey: key(), ...input });
beforeAll(async () => {
  ctx = await startApp();
  internal = await buildSandboxServer(ctx.db);
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(async () => { await internal?.close(); await ctx?.stop(); });
const rpc = (token: string, method: string, params: object = {}, id: number | null = 1) =>
  internal.inject({
    method: "POST",
    url: "/integrations/mcp/linear",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    payload: { jsonrpc: "2.0", ...(id === null ? {} : { id }), method, params },
  });

it("is disabled in mock mode, defaults Docker locally, and stays off on Fly without public origins", () => {
  expect(
    liveIntegrationBroker(ctx.db, { MODEL_MODE: "mock", INTEGRATION_BROKER_ORIGIN: "https://broker.test" }),
  ).toBeUndefined();
  expect(liveIntegrationBroker(ctx.db, { MODEL_MODE: "live" })).toBeTypeOf("function");
  expect(sandboxConnectivity({ MODEL_MODE: "live", SANDBOX_DRIVER: "fly" })).toMatchObject({
    gitOrigin: null,
    brokerOrigin: null,
    listen: null,
  });
  expect(() =>
    liveIntegrationBroker(ctx.db, { MODEL_MODE: "live", INTEGRATION_BROKER_ORIGIN: "https://secret@broker.test" }),
  ).toThrow("INTEGRATION_BROKER_ORIGIN must be an HTTP origin without credentials.");
});

it("configures no simulated tools in live mode", async () => {
  const sample = await m(pawel, "integrations.connect", { projectId: ids.ferryman, provider: "linear" });
  expect((await m(pawel, "integrations.linkAccount", { installId: sample.data.id })).status).toBe(200);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running" })
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  const factory = liveIntegrationBroker(ctx.db, { MODEL_MODE: "live", INTEGRATION_BROKER_ORIGIN: "https://broker.test" })!;
  expect(await factory(ids.pawelFerryman)).toBeNull();
  await m(pawel, "integrations.disconnect", { installId: sample.data.id, expectedRevision: sample.data.revision });
});

it("configures only the running owner's project connections, speaks MCP, and revokes run capabilities", async () => {
  // Pawel's personal Linear connection in Lumen, answered by the built-in test provider.
  const install = await m(pawel, "integrations.connectWithCredential", {
    projectId: ids.lumen,
    scope: "personal",
    credential: { provider: "linear", apiKey: "lin_api_broker_fixture_key" },
  });
  expect(install.status, JSON.stringify(install)).toBe(200);
  const factory = liveIntegrationBroker(ctx.db, {
    MODEL_MODE: "live",
    INTEGRATION_BROKER_ORIGIN: "https://broker.test",
  })!;
  expect(await factory(ids.sarahLumen)).toBeNull();
  // A provider link in Lumen cannot be used by the same owner's Ferryman agent.
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running" })
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  expect(await factory(ids.pawelFerryman)).toBeNull();
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running" })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const lease = await factory(ids.pawelLumen);
  expect(lease?.servers).toMatchObject([
    { name: "Linear (via Veltic)", url: "https://broker.test/integrations/mcp/linear" },
  ]);
  const [configured] = await ctx.db.select().from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  expect((configured!.body as Record<string, unknown>).integrationMcpServers).toMatchObject([
    { url: "https://broker.test/integrations/mcp/linear" },
  ]);
  const token = lease!.servers[0]!.token;
  const initialized = await rpc(token, "initialize", { protocolVersion: "2025-06-18" });
  expect(initialized.json()).toMatchObject({
    jsonrpc: "2.0",
    id: 1,
    result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } },
  });
  expect((await rpc(token, "notifications/initialized", {}, null)).statusCode).toBe(202);
  const listed = (await rpc(token, "tools/list")).json();
  expect(listed.result.tools[0]).toMatchObject({
    name: "search_items",
    inputSchema: { type: "object" },
    annotations: { readOnlyHint: true },
  });
  const called = await rpc(token, "tools/call", { name: "search_items", arguments: {} });
  expect(called.json().result.content[0].text).toContain("ENG-101");
  expect(called.body).not.toContain(token);
  expect(called.body).not.toContain("lin_api_broker_fixture_key");
  const read = await rpc(token, "tools/call", { name: "get_item", arguments: { id: "ENG-102" } });
  expect(read.json().result.content[0].text).toContain("CSV download");
  expect((await rpc(token, "tools/call", { name: "unknown" })).statusCode).toBe(400);
  const next = await factory(ids.pawelLumen);
  expect((await rpc(token, "tools/list")).statusCode).toBe(401);
  await next!.revoke();
  expect((await rpc(next!.servers[0]!.token, "tools/list")).statusCode).toBe(401);
  await lease!.revoke();
});

it("rechecks connected installs, membership, and token expiry on every broker call", async () => {
  const factory = liveIntegrationBroker(ctx.db, {
    MODEL_MODE: "live",
    INTEGRATION_BROKER_ORIGIN: "https://broker.test",
  })!;
  const lease = await factory(ids.pawelLumen);
  const token = lease!.servers[0]!.token;
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db
    .update(schema.accountMembers)
    .set({ role: "viewer" })
    .where(
      and(eq(schema.accountMembers.accountId, workspace!.accountId), eq(schema.accountMembers.userId, "user_pawel")),
    );
  try {
    expect((await rpc(token, "tools/list")).statusCode).toBe(403);
  } finally {
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "owner" })
      .where(
        and(eq(schema.accountMembers.accountId, workspace!.accountId), eq(schema.accountMembers.userId, "user_pawel")),
      );
  }
  const [install] = await ctx.db
    .select()
    .from(schema.integrationInstalls)
    .where(
      and(
        eq(schema.integrationInstalls.projectId, workspace!.projectId),
        eq(schema.integrationInstalls.sample, false),
      ),
    );
  await ctx.db
    .update(schema.integrationInstalls)
    .set({ status: "disconnected" })
    .where(eq(schema.integrationInstalls.id, install!.id));
  expect((await rpc(token, "tools/list")).statusCode).toBe(403);
  await ctx.db
    .update(schema.integrationInstalls)
    .set({ status: "connected" })
    .where(eq(schema.integrationInstalls.id, install!.id));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "done",
      body: { ...(workspace!.body as Record<string, unknown>), engine: "live" },
    })
    .where(eq(schema.agentWorkspaces.id, workspace!.id));
  expect((await rpc(token, "tools/list")).statusCode).toBe(403);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running" })
    .where(eq(schema.agentWorkspaces.id, workspace!.id));
  expect((await rpc(token, "tools/list")).statusCode).toBe(200);
  const untrustedOrigin = await ctx.app.inject({
    method: "POST",
    url: "/integrations/mcp/linear",
    headers: { authorization: `Bearer ${token}`, origin: "https://untrusted.example" },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });
  expect(untrustedOrigin.statusCode).toBe(403);
  // Sarah's agents in the same project never see Pawel's personal connection.
  expect(await factory(ids.sarahLumen)).toBeNull();
  const removed = await m(pawel, "integrations.removeConnection", {
    installId: install!.id,
    expectedRevision: install!.revision,
  });
  expect(removed.status).toBe(200);
  expect((await rpc(token, "tools/list")).statusCode).toBe(403);
  const back = await m(pawel, "integrations.connectWithCredential", {
    projectId: ids.lumen,
    scope: "personal",
    credential: { provider: "linear", apiKey: "lin_api_broker_fixture_key" },
  });
  expect(back.status).toBe(200);
  await ctx.db
    .update(schema.integrationMcpTokens)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.integrationMcpTokens.workspaceId, ids.pawelLumen));
  expect((await rpc(token, "tools/list")).statusCode).toBe(401);
  await lease!.revoke();
});

it("does not send Docker-only broker origins to a connected Host", async () => {
  const [workspace] = await ctx.db.select().from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db.update(schema.agentWorkspaces).set({
    status: "running",
    body: { ...(workspace!.body as Record<string, unknown>), computeTarget: { kind: "host", id: "test-host" } },
  }).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  try {
    const factory = liveIntegrationBroker(ctx.db, { MODEL_MODE: "live", SANDBOX_DRIVER: "docker" })!;
    expect(await factory(ids.pawelLumen)).toBeNull();
  } finally {
    await ctx.db.update(schema.agentWorkspaces).set({ body: workspace!.body, status: workspace!.status })
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  }
});
