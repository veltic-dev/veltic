import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  boundedRequest,
  forward,
  GatewayBudgetError,
  gatewayToken,
  readGatewayToken,
  requestBoundUsd,
  reserveUsd,
  ROUTES,
} from "./proxy.ts";
import { GatewayRequestError } from "./request.ts";
import { resetGatewayHealth } from "./resilience.ts";

beforeEach(() => resetGatewayHealth());

const id = "01a1288a-6d9c-7ba6-a403-8fb14f723342";

describe("gateway tokens", () => {
  it("name exactly one workspace and can't be forged", () => {
    const token = gatewayToken("s3cret", id);
    expect(readGatewayToken("s3cret", token)).toBe(id);
    expect(readGatewayToken("s3cret", `Bearer ${token}`)).toBe(id);
    expect(readGatewayToken("other", token)).toBeNull();
    expect(readGatewayToken("s3cret", token.slice(0, -1) + (token.endsWith("A") ? "B" : "A"))).toBeNull();
    expect(readGatewayToken("s3cret", "sk-something-else")).toBeNull();
  });
});

describe("forward", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stream = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );

  it("forces the route's model, uses the real key and meters an Anthropic-style stream", async () => {
    process.env.FIREWORKS_API_KEY = "real-key";
    const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () =>
      stream([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1000,"cache_read_input_tokens":9000,"output_tokens":1}}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":500}}\n\n',
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const out = await forward({
      route: "fireworks",
      path: "/v1/messages",
      body: { model: "something-expensive", stream: true },
      headers: { "x-api-key": "vg_token", "anthropic-version": "2023-06-01" },
    });
    await new Response(out.body).text();
    const usage = await out.usage;
    expect(usage).toMatchObject({ input: 1000, cacheRead: 9000, output: 500, finishReasons: ["end_turn"] });
    expect(usage.costUsd).toBeCloseTo((1000 * 0.3 + 9000 * 0.006 + 500 * 1.2) / 1e6, 10);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.fireworks.ai/inference/v1/messages");
    expect(JSON.parse(String(init.body)).model).toBe("accounts/fireworks/models/deepseek-v4p1-flash");
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("real-key");
  });

  it("meters OpenAI-style usage, counting cached prompt tokens separately", async () => {
    process.env.FIREWORKS_API_KEY = "real-key";
    vi.stubGlobal("fetch", async () =>
      stream([
        'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
        'data: {"choices":[{"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":5000,"completion_tokens":200,"prompt_tokens_details":{"cached_tokens":4000}}}\n\n',
        "data: [DONE]\n\n",
      ]),
    );
    const out = await forward({ route: "fireworks", path: "/v1/chat/completions", body: {}, headers: {} });
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({ input: 1000, cacheRead: 4000, output: 200, finishReasons: ["tool_calls"] });
  });

  it("charges the reserved bound when a stream ends normally before final usage or a stop event", async () => {
    process.env.FIREWORKS_API_KEY = "test-key";
    vi.stubGlobal("fetch", async () =>
      stream([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"output_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"text":"partial"}}\n\n',
      ]),
    );
    const out = await forward({ route: "fireworks", path: "/v1/messages", body: { max_tokens: 500 }, headers: {} });
    await new Response(out.body).text();
    expect((await out.usage).costUsd).toBe(out.boundUsd);
    expect(out.boundUsd).toBeGreaterThan((100 * 0.3 + 1.2) / 1_000_000);
  });

  it("retries a pre-header failure once, and keeps a repeated failure nonbillable", async () => {
    process.env.FIREWORKS_API_KEY = "test-key";
    const request = { route: "fireworks", path: "/v1/messages", body: {}, headers: {} };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(stream(['data: {"usage":{"input_tokens":100}}\n\n']));
    vi.stubGlobal("fetch", fetcher);
    const out = await forward(request);
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({ input: 100 });
    expect(fetcher).toHaveBeenCalledTimes(2);

    resetGatewayHealth();
    fetcher.mockReset().mockRejectedValue(new TypeError("fetch failed"));
    const error = await forward(request).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ responseStarted: false });
    expect(error).toBeInstanceOf(GatewayRequestError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps a response failure after headers visible to metering without retrying", async () => {
    process.env.FIREWORKS_API_KEY = "test-key";
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
          },
          pull(controller) {
            controller.error(new Error("response connection reset"));
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const out = await forward({ route: "fireworks", path: "/v1/messages", body: {}, headers: {} });
    await Promise.all([
      expect(new Response(out.body).text()).rejects.toThrow("response connection reset"),
      expect(out.usage).rejects.toThrow("response connection reset"),
    ]);
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

describe("automation model allocations", () => {
  it("bounds input plus requested output before forwarding", () => {
    const input = { messages: [{ role: "user", content: "Check this app" }], max_tokens: 8192 };
    const price = ROUTES.fireworks!.price;
    const bounded = boundedRequest(input, price, 0.012);
    const inputTokens = Buffer.byteLength(JSON.stringify(input), "utf8") + 32_768;
    expect(Number(bounded.max_tokens)).toBeGreaterThan(0);
    expect(Number(bounded.max_tokens)).toBeLessThan(input.max_tokens);
    expect((inputTokens * price.input + Number(bounded.max_tokens) * price.output) / 1_000_000).toBeLessThanOrEqual(
      0.012,
    );
  });

  it("rejects oversized input with no network access and respects a smaller requested output", () => {
    const price = ROUTES.fireworks!.price;
    expect(() => boundedRequest({ messages: [{ role: "user", content: "x".repeat(100_000) }] }, price, 0.001)).toThrow(
      "set aside before it is sent",
    );
    expect(boundedRequest({ max_tokens: 10 }, price, 1).max_tokens).toBe(10);
    expect(() => boundedRequest({}, price, 0)).toThrow("Stopped at limit");
    /* The refusal carries both amounts; what is left rounds down and what is needed rounds up. */
    const refused = (() => {
      try {
        boundedRequest({ messages: [{ role: "user", content: "x".repeat(27_000) }] }, price, 0.0177);
      } catch (error) {
        return error as GatewayBudgetError;
      }
    })();
    expect(refused).toBeInstanceOf(GatewayBudgetError);
    expect(refused!.remainingUsd).toBe(0.0177);
    expect(refused!.neededUsd).toBeGreaterThan(0.0177);
    expect(refused!.message).toMatch(
      /^Stopped at limit\. \$0\.0177 is left, but the next model call needs \$0\.018\d /,
    );
    expect(reserveUsd(0.017_700_4, "up")).toBe("$0.0178");
    expect(reserveUsd(0.017_699_9, "down")).toBe("$0.0176");
    expect(reserveUsd(12.345, "down")).toBe("$12.34");
  });

  it.each(["openai", "anthropic"])("estimates %s image blocks independently of base64 transport size", (format) => {
    const image = (size: number) =>
      format === "openai"
        ? { type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(size)}` } }
        : { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(size) } };
    const body = (size: number) => ({ messages: [{ role: "user", content: [image(size)] }], max_tokens: 8192 });
    expect(boundedRequest(body(4_000_000), ROUTES.fireworks!.price, 0.79)).toEqual(body(4_000_000));
    expect(boundedRequest(body(4_000_000), ROUTES.fireworks!.price, 0.015).max_tokens).toBe(
      boundedRequest(body(100), ROUTES.fireworks!.price, 0.015).max_tokens,
    );
    expect(requestBoundUsd(body(4_000_000), ROUTES.fireworks!.price)).toBe(
      requestBoundUsd(body(100), ROUTES.fireworks!.price),
    );
    expect(
      requestBoundUsd(boundedRequest(body(4_000_000), ROUTES.fireworks!.price, 0.015), ROUTES.fireworks!.price),
    ).toBeLessThanOrEqual(0.015);
  });

  it("reserves an image allowance per block and continues to bound real text", () => {
    const image = { type: "image_url", image_url: { url: "https://example.test/screen.png" } };
    const body = (count: number) => ({ messages: [{ role: "user", content: Array(count).fill(image) }] });
    const price = ROUTES.fireworks!.price;
    expect(Number(boundedRequest(body(2), price, 0.02).max_tokens)).toBeLessThan(
      Number(boundedRequest(body(1), price, 0.02).max_tokens),
    );
    expect(() =>
      boundedRequest(
        { messages: [{ role: "user", content: `data:image/png;base64,${"A".repeat(100_000)}` }] },
        price,
        0.02,
      ),
    ).toThrow("set aside before it is sent");
  });
});
