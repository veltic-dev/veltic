import { chat as tanstackChat, type StreamChunk } from "@tanstack/ai";
import { resolveDebugOption } from "@tanstack/ai/adapter-internals";
import { internalModel } from "@veltic/shared";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat, gatewayConfigured, withGatewayKey } from "./index.ts";
import { embed, lexicalVector } from "./embeddings.ts";
import { resetGatewayHealth } from "./resilience.ts";
import { requestBoundUsd } from "./proxy.ts";
import { velticText, type SpendScope } from "./tanstack.ts";
import type { GatewayCredential } from "./credentials.ts";

const anthropic: GatewayCredential = { provider: "anthropic", key: "sk-ant-owner-key" };
const openai: GatewayCredential = { provider: "openai", key: "sk-openai-owner-key" };
const openrouter: GatewayCredential = { provider: "openrouter", key: "sk-or-owner-key" };
const sse = (events: unknown[]) =>
  new Response(events.map((event) => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const spendScope = (maxCostUsd = 0.05) => ({
  label: "ask:test",
  reserve: vi.fn<SpendScope["reserve"]>().mockResolvedValue({ ok: true, maxCostUsd }),
  record: vi.fn<SpendScope["record"]>(),
});
const collect = async (events: AsyncIterable<StreamChunk>) => {
  const result: StreamChunk[] = [];
  for await (const event of events) result.push(event);
  return result;
};
const sent = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>, call = 0) => {
  const [url, init] = fetcher.mock.calls[call]!;
  return {
    url,
    headers: init!.headers as Record<string, string>,
    body: JSON.parse(String(init!.body)) as Record<string, unknown>,
  };
};

beforeEach(() => {
  resetGatewayHealth();
  vi.stubEnv("MODEL_MODE", "live");
  vi.stubEnv("FIREWORKS_API_KEY", "");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Veltic's own calls follow the configured provider", () => {
  it("sends Anthropic keys to the native Messages API and meters at the listed price", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [
          { type: "text", text: "Checking." },
          { type: "tool_use", id: "toolu_1", name: "lookup", input: { query: "board" } },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 1000, output_tokens: 200 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await withGatewayKey(anthropic, () =>
      chat({
        messages: [
          { role: "system", content: "Be brief." },
          { role: "user", content: "What is on the board?" },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "toolu_0", type: "function", function: { name: "lookup", arguments: '{"query":"x"}' } }],
          },
          { role: "tool", tool_call_id: "toolu_0", content: "Nothing yet" },
        ],
        tools: [
          {
            type: "function",
            function: { name: "lookup", description: "Find tasks", parameters: { type: "object", properties: {} } },
          },
        ],
        maxTokens: 500,
        log: () => {},
      }),
    );
    const { url, headers, body } = sent(fetcher);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(headers["x-api-key"]).toBe(anthropic.key);
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers.authorization).toBeUndefined();
    expect(body).toMatchObject({
      model: "claude-haiku-5-5",
      system: "Be brief.",
      max_tokens: 500,
      thinking: { type: "disabled" },
      cache_control: { type: "ephemeral" },
      tool_choice: { type: "auto" },
      tools: [{ name: "lookup", description: "Find tasks", input_schema: { type: "object", properties: {} } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "What is on the board?" }] },
        { role: "assistant", content: [{ type: "tool_use", id: "toolu_0", name: "lookup", input: { query: "x" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_0", content: "Nothing yet" }] },
      ],
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("reasoning_effort");
    expect(result.message).toEqual({
      role: "assistant",
      content: "Checking.",
      tool_calls: [{ id: "toolu_1", type: "function", function: { name: "lookup", arguments: '{"query":"board"}' } }],
    });
    expect(result.finishReason).toBe("tool_calls");
    const price = internalModel("anthropic").cost;
    expect(result.costUsd).toBeCloseTo((1000 * price.input + 200 * price.output) / 1_000_000, 12);
    expect(result.served).toBe("Claude Haiku 5.5");
  });

  it("meters Anthropic cache reads and writes at their own rates", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValueOnce(
        Response.json({
          id: "msg_cache",
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "Cached." }],
          stop_reason: "end_turn",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 4000,
            cache_creation_input_tokens: 2000,
            output_tokens: 50,
          },
        }),
      ),
    );
    const result = await withGatewayKey(anthropic, () =>
      chat({ messages: [{ role: "user", content: "Hello" }], maxTokens: 100, log: () => {} }),
    );
    const price = internalModel("anthropic").cost;
    expect(price.cacheRead).toBeLessThan(price.input);
    expect(price.cacheWrite).toBeGreaterThan(price.input);
    expect(result.costUsd).toBeCloseTo(
      (100 * price.input + 4000 * price.cacheRead + 2000 * price.cacheWrite + 50 * price.output) / 1_000_000,
      12,
    );
    expect(result.usage).toMatchObject({ prompt: 6100, completion: 50, cacheRead: 4000 });
  });

  it("meters OpenAI cached prompt tokens at the cache read rate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { role: "assistant", content: "Cached." }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1000, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 800 } },
        }),
      ),
    );
    const result = await withGatewayKey(openai, () =>
      chat({ messages: [{ role: "user", content: "Hello" }], maxTokens: 100, log: () => {} }),
    );
    const price = internalModel("openai").cost;
    expect(result.costUsd).toBeCloseTo((200 * price.input + 800 * price.cacheRead + 20 * price.output) / 1_000_000, 12);
  });

  it("asks Anthropic for structured output without unsupported schema bounds", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        id: "msg_2",
        content: [{ type: "text", text: '{"title":"Fix login"}' }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await withGatewayKey(anthropic, () =>
      chat({
        messages: [{ role: "user", content: "Name the task" }],
        output: { name: "task", schema: z.object({ title: z.string().min(3).max(80) }) },
      }),
    );
    expect(result.data).toEqual({ title: "Fix login" });
    const format = (sent(fetcher).body.output_config as { format: { type: string; schema: unknown } }).format;
    expect(format.type).toBe("json_schema");
    expect(JSON.stringify(format.schema)).not.toMatch(/minLength|maxLength/);
    expect(format.schema).toMatchObject({ properties: { title: { type: "string" } }, additionalProperties: false });
  });

  it.each([
    [
      openai,
      "https://api.openai.com/v1/chat/completions",
      { model: "gpt-6-luna", max_completion_tokens: 300 },
      ["max_tokens", "temperature", "reasoning_effort"],
    ],
    [
      openrouter,
      "https://openrouter.ai/api/v1/chat/completions",
      { model: "deepseek/deepseek-v4.1-flash", max_tokens: 300, temperature: 0.2 },
      ["reasoning_effort"],
    ],
  ])("sends %o keys to that provider's model", async (credential, endpoint, expected, absent) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        choices: [{ message: { role: "assistant", content: "Done" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    await withGatewayKey(credential, () => chat({ messages: [{ role: "user", content: "Hi" }], maxTokens: 300 }));
    const { url, headers, body } = sent(fetcher);
    expect(url).toBe(endpoint);
    expect(headers.authorization).toBe(`Bearer ${credential.key}`);
    expect(body).toMatchObject(expected);
    expect(Object.keys(body).filter((name) => absent.includes(name))).toEqual([]);
  });

  it("streams Anthropic answers to Ask through the TanStack adapter and records spend once", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        sse([
          { type: "message_start", message: { id: "msg_3", usage: { input_tokens: 400, output_tokens: 1 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "ping" },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Two tasks " } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "are waiting." } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 30 } },
          { type: "message_stop" },
        ]),
      );
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope();
    const events = await collect(
      tanstackChat({
        threadId: "ask-anthropic",
        adapter: velticText(scope, { credential: anthropic }),
        messages: [{ role: "user", content: "What is waiting?" }],
        modelOptions: { max_tokens: 400, temperature: 0.2, reasoning_effort: "none" },
      }),
    );
    expect(
      events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
    ).toBe("Two tasks are waiting.");
    const { url, body } = sent(fetcher);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(body).toMatchObject({
      model: "claude-haiku-5-5",
      stream: true,
      thinking: { type: "disabled" },
      cache_control: { type: "ephemeral" },
    });
    expect(body).not.toHaveProperty("stream_options");
    const price = internalModel("anthropic").cost;
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        input: 400,
        output: 30,
        billing: "your key",
        served: "Claude Haiku 5.5",
        costUsd: (400 * price.input + 30 * price.output) / 1_000_000,
      }),
    );
  });

  it("returns Anthropic structured output to TanStack callers in their format", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          id: "msg_4",
          content: [{ type: "text", text: '{"answer":"Hello"}' }],
          stop_reason: "end_turn",
          usage: { input_tokens: 20, output_tokens: 4 },
        }),
      ),
    );
    const scope = spendScope();
    const adapter = velticText(scope, { credential: anthropic });
    const answer = await adapter.structuredOutput({
      chatOptions: {
        threadId: "ask-test",
        model: adapter.model,
        messages: [{ role: "user", content: "Hi" }],
        logger: resolveDebugOption(false),
      },
      outputSchema: {
        type: "object",
        properties: { answer: { type: "string" } },
        required: ["answer"],
        additionalProperties: false,
      },
    });
    expect(answer.data).toEqual({ answer: "Hello" });
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: 20, output: 4 }));
  });

  it("is configured by any scoped provider key and never bills the operator for it", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "operator-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    await withGatewayKey(anthropic, async () => {
      expect(gatewayConfigured()).toBe(true);
      const scope = spendScope();
      const [vector] = await embed(["Login fails on Safari"], scope);
      expect(vector).toEqual(lexicalVector("Login fails on Safari"));
      expect(scope.reserve).not.toHaveBeenCalled();
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("request bounds", () => {
  it("ignore a long-prompt tier the estimated input cannot reach", () => {
    const price = internalModel("anthropic").cost;
    const body = { messages: [{ role: "user", content: "Hi" }], max_tokens: 400 };
    expect(requestBoundUsd(body, price)).toBe(requestBoundUsd(body, { ...price, tiers: [] }));
    const long = { ...body, messages: [{ role: "user", content: "x".repeat(120_000) }] };
    expect(requestBoundUsd(long, price)).toBeGreaterThan(requestBoundUsd(long, { ...price, tiers: [] }));
  });
});

describe("local lexical vectors", () => {
  it("rank shared wording above unrelated text", () => {
    const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * b[index]!, 0);
    const login = lexicalVector("Login button fails on Safari");
    expect(cosine(login, lexicalVector("Safari login button fails"))).toBeGreaterThan(
      cosine(login, lexicalVector("Invoice totals round incorrectly")),
    );
    expect(Math.hypot(...login)).toBeCloseTo(1, 10);
  });
});
