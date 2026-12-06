import { encryptSecret, monthlyBudgetRoom, schema } from "@veltic/db";
import { resetGatewayHealth } from "@veltic/gateway";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import type { StreamChunk } from "@tanstack/ai";
import { Telemetry, withTelemetryScope } from "../src/telemetry.ts";
import { askReply, internalModel, type AskReply } from "@veltic/shared";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { askSpendScope } from "../src/domains/ask/spend.ts";
import { askTurn } from "../src/domains/ask/turn.ts";
import { loadIds } from "./fixtures/index.ts";
import { signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let caller: { userId: string; accountId: string };

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  const me = (await trpc(ctx.app, pawel, "query", "account.me", {})).data;
  caller = { userId: me.userId, accountId: me.accountId };
});
afterAll(() => ctx?.stop());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetGatewayHealth();
});

function body(question = "What needs me?", projectId: string | null = null) {
  return {
    threadId: "ask-browser-session",
    runId: "ask-run",
    messages: [{ id: "user-message", role: "user", content: question }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: { projectId, history: [] },
  };
}
function post(session: Session | null, requestBody = body(), origin = WEB) {
  return ctx.app.inject({
    method: "POST",
    url: "/ask/chat",
    headers: {
      origin,
      ...(session ? { cookie: session.cookie } : {}),
    },
    payload: requestBody,
  });
}
function events(text: string): Array<Record<string, unknown>> {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)));
}
function payload(text: string): AskReply {
  const all = events(text);
  const metadata = all.filter((event) => event.type === "CUSTOM" && event.name === "ask.reply");
  expect(metadata).toHaveLength(1);
  return askReply.parse(metadata[0]!.value);
}

/* This route is not an operation, so the registry's generated privacy test cannot cover it. */
describe("Ask SSE privacy", () => {
  it("requires a signed-in session and rejects an untrusted origin", async () => {
    expect((await post(null)).statusCode).toBe(401);
    expect((await post(pawel, body(), "https://untrusted.example")).statusCode).toBe(403);
  });

  it("never reads another account's projects, tasks or agents, even with a borrowed thread id", async () => {
    const res = await post(olga);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    const answer = payload(res.body);
    expect(JSON.stringify(answer)).not.toMatch(/LUM-|FRY-|Lumen|Ferryman|CSV validation|Email sign-in/);
    for (const id of Object.values(ids)) expect(JSON.stringify(answer)).not.toContain(id);
    const scoped = await post(olga, body("What needs me?", ids.lumen));
    expect(events(scoped.body).at(-1)).toMatchObject({ type: "RUN_ERROR" });
    expect(events(scoped.body).some((event) => event.type === "TEXT_MESSAGE_CONTENT")).toBe(false);
  });

  it("keeps other members' private agents and non-member projects absent", async () => {
    const answer = payload((await post(sarah)).body);
    expect(Object.values(answer.refs).map((ref) => ref.id)).not.toContain(ids.pawelLumen);
    expect(Object.values(answer.refs).map((ref) => ref.id)).not.toContain(ids.pawelFerryman);
    expect(JSON.stringify(answer)).not.toMatch(/Ferryman|CSV import|Email sign-in/);
    const scoped = await post(sarah, body("What needs me?", ids.ferryman));
    expect(events(scoped.body).some((event) => event.type === "TEXT_MESSAGE_CONTENT")).toBe(false);
  });

  it("does not trust client messages or forwarded agent ids as data authorization", async () => {
    const request = {
      ...body("What is Pawel working on?"),
      forwardedProps: { projectId: null, history: [], agentId: ids.pawelLumen },
    };
    const answer = payload((await post(sarah, request)).body);
    expect(answer.text).toMatch(/private/);
    expect(Object.values(answer.refs).filter((ref) => ref.kind === "agent")).toEqual([]);
  });

  it("rejects malformed questions without starting a model run", async () => {
    expect((await post(pawel, body(""))).statusCode).toBe(400);
    expect((await post(pawel, { ...body(), threadId: "" })).statusCode).toBe(400);
  });
});

