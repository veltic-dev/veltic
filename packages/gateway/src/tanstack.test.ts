import { chat, type StreamChunk } from "@tanstack/ai";
import { resolveDebugOption } from "@tanstack/ai/adapter-internals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestBoundUsd, ROUTES, type MeteredUsage } from "./proxy.ts";
import { resetGatewayHealth } from "./resilience.ts";
import { velticText, type SpendScope } from "./tanstack.ts";

const messages = [{ role: "user" as const, content: "Hello" }];
const usage = { prompt_tokens: 100, completion_tokens: 25, prompt_tokens_details: { cached_tokens: 20 } };
const expectedUsage = {
  input: 80,
  output: 25,
  cacheRead: 20,
  cacheWrite: 0,
  costUsd: (80 * 0.3 + 25 * 1.2 + 20 * 0.006) / 1_000_000,
};
const chunk = (choices: unknown[], extra: Record<string, unknown> = {}) =>
  `data: ${JSON.stringify({ id: "completion", object: "chat.completion.chunk", created: 0, model: "test", choices, ...extra })}\n\n`;
const content = chunk([{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }]);
const complete = chunk([{ index: 0, delta: {}, finish_reason: "stop" }]);
const encoded = (text: string) => new TextEncoder().encode(text);
const streamed = () =>
  new Response(`${content}${complete}${chunk([], { usage })}data: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const spendScope = (maxCostUsd = 0.02) => ({
  label: "ask:test",
  reserve: vi.fn<SpendScope["reserve"]>().mockResolvedValue({ ok: true, maxCostUsd }),
  record: vi.fn<SpendScope["record"]>(),
});
const collect = async (events: AsyncIterable<StreamChunk>) => {
  const result: StreamChunk[] = [];
  for await (const event of events) result.push(event);
  return result;
};

beforeEach(() => {
  resetGatewayHealth();
  vi.stubEnv("MODEL_MODE", "live");
  vi.stubEnv("FIREWORKS_API_KEY", "test-key");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("TanStack gateway bridge", () => {
  it("passes its reservation through forward, caps output and records streamed usage once", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => streamed());
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope(0.012);
    const events = await collect(
      chat({ threadId: "ask-test", adapter: velticText(scope), messages, modelOptions: { max_tokens: 8192 } }),
    );

    expect(
      events
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => event.delta)
        .join(""),
    ).toBe("Hello");
    expect(scope.reserve).toHaveBeenCalledOnce();
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expectedUsage));
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.fireworks.ai/inference/v1/chat/completions");
    const sent = JSON.parse(String(init!.body)) as Record<string, unknown>;
    expect(sent.model).toBe(ROUTES.fireworks!.model);
    expect(sent.stream_options).toEqual({ include_usage: true });
    expect(Number(sent.max_tokens)).toBeGreaterThan(0);
    expect(Number(sent.max_tokens)).toBeLessThan(8192);
    expect(requestBoundUsd(sent, ROUTES.fireworks!.price)).toBeLessThanOrEqual(0.012);
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer test-key");
  });

  it("records non-streaming structured output exactly once before its caller completes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          id: "completion",
          object: "chat.completion",
          created: 0,
          model: "test",
          choices: [{ index: 0, message: { role: "assistant", content: '{"answer":"Hello"}' }, finish_reason: "stop" }],
          usage,
        }),
      ),
    );
    const scope = spendScope();
    let persist!: () => void;
    scope.record.mockImplementation(() => new Promise<void>((resolve) => (persist = resolve)));
    let finished = false;
    const adapter = velticText(scope);
    const answer = adapter
      .structuredOutput({
        chatOptions: { threadId: "ask-test", model: adapter.model, messages, logger: resolveDebugOption(false) },
        outputSchema: {
          type: "object",
          properties: { answer: { type: "string" } },
          required: ["answer"],
          additionalProperties: false,
        },
      })
      .then((value) => {
        finished = true;
        return value.data;
      });
    await vi.waitFor(() => expect(scope.record).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    persist();
    expect(await answer).toEqual({ answer: "Hello" });
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expectedUsage));
  });

  it("waits for streamed usage recording before the turn finishes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async () => streamed()),
    );
    const scope = spendScope();
    let persist!: () => void;
    scope.record.mockImplementation(() => new Promise<void>((resolve) => (persist = resolve)));
    let finished = false;
    const answer = collect(chat({ threadId: "ask-test", adapter: velticText(scope), messages })).then((events) => {
      finished = true;
      return events;
    });
    await vi.waitFor(() => expect(scope.record).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    persist();
    expect((await answer).some((event) => event.type === "RUN_FINISHED")).toBe(true);
  });

  it("charges an aborted stream its own worst case, never the rest of the reservation", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(out) {
              out.enqueue(encoded(content));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope(0.02);
    const controller = new AbortController();
    for await (const event of chat({
      threadId: "ask-test",
      adapter: velticText(scope),
      messages,
      modelOptions: { max_tokens: 24 },
      abortController: controller,
    })) {
      if (event.type === "TEXT_MESSAGE_CONTENT") controller.abort();
    }
    await vi.waitFor(() => expect(scope.record).toHaveBeenCalledOnce());
    const charged = scope.record.mock.calls[0]![0] as MeteredUsage;
    const sent = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(charged.costUsd).toBeGreaterThan(0);
    expect(charged.costUsd).toBeCloseTo(requestBoundUsd(sent, ROUTES.fireworks!.price), 12);
    expect(charged.costUsd).toBeLessThan(0.011);
    expect(charged.costUsd).toBeLessThanOrEqual(0.02);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("charges a cleanly truncated stream without final usage at most its request bound", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(`${content}${complete}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } }),
      );
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope(0.02);
    await collect(
      chat({ threadId: "ask-test", adapter: velticText(scope), messages, modelOptions: { max_tokens: 24 } }),
    );
    const sent = JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as Record<string, unknown>;
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ costUsd: requestBoundUsd(sent, ROUTES.fireworks!.price) }),
    );
  });

  it("lets the gateway retry a failed connection and records zero only once", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope();
    const events = await collect(
      chat({ threadId: "ask-test", adapter: velticText(scope, { log: () => {} }), messages }),
    );
    expect(events.some((event) => event.type === "RUN_ERROR")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(scope.reserve).toHaveBeenCalledOnce();
    expect(scope.record).toHaveBeenCalledExactlyOnceWith({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0,
    });
  });

  it("keeps measured usage when the client cancels after the final event, before the body ends", async () => {
    // The OpenAI client stops at [DONE] and aborts, which errors the metering branch.
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded(`${content}${complete}${chunk([], { usage })}data: [DONE]\n\n`));
            init?.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("This operation was aborted", "AbortError")),
            );
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    const scope = spendScope();
    await collect(chat({ threadId: "ask-test", adapter: velticText(scope), messages }));
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(expectedUsage));
  });

  it("still charges the bound when the stream aborts before its usage arrives", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded(`${content}${complete}`));
            init?.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("This operation was aborted", "AbortError")),
            );
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      }),
    );
    const scope = spendScope(0.012);
    const abort = new AbortController();
    const events = chat({ threadId: "ask-test", adapter: velticText(scope), messages, abortController: abort });
    for await (const event of events) if (event.type === "TEXT_MESSAGE_CONTENT") abort.abort();
    await vi.waitFor(() => expect(scope.record).toHaveBeenCalledOnce());
    const recorded = scope.record.mock.calls[0]![0];
    expect(recorded).toMatchObject({ input: 0, output: 0 });
    expect(recorded.costUsd).toBeGreaterThan(0);
    expect(recorded.costUsd).toBeLessThanOrEqual(0.012);
  });

  it("returns a gateway limit refusal as a 402 the client reports, recording nothing spent", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope(1e-7);
    const events = await collect(chat({ threadId: "ask-test", adapter: velticText(scope), messages }));
    expect(events.some((event) => event.type === "RUN_ERROR" && event.message.includes("Stopped at limit"))).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
    expect(scope.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ costUsd: 0 }));
  });

  it("sends nothing when the spending reservation is refused", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope();
    scope.reserve.mockResolvedValue({ ok: false, status: 402, message: "Member monthly budget reached." });
    const events = await collect(chat({ threadId: "ask-test", adapter: velticText(scope), messages }));
    expect(events.some((event) => event.type === "RUN_ERROR" && event.message.includes("monthly budget"))).toBe(true);
    expect(scope.reserve).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
    expect(scope.record).not.toHaveBeenCalled();
  });

  it("uses deterministic fake responses in mock mode", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const scope = spendScope();
    const run = async () => {
      const events = await collect(
        chat({
          threadId: "ask-test",
          adapter: velticText(scope, { responses: [{ text: "Hello from Ask" }] }),
          messages,
        }),
      );
      return events.map((event) =>
        Object.fromEntries(Object.entries(event).filter(([key]) => !["runId", "messageId", "timestamp"].includes(key))),
      );
    };
    expect(await run()).toEqual(await run());
    expect(fetcher).not.toHaveBeenCalled();
    expect(scope.reserve).not.toHaveBeenCalled();
    expect(scope.record).not.toHaveBeenCalled();
  });

  it("requires a provider key in live mode without returning a fake response", () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    expect(() => velticText(spendScope(), { responses: [{ text: "This is a mock" }] })).toThrow("Fireworks key");
  });
});
