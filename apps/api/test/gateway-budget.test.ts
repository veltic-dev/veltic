import { schema } from "@veltic/db";
import { gatewayToken, resetGatewayHealth } from "@veltic/gateway";
import type { WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { registerGateway } from "../src/live.ts";
import { cloneDatabase } from "./database.ts";

let database: Awaited<ReturnType<typeof cloneDatabase>>;
let app: ReturnType<typeof Fastify>;
const secret = "gateway-budget-test";

beforeAll(async () => {
  database = await cloneDatabase();
  app = Fastify();
  registerGateway(app, database.db, secret);
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
});
afterEach(() => {
  resetGatewayHealth();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function workspace() {
  const [base] = await database.db.select().from(schema.agentWorkspaces).limit(1);
  const body = structuredClone(base!.body) as WorkspaceBody;
  delete body.modelReservation;
  body.engine = "live";
  body.aiAccess = { source: "veltic", session: 1 };
  body.usage = { model: 0, compute: 0, limit: 1 };
  body.live = { turn: "pending", steps: 0 };
  body.automationBudget = { automationId: randomUUID(), runId: randomUUID(), limit: 1, spent: 0 };
  const [created] = await database.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: base!.accountId,
      ownerUserId: base!.ownerUserId,
      projectId: base!.projectId,
      name: "Gateway budget test",
      model: "DeepSeek V4.1 Flash",
      slug: randomUUID(),
      status: "running",
      body,
    })
    .returning();
  return created!.id;
}

async function saved(id: string) {
  const [row] = await database.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id));
  return { status: row!.status, body: row!.body as WorkspaceBody };
}

const call = (id: string) =>
  app.inject({
    method: "POST",
    url: "/gateway/fireworks/v1/messages",
    headers: { authorization: `Bearer ${gatewayToken(secret, id)}` },
    payload: { messages: [{ role: "user", content: "Check this app." }], max_tokens: 50, stream: true },
  });

describe("gateway transport accounting", () => {
  it("releases workspace and automation reservations at zero cost after two pre-header failures", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);
    const id = await workspace();
    const reply = await call(id);
    expect(reply.statusCode).toBe(503);
    expect(reply.json().error.message).toContain("Waiting for a healthy deployment");
    expect(reply.headers["retry-after"]).toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const state = await saved(id);
    expect(state.status).toBe("running");
    expect(state.body.usage.model).toBe(0);
    expect(state.body.automationBudget).toMatchObject({ spent: 0 });
    expect(state.body).not.toHaveProperty("modelReservation");
    expect(state.body.automationBudget).not.toHaveProperty("inFlight");
    expect(state.body.automationBudget).not.toHaveProperty("inFlightUntil");
    expect(await database.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.workspaceId, id))).toEqual(
      [],
    );
  });

  it("settles only measured usage when the retry succeeds", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("ENOTFOUND"))
      .mockResolvedValueOnce(new Response('data: {"usage":{"input_tokens":1000,"output_tokens":1000}}\n\n'));
    vi.stubGlobal("fetch", fetcher);
    const id = await workspace();
    expect((await call(id)).statusCode).toBe(200);
    await expect.poll(async () => (await saved(id)).body.modelReservation).toBeUndefined();
    const state = await saved(id);
    expect(state.body.usage.model).toBeCloseTo(0.0015);
    expect(state.body.automationBudget?.spent).toBeCloseTo(0.0015);
    expect(state.status).toBe("running");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("records only the request's own worst case when the stream fails after response bytes", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    let sent = false;
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(controller) {
            if (!sent) {
              sent = true;
              controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
            } else controller.error(new Error("connection reset during response"));
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const id = await workspace();
    await call(id).catch(() => {});
    await expect.poll(async () => (await saved(id)).body.usage.model).toBeGreaterThan(0);
    const state = await saved(id);
    /* A short prompt capped at 50 output tokens costs about a cent at most, never the $1 left. */
    expect(state.body.usage.model).toBeLessThan(0.02);
    expect(state.body.automationBudget?.spent).toBeLessThan(0.02);
    expect(state.body).not.toHaveProperty("modelReservation");
    expect(state.status).toBe("running");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("records the serving deployment and emits a single private fallback notice", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Provider unavailable", { status: 500 }))
      .mockImplementation(async () => new Response('data: {"usage":{"input_tokens":1000,"output_tokens":1000}}\n\n'));
    vi.stubGlobal("fetch", fetcher);
    const id = await workspace();
    expect((await call(id)).statusCode).toBe(200);
    await expect.poll(async () => (await saved(id)).body.modelReservation).toBeUndefined();
    expect((await call(id)).statusCode).toBe(200);
    await expect.poll(async () => (await saved(id)).body.modelReservation).toBeUndefined();
    const events = await database.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, id));
    const usages = events.filter((event) => event.kind === "model_usage");
    expect(usages).toHaveLength(2);
    expect(usages[0]!.data).toMatchObject({
      served: "DeepSeek V4.1 Flash",
      deployment: "accounts/fireworks/models/deepseek-v4p1-flash-1017",
      costUsd: 0.0015,
    });
    expect(events.filter((event) => (event.data as Record<string, unknown>).modelFallback)).toHaveLength(1);
    expect((await saved(id)).body.live).not.toHaveProperty("modelCall");
  });

  it("waits with backup off, then serves the explicitly enabled organization backup", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
      const model = JSON.parse(String(options?.body)).model;
      return String(model).includes("deepseek")
        ? new Response("DeepSeek unavailable", { status: 503 })
        : new Response('data: {"usage":{"input_tokens":1000,"output_tokens":1000}}\n\n');
    });
    vi.stubGlobal("fetch", fetcher);
    const id = await workspace();
    const response = await call(id);
    expect(response.statusCode).toBe(503);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const state = await saved(id);
    expect(state.body.live?.modelCall).toMatchObject({ phase: "unavailable" });
    expect(state.body.usage.model).toBe(0);
    const [row] = await database.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id));
    const [account] = await database.db.select().from(schema.accounts).where(eq(schema.accounts.id, row!.accountId));
    await database.db
      .update(schema.accounts)
      .set({
        settings: {
          ...(account!.settings as object),
          modelBackup: { enabled: true, model: "GLM-5.3 Flash" },
        },
      })
      .where(eq(schema.accounts.id, row!.accountId));
    expect((await call(id)).statusCode).toBe(200);
    await expect.poll(async () => (await saved(id)).body.modelReservation).toBeUndefined();
    const events = await database.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, id));
    expect(events.find((event) => event.text.includes("as your organization allows"))).toBeDefined();
    expect(events.filter((event) => event.kind === "model_usage").at(-1)!.data).toMatchObject({
      served: "GLM-5.3 Flash",
      deployment: "accounts/fireworks/models/glm-5p3-flash",
      costUsd: 0.00065,
    });
    expect((await saved(id)).body.usage.model).toBeCloseTo(0.00065);
  });
});