describe("Ask pilot gate", () => {
  it("produces identical mock AG-UI sequences and progressive text without spend", async () => {
    const normalize = (text: string) =>
      JSON.parse(JSON.stringify(events(text)), (key, value) =>
        ["runId", "threadId", "messageId", "timestamp"].includes(key) ? "<id>" : value,
      );
    const before = await ctx.db.select().from(schema.memberSpend);
    const first = await post(pawel);
    const second = await post(pawel);
    expect(normalize(first.body)).toEqual(normalize(second.body));
    const chunks = events(first.body);
    expect(chunks.filter((chunk) => chunk.type === "TEXT_MESSAGE_CONTENT").length).toBeGreaterThan(2);
    expect(chunks.at(-1)).toMatchObject({ type: "RUN_FINISHED" });
    expect(await ctx.db.select().from(schema.memberSpend)).toEqual(before);
    expect(
      chunks
        .filter((chunk) => chunk.type === "TEXT_MESSAGE_CONTENT")
        .map((chunk) => chunk.delta)
        .join(""),
    ).not.toMatch(/\[agent:/);
  });

  it("measures server time to the first mock text event", async () => {
    let firstTextMs = Infinity;
    for await (const _event of askTurn(
      { ...caller, db: ctx.db },
      { question: "What needs me?", projectId: null, history: [] },
      {
        threadId: "latency-gate",
        onFirstText: (ms) => {
          firstTextMs = ms;
        },
      },
    )) {
      /* Consume the same stream the route encodes. */
    }
    await writeFile("/tmp/veltic-ask-latency.json", JSON.stringify({ firstTextMs }));
    expect(firstTextMs).toBeLessThan(2000);
  });

  it("settles member_spend to the gateway's classifier and streaming writer usage", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
    const usage = { prompt_tokens: 100, completion_tokens: 20 };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      if (!request.stream)
        return Response.json({
          id: "classify",
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  intent: "needs",
                  agent: null,
                  task: null,
                  project: null,
                  column: null,
                  instruction: "",
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage,
        });
      return new Response(
        [
          { choices: [{ delta: { role: "assistant", content: "Your work needs attention." }, finish_reason: null }] },
          { choices: [{ delta: {}, finish_reason: "stop" }] },
          { choices: [], usage },
        ]
          .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
          .join("") + "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const before = await ctx.db.select().from(schema.memberSpend);
    const operator = new InMemorySpanExporter();
    const organization = new InMemorySpanExporter();
    const telemetry = new Telemetry({
      operatorExporter: operator,
      loadOrganization: async () => ({
        accountId: caller.accountId,
        endpoint: "https://collector.example/v1/traces",
        protocol: "http/json",
        headers: {},
        captureContent: true,
        revision: 1,
      }),
      organizationExporter: () => organization,
    });
    const chunks: StreamChunk[] = [];
    await telemetry.run(() =>
      withTelemetryScope(
        {
          accountId: caller.accountId,
          deskId: "shared-desk",
          deskScope: "project",
          redact: (text) => text,
        },
        async () => {
          for await (const chunk of askTurn(
            { ...caller, db: ctx.db },
            { question: "What needs me?", projectId: null, history: [] },
            { threadId: "ask-telemetry" },
          ))
            chunks.push(chunk);
        },
      ),
    );
    const response = { body: chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") };
    try {
      await telemetry.flush();
      const spans = operator.getFinishedSpans();
      expect(spans).toHaveLength(2);
      for (const span of spans) {
        expect(span.name).toBe("chat DeepSeek V4.1 Flash");
        expect(span.attributes).toMatchObject({
          "veltic.account.id": caller.accountId,
          "gen_ai.usage.input_tokens": 100,
          "gen_ai.usage.output_tokens": 20,
          "gen_ai.response.finish_reasons": ["stop"],
          "veltic.retries": 0,
        });
        expect(span.attributes["veltic.charged_usd"]).toBeCloseTo((100 * 0.3 + 20 * 1.2) / 1_000_000, 12);
        expect(span.attributes["veltic.first_byte_ms"]).toEqual(expect.any(Number));
      }
      expect(organization.getFinishedSpans()).toEqual([]);
      expect(JSON.stringify(spans)).not.toMatch(
        /Your work needs attention|What needs me|Email sign-in|Lumen|test-only-key/,
      );
    } finally {
      await telemetry.shutdown();
    }
    expect(payload(response.body)).toMatchObject({ text: "Your work needs attention.", live: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const calls = fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(calls[0].response_format.type).toBe("json_schema");
    expect(calls[1].stream_options).toEqual({ include_usage: true });
    const rows = (await ctx.db.select().from(schema.memberSpend)).filter(
      (row) => !before.some((old) => old.id === row.id),
    );
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({
        ownerUserId: caller.userId,
        accountId: caller.accountId,
        workspaceId: null,
        productRunId: null,
      });
    const total = rows.reduce((sum, row) => sum + row.amount, 0);
    expect(total).toBeCloseTo((2 * (100 * 0.3 + 20 * 1.2)) / 1_000_000, 12);
    const billing = await trpc(ctx.app, pawel, "query", "teams.spend", {});
    expect(
      billing.data.members.find((member: { id: string }) => member.id === caller.userId).total,
    ).toBeGreaterThanOrEqual(Math.round(total * 10_000) / 10_000);
  });

  it("answers with the organization's Anthropic key through the native Messages API", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    const id = randomUUID();
    await ctx.db.insert(schema.providerKeys).values({
      id,
      accountId: caller.accountId,
      ownerUserId: null,
      scope: "organization",
      provider: "anthropic",
      enabled: true,
      checkStatus: "ok",
      last4: "test",
      ...encryptSecret("sk-ant-organization-test", { id, accountId: caller.accountId }),
    });
    const usage = { input_tokens: 100, output_tokens: 20 };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      if (!request.stream)
        return Response.json({
          id: "classify",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                intent: "needs",
                agent: null,
                task: null,
                project: null,
                column: null,
                instruction: "",
              }),
            },
          ],
          stop_reason: "end_turn",
          usage,
        });
      return new Response(
        [
          { type: "message_start", message: { id: "write", usage: { input_tokens: 100, output_tokens: 1 } } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Your work needs attention." } },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 20 } },
          { type: "message_stop" },
        ]
          .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const before = await ctx.db.select().from(schema.memberSpend);
    const chunks: StreamChunk[] = [];
    try {
      for await (const chunk of askTurn(
        { ...caller, db: ctx.db },
        { question: "What needs me?", projectId: null, history: [] },
        { threadId: "ask-anthropic" },
      ))
        chunks.push(chunk);
    } finally {
      await ctx.db.delete(schema.providerKeys).where(eq(schema.providerKeys.id, id));
    }
    const text = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("");
    expect(payload(text)).toMatchObject({ text: "Your work needs attention.", live: true });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      "https://api.anthropic.com/v1/messages",
      "https://api.anthropic.com/v1/messages",
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect((init!.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-organization-test");
      expect(JSON.parse(String(init!.body)).model).toBe("claude-haiku-5-5");
    }
    const rows = (await ctx.db.select().from(schema.memberSpend)).filter(
      (row) => !before.some((old) => old.id === row.id),
    );
    const price = internalModel("anthropic").cost;
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(
      (2 * (100 * price.input + 20 * price.output)) / 1_000_000,
      12,
    );
  });

  it("explains that official CLI sign-ins cannot serve Ask when no model key exists", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const run = async () => {
      for await (const _chunk of askTurn(
        { ...caller, db: ctx.db },
        { question: "What needs me?", projectId: null, history: [] },
        { threadId: "ask-no-key" },
      ));
    };
    await expect(run()).rejects.toThrow(/Official coding CLIs such as Claude Code and Codex sign in inside/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("holds monthly room across Ask and agent calls, then settles within the turn cap", async () => {
    const where = and(
      eq(schema.memberSpend.accountId, caller.accountId),
      eq(schema.memberSpend.ownerUserId, caller.userId),
    );
    await ctx.db.delete(schema.memberSpend).where(where);
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: 0.02 })
      .where(
        and(eq(schema.accountMembers.accountId, caller.accountId), eq(schema.accountMembers.userId, caller.userId)),
      );
    const one = askSpendScope({ ...caller, db: ctx.db }, null);
    const two = askSpendScope({ ...caller, db: ctx.db }, null);
    const first = await one.reserve();
    expect(first).toEqual({ ok: true, maxCostUsd: 0.02 });
    expect(await two.reserve()).toMatchObject({ ok: false, status: 402 });
    expect(
      await ctx.db.transaction((tx) =>
        monthlyBudgetRoom(tx, { accountId: caller.accountId, ownerUserId: caller.userId, projectId: null }),
      ),
    ).toMatchObject({ remaining: 0 });
    await one.record({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.001 });
    expect(await one.reserve()).toEqual({ ok: true, maxCostUsd: 0.019 });
    await one.record({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0.019 });
    expect(await one.reserve()).toMatchObject({ ok: false, status: 402 });
    const rows = await ctx.db.select().from(schema.memberSpend).where(where);
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBeCloseTo(0.02, 12);
  });

  it("applies the existing project-team monthly limit to scoped Ask calls", async () => {
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: null })
      .where(
        and(eq(schema.accountMembers.accountId, caller.accountId), eq(schema.accountMembers.userId, caller.userId)),
      );
    await ctx.db.delete(schema.memberSpend).where(eq(schema.memberSpend.projectId, ids.lumen));
    const [team] = await ctx.db
      .insert(schema.teams)
      .values({
        accountId: caller.accountId,
        name: "Ask budget test",
        settings: { monthlyBudget: 0.015 },
      })
      .returning();
    await ctx.db
      .insert(schema.teamProjects)
      .values({ accountId: caller.accountId, teamId: team!.id, projectId: ids.lumen });
    const first = askSpendScope({ ...caller, db: ctx.db }, ids.lumen);
    const second = askSpendScope({ ...caller, db: ctx.db }, ids.lumen);
    expect(await first.reserve()).toEqual({ ok: true, maxCostUsd: 0.015 });
    expect(await second.reserve()).toMatchObject({ ok: false, status: 402, message: "Team monthly budget reached." });
    await first.record({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0.001 });
    expect(await second.reserve()).toEqual({ ok: true, maxCostUsd: 0.014 });
    await second.record({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    await ctx.db
      .update(schema.teams)
      .set({ settings: { monthlyBudget: 0 } })
      .where(eq(schema.teams.id, team!.id));
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const answer = payload((await post(pawel, body("How is Lumen going?"))).body);
    expect(answer.live).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("aborts active Ask calls before shutdown waits for connections", async () => {
    vi.stubEnv("MODEL_MODE", "live");
    vi.stubEnv("FIREWORKS_API_KEY", "test-only-key");
    let aborted = false;
    const started = Promise.withResolvers<void>();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new DOMException("Aborted", "AbortError"));
            },
            { once: true },
          );
          started.resolve();
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const pending = post(pawel);
    // Start injection before asking Fastify to close.
    const result = Promise.resolve(pending);
    await Promise.race([
      started.promise,
      result.then(() => {
        throw new Error("Ask completed before starting its provider request");
      }),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
    await ctx.app.close();
    expect(aborted).toBe(true);
    await result;
  });
});
