import { encryptSecret, schema } from "@veltic/db";
import { gatewayToken, resetGatewayHealth } from "@veltic/gateway";
import { agentModel, type ModelKeyProvider, type WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerGateway } from "../src/live.ts";
import { cloneDatabase } from "./database.ts";
import { completeSimple, workspacePiModel } from "../../../packages/agents/test/pi-client.ts";

let database: Awaited<ReturnType<typeof cloneDatabase>>;
let app: ReturnType<typeof Fastify>;
const secret = "byok-gateway-test";
beforeAll(async () => {
  database = await cloneDatabase();
  app = Fastify();
  registerGateway(app, database.db, secret);
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
});
afterEach(async () => {
  resetGatewayHealth();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await database.db.delete(schema.providerKeys);
});

async function workspace(source = "anthropic", model = "Claude Sonnet 5.5", ownerUserId = "user_pawel", limit = 1) {
  const [base] = await database.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.ownerUserId, ownerUserId))
    .limit(1);
  const body = structuredClone(base!.body) as WorkspaceBody;
  delete body.modelReservation;
  delete body.automationBudget;
  body.engine = "live";
  body.aiAccess = { source, session: 1 };
  body.usage = { model: 0, compute: 0, limit };
  body.live = { turn: "pending", steps: 0 };
  const [row] = await database.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: base!.accountId,
      projectId: base!.projectId,
      ownerUserId,
      name: "BYOK gateway test",
      slug: randomUUID(),
      status: "running",
      model,
      body,
    })
    .returning();
  return row!;
}
type Workspace = Awaited<ReturnType<typeof workspace>>;
async function saveKey(
  row: Workspace,
  ownerUserId: string | null,
  key: string,
  provider: ModelKeyProvider = "anthropic",
  enabled = false,
) {
  const id = randomUUID();
  return database.db
    .insert(schema.providerKeys)
    .values({
      id,
      accountId: row.accountId,
      ownerUserId,
      scope: ownerUserId ? "personal" : "organization",
      provider,
      ...encryptSecret(key, { id, accountId: row.accountId }),
      last4: key.slice(-4),
      enabled,
    })
    .returning();
}
const call = (row: Workspace, route = "anthropic", path = "v1/messages") =>
  app.inject({
    method: "POST",
    url: `/gateway/${route}/${path}`,
    headers:
      route === "google"
        ? { "x-goog-api-key": gatewayToken(secret, row.id) }
        : { "x-api-key": gatewayToken(secret, row.id) },
    payload: {
      model: "attacker-model",
      messages: [{ role: "user", content: "Check this app." }],
      max_tokens: 100,
      stream: true,
    },
  });
async function saved(row: Workspace) {
  const [current] = await database.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, row.id));
  return current!.body as WorkspaceBody;
}
const upstreamResponse = () =>
  new Response(
    [
      'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"cache_read_input_tokens":5000,"cache_creation_input_tokens":2000,"output_tokens":1}}}',
      'data: {"type":"message_delta","usage":{"output_tokens":100}}',
      "",
    ].join("\n\n"),
    { headers: { "content-type": "text/event-stream" } },
  );

describe("owner-scoped provider gateway", () => {
  it("sends an actual pi Anthropic model through the scoped gateway using its owner's key", async () => {
    const row = await workspace();
    await saveKey(row, "user_pawel", "pi-owner-key");
    await saveKey(row, "user_sarah", "pi-other-member-key");
    const nativeFetch = globalThis.fetch;
    const providerCalls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    vi.stubGlobal("fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = String(input);
      if (new URL(url).hostname === "127.0.0.1") return nativeFetch(input, init);
      if (!url.startsWith("https://api.anthropic.com/")) throw new Error("Unexpected provider URL in test");
      providerCalls.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      const events = [
        {
          type: "message_start",
          message: {
            id: "msg-test",
            type: "message",
            role: "assistant",
            content: [],
            model: "claude-sonnet-5-5",
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
          },
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Ready." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
        { type: "message_stop" },
      ];
      return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const model = workspacePiModel("anthropic", row.model, `${origin}/gateway`);
    const result = await completeSimple(
      model,
      { messages: [{ role: "user", content: "Say ready.", timestamp: Date.now() }] },
      { apiKey: gatewayToken(secret, row.id), maxTokens: 32 },
    );
    expect(result.stopReason, result.errorMessage).toBe("stop");
    expect(result.content).toContainEqual({ type: "text", text: "Ready." });
    expect(model.baseUrl).toBe(`${origin}/gateway/anthropic`);
    expect(providerCalls).toHaveLength(1);
    expect(providerCalls[0]!.url).toBe("https://api.anthropic.com/v1/messages");
    expect(providerCalls[0]!.body.model).toBe("claude-sonnet-5-5");
    expect(providerCalls[0]!.headers.get("x-api-key")).toBe("pi-owner-key");
    await expect.poll(async () => (await saved(row)).modelReservation).toBeUndefined();
    expect((await saved(row)).usage.model).toBeGreaterThan(0);
  });

  it("injects the workspace owner's key and meters cache usage against workspace and member limits", async () => {
    const row = await workspace();
    await saveKey(row, "user_pawel", "pawel-private-key");
    await saveKey(row, "user_sarah", "sarah-private-key");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstreamResponse());
    vi.stubGlobal("fetch", fetcher);
    const reply = await call(row);
    expect(reply.statusCode).toBe(200);
    await expect.poll(async () => (await saved(row)).modelReservation).toBeUndefined();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init!.headers).toMatchObject({ "x-api-key": "pawel-private-key" });
    expect(JSON.parse(String(init!.body)).model).toBe(agentModel("anthropic", row.model)!.id);
    expect(reply.body).not.toContain("private-key");
    expect((await saved(row)).usage.model).toBeCloseTo(0.009);
    const charges = await database.db
      .select()
      .from(schema.memberSpend)
      .where(eq(schema.memberSpend.workspaceId, row.id));
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ ownerUserId: "user_pawel", amount: 0.009 });
    const events = await database.db
      .select()
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, row.id));
    expect(events.find((event) => event.kind === "model_usage")!.data).toMatchObject({
      billing: "your key",
      velticBilledUsd: 0,
      cacheRead: 5000,
      cacheWrite: 2000,
    });
  });

  it("never borrows another member's personal key", async () => {
    const row = await workspace("anthropic", "Claude Sonnet 5.5", "user_sarah");
    await saveKey(row, "user_pawel", "pawel-private-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const reply = await call(row);
    expect(reply.statusCode).toBe(403);
    expect(reply.json().error.message).toBe("Add your Anthropic key in Personal → API keys.");
    expect(fetcher).not.toHaveBeenCalled();
    expect((await saved(row)).modelReservation).toBeUndefined();
  });

  it("uses an organization's key only after the explicit opt-in", async () => {
    const row = await workspace("anthropic", "Claude Sonnet 5.5", "user_sarah");
    const [key] = await saveKey(row, null, "organization-key");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstreamResponse());
    vi.stubGlobal("fetch", fetcher);
    expect((await call(row)).statusCode).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
    await database.db.update(schema.providerKeys).set({ enabled: true }).where(eq(schema.providerKeys.id, key!.id));
    expect((await call(row)).statusCode).toBe(200);
    expect(fetcher.mock.calls[0]![1]!.headers).toMatchObject({ "x-api-key": "organization-key" });
    await expect.poll(async () => (await saved(row)).modelReservation).toBeUndefined();
  });

  it("does not resolve an enabled organization key from another account", async () => {
    const row = await workspace();
    const [fallback] = await database.db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.ownerUserId, "user_olga"));
    const id = randomUUID();
    await database.db.insert(schema.providerKeys).values({
      id,
      accountId: fallback!.id,
      ownerUserId: null,
      scope: "organization",
      provider: "anthropic",
      enabled: true,
      ...encryptSecret("other-account-key", { id, accountId: fallback!.id }),
      last4: "-key",
    });
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    expect((await call(row)).statusCode).toBe(403);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a changed provider route and a non-model endpoint before access", async () => {
    const row = await workspace();
    await saveKey(row, "user_pawel", "pawel-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    expect((await call(row, "openai", "v1/responses")).statusCode).toBe(403);
    expect((await call(row, "anthropic", "v1/models")).statusCode).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses a request that cannot fit the remaining limit", async () => {
    const row = await workspace("anthropic", "Claude Sonnet 5.5", "user_pawel", 0.001);
    await saveKey(row, "user_pawel", "pawel-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const reply = await call(row);
    expect(reply.statusCode).toBe(402);
    expect(reply.json().error.message).toMatch(/^Stopped at limit\. \$0\.0010 is left, but the next model call needs/);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await saved(row)).usage.model).toBe(0);
    expect((await saved(row)).modelReservation).toBeUndefined();
  });

  /* The self-hosted test, 2026-11-13: a $0.02 agent spent $0.0023 on its first call and was
     refused its second. Before sending a call the gateway sets aside the most it could cost
     (input at one token per byte plus a framing allowance), which a small limit can't cover
     long before it is spent. The policy stands; the refusal and the pause say so. */
  it("says what is left and what the next call needs when its reservation does not fit", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "managed-key");
    const row = await workspace("veltic", "DeepSeek V4.1 Flash", "user_pawel", 0.02);
    const body = await saved(row);
    await database.db
      .update(schema.agentWorkspaces)
      .set({ body: { ...body, usage: { ...body.usage, model: 0.0023 } } })
      .where(eq(schema.agentWorkspaces.id, row.id));
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const reply = await app.inject({
      method: "POST",
      url: "/gateway/fireworks/v1/chat/completions",
      headers: { "x-api-key": gatewayToken(secret, row.id) },
      payload: {
        model: "deepseek",
        messages: [
          { role: "system", content: "You are Veltic's coding agent. ".repeat(500) },
          { role: "user", content: "Read the repository and fix the failing test. ".repeat(250) },
        ],
        max_tokens: 8192,
        stream: true,
      },
    });
    expect(reply.statusCode).toBe(402);
    expect(fetcher).not.toHaveBeenCalled();
    const message = reply.json().error.message as string;
    expect(message).toMatch(
      /^Stopped at limit\. \$0\.0177 is left, but the next model call needs \$0\.0\d{3} set aside before it is sent\. Veltic sets aside the most a call could cost and charges only what it uses\.$/,
    );
    const after = await saved(row);
    expect(after.usage.model).toBe(0.0023);
    expect(after.pauseReason).toBe("limit");
    /* The state says the limit is not spent, so no surface calls it reached. */
    expect(after.limitShortfall?.leftUsd).toBeCloseTo(0.0177, 6);
    expect(after.limitShortfall?.neededUsd).toBeGreaterThan(after.limitShortfall!.leftUsd);
    expect(after.progress).toBe("Paused · not enough left for the next model call; raise the limit to continue");
    expect(after.live?.error).toBeUndefined();
    const events = await database.db
      .select({ text: schema.agentEvents.text })
      .from(schema.agentEvents)
      .where(eq(schema.agentEvents.workspaceId, row.id));
    const stopped = events.map((event) => event.text).filter((text) => text.startsWith("Stopped at limit."));
    expect(stopped).toEqual([
      expect.stringMatching(
        /^Stopped at limit\. This agent's spending limit has \$0\.0177 left, but the next model call needs \$0\.0\d{3} set aside before it is sent\. .* Raise the limit to continue\.$/,
      ),
    ]);
    expect(stopped.join("\n")).not.toContain("spending limit reached");
  });

  it("records a spent limit as reached, replacing an earlier shortfall", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "managed-key");
    const row = await workspace("veltic", "DeepSeek V4.1 Flash", "user_pawel", 0.02);
    const body = await saved(row);
    await database.db
      .update(schema.agentWorkspaces)
      .set({
        body: { ...body, usage: { ...body.usage, model: 0.02 }, limitShortfall: { leftUsd: 0.0175, neededUsd: 0.0193 } },
      })
      .where(eq(schema.agentWorkspaces.id, row.id));
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const reply = await app.inject({
      method: "POST",
      url: "/gateway/fireworks/v1/chat/completions",
      headers: { "x-api-key": gatewayToken(secret, row.id) },
      payload: { model: "deepseek", messages: [{ role: "user", content: "Hello" }], max_tokens: 64 },
    });
    expect(reply.statusCode).toBe(402);
    expect(fetcher).not.toHaveBeenCalled();
    const after = await saved(row);
    expect(after.pauseReason).toBe("limit");
    expect(after.limitShortfall).toBeUndefined();
    expect(after.progress).toBe("Stopped at limit");
  });

  it("returns a plain provider error and releases the reservation", async () => {
    const row = await workspace();
    await saveKey(row, "user_pawel", "pawel-private-key");
    vi.stubGlobal("fetch", async () => new Response("Invalid pawel-private-key", { status: 401 }));
    const reply = await call(row);
    expect(reply.statusCode).toBe(502);
    expect(reply.json().error.message).toContain("Anthropic rejected this API key");
    expect(reply.body).not.toContain("pawel-private-key");
    expect((await saved(row)).modelReservation).toBeUndefined();
  });

  it("routes managed model choices to their own Fireworks model without a DeepSeek pin", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "managed-key");
    vi.stubEnv("FIREWORKS_MODEL", "accounts/fireworks/models/deepseek-v4p1-flash-1017");
    const row = await workspace("veltic", "GLM-5.3");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => upstreamResponse());
    vi.stubGlobal("fetch", fetcher);
    expect((await call(row, "fireworks", "v1/chat/completions")).statusCode).toBe(200);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body)).model).toBe("accounts/fireworks/models/glm-5p3");
    await expect.poll(async () => (await saved(row)).modelReservation).toBeUndefined();
  });

  it("revokes organization-key access when the workspace owner loses project membership", async () => {
    const row = await workspace("anthropic", "Claude Sonnet 5.5", "user_sarah");
    await saveKey(row, null, "organization-key", "anthropic", true);
    const direct = await database.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, row.projectId), eq(schema.projectMembers.userId, row.ownerUserId)))
      .returning();
    const teams = await database.db
      .delete(schema.teamMembers)
      .where(and(eq(schema.teamMembers.accountId, row.accountId), eq(schema.teamMembers.userId, row.ownerUserId)))
      .returning();
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    try {
      expect((await call(row)).statusCode).toBe(403);
      expect(fetcher).not.toHaveBeenCalled();
      expect((await saved(row)).modelReservation).toBeUndefined();
    } finally {
      if (direct.length) await database.db.insert(schema.projectMembers).values(direct);
      if (teams.length) await database.db.insert(schema.teamMembers).values(teams);
    }
  });

  it("checks a changed organization model policy before dispatching a saved key", async () => {
    const row = await workspace();
    await saveKey(row, row.ownerUserId, "owner-key");
    const [account] = await database.db.select().from(schema.accounts).where(eq(schema.accounts.id, row.accountId));
    await database.db
      .update(schema.accounts)
      .set({ settings: { ...(account!.settings as object), models: { kindsOff: [], labsOff: ["anthropic"] } } })
      .where(eq(schema.accounts.id, row.accountId));
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    try {
      const reply = await call(row);
      expect(reply.statusCode).toBe(403);
      expect(reply.json().error.message).toContain("allowed by your organization");
      expect(fetcher).not.toHaveBeenCalled();
      expect((await saved(row)).modelReservation).toBeUndefined();
    } finally {
      await database.db
        .update(schema.accounts)
        .set({ settings: account!.settings })
        .where(eq(schema.accounts.id, row.accountId));
    }
  });
});
