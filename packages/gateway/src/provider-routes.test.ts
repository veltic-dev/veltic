import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundedRequest, forward, providerRoute, requestBoundUsd, type KeyProvider, type ModelPrice } from "./proxy.ts";
import { checkProviderKey } from "./provider-keys.ts";
import { resetGatewayHealth } from "./resilience.ts";

const price: ModelPrice = { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 };
beforeEach(() => resetGatewayHealth());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
const streamed = (payload: unknown) =>
  new Response(`data: ${JSON.stringify(payload)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const request = (provider: KeyProvider, path: string, body: Record<string, unknown> = {}) =>
  forward({
    route: provider,
    selectedRoute: providerRoute(provider, "Selected model", "owner-selected-model", price),
    apiKey: "owner-private-provider-key",
    path,
    body,
    headers: {
      authorization: "Bearer workspace-token",
      "x-api-key": "workspace-token",
      "x-goog-api-key": "workspace-token",
    },
    log: () => {},
  });

describe("provider gateway routes", () => {
  it.each([
    ["anthropic", "/v1/messages", "https://api.anthropic.com/v1/messages", "x-api-key"],
    ["openai", "/v1/responses", "https://api.openai.com/v1/responses", "authorization"],
    ["openrouter", "/v1/chat/completions", "https://openrouter.ai/api/v1/chat/completions", "authorization"],
    ["fireworks", "/v1/messages", "https://api.fireworks.ai/inference/v1/messages", "x-api-key"],
    [
      "google",
      "/v1beta/models/attacker-model:streamGenerateContent",
      "https://generativelanguage.googleapis.com/v1beta/models/owner-selected-model:streamGenerateContent?alt=sse",
      "x-goog-api-key",
    ],
  ])("injects only the owner's %s key and forces the selected model", async (provider, path, url, header) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(streamed({ usage: { input_tokens: 100, output_tokens: 10 } }));
    vi.stubGlobal("fetch", fetcher);
    const output = await request(provider as KeyProvider, path!, { model: "attacker-model", max_tokens: 10 });
    await new Response(output.body).text();
    expect(await output.usage).toMatchObject({ input: 100, output: 10, billing: "your key" });
    const [upstream, init] = fetcher.mock.calls[0]!;
    expect(upstream).toBe(url);
    const headers = init!.headers as Record<string, string>;
    expect(headers[header!]).toBe(
      header === "authorization" ? "Bearer owner-private-provider-key" : "owner-private-provider-key",
    );
    expect(JSON.stringify(headers)).not.toContain("workspace-token");
    expect(JSON.parse(String(init?.body)).model).toBe(provider === "google" ? undefined : "owner-selected-model");
  });

  it("meters Anthropic cache reads and writes separately", async () => {
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(
          [
            'data: {"type":"message_start","message":{"usage":{"input_tokens":1000,"cache_read_input_tokens":5000,"cache_creation_input_tokens":2000,"output_tokens":1}}}',
            'data: {"type":"message_delta","usage":{"output_tokens":100}}',
            "",
          ].join("\n\n"),
        ),
    );
    const out = await request("anthropic", "/v1/messages");
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({
      input: 1000,
      output: 100,
      cacheRead: 5000,
      cacheWrite: 2000,
      costUsd: 0.009,
    });
  });

  it("accounts for Anthropic's one-hour cache writes in usage and bounds", async () => {
    const body = {
      max_tokens: 10,
      system: [{ type: "text", text: "Cached instructions", cache_control: { type: "ephemeral", ttl: "1h" } }],
    };
    expect(requestBoundUsd(body, price)).toBeGreaterThan(requestBoundUsd({ ...body, system: [] }, price));
    vi.stubGlobal("fetch", async () =>
      streamed({
        usage: {
          input_tokens: 1000,
          output_tokens: 100,
          cache_creation_input_tokens: 2000,
          cache_creation: { ephemeral_1h_input_tokens: 1000, ephemeral_5m_input_tokens: 1000 },
        },
      }),
    );
    const out = await request("anthropic", "/v1/messages", body);
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({ input: 1000, output: 100, cacheWrite: 2000, costUsd: 0.0095 });
  });

  it("meters OpenAI Responses usage from its completed response", async () => {
    vi.stubGlobal("fetch", async () =>
      streamed({
        type: "response.completed",
        response: {
          usage: { input_tokens: 1000, output_tokens: 100, input_tokens_details: { cached_tokens: 500 } },
        },
      }),
    );
    const out = await request("openai", "/v1/responses");
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({ input: 500, output: 100, cacheRead: 500, costUsd: 0.0021 });
  });

  it("meters Google's cached input and thinking output", async () => {
    vi.stubGlobal("fetch", async () =>
      streamed({
        candidates: [{ finishReason: "STOP" }],
        usageMetadata: {
          promptTokenCount: 1000,
          cachedContentTokenCount: 500,
          candidatesTokenCount: 100,
          thoughtsTokenCount: 200,
        },
      }),
    );
    const out = await request("google", "/v1beta/models/ignored:streamGenerateContent");
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({
      input: 500,
      cacheRead: 500,
      output: 300,
      costUsd: 0.0041,
      finishReasons: ["STOP"],
    });
  });

  it("uses OpenRouter's actual reported cost when present", async () => {
    vi.stubGlobal("fetch", async () =>
      streamed({ usage: { prompt_tokens: 500, completion_tokens: 100, cost: 0.0037 } }),
    );
    const out = await request("openrouter", "/v1/chat/completions");
    await new Response(out.body).text();
    expect(await out.usage).toMatchObject({ input: 500, output: 100, costUsd: 0.0037, providerCostUsd: 0.0037 });
  });

  it("charges the bounded request when a successful response omits usage", async () => {
    vi.stubGlobal("fetch", async () => streamed({ choices: [{ finish_reason: "stop" }] }));
    const out = await request("openrouter", "/v1/chat/completions", { max_tokens: 10 });
    await new Response(out.body).text();
    expect((await out.usage).costUsd).toBe(out.boundUsd);
  });

  it("retains the bound when a successful response has no body", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
    const out = await request("anthropic", "/v1/messages", { max_tokens: 10 });
    expect(out.body).toBeNull();
    expect((await out.usage).costUsd).toBe(out.boundUsd);
  });

  it("does not let token aliases understate the request reservation", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(streamed({ usage: { input_tokens: 100, output_tokens: 10 } }));
    vi.stubGlobal("fetch", fetcher);
    const out = await forward({
      route: "anthropic",
      selectedRoute: providerRoute("anthropic", "Claude", "claude", price),
      apiKey: "key",
      path: "/v1/messages",
      body: { max_tokens: 1_000_000, max_output_tokens: 1 },
      headers: {},
      maxCostUsd: 0.1,
    });
    await new Response(out.body).text();
    await out.usage;
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.max_tokens).toBeLessThan(2000);
    expect(body).not.toHaveProperty("max_output_tokens");
    expect(out.boundUsd).toBeLessThanOrEqual(0.1);
  });

  it("forces one completion and removes OpenRouter model fallback directives", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(streamed({ usage: { prompt_tokens: 100, completion_tokens: 10 } }));
    vi.stubGlobal("fetch", fetcher);
    const out = await request("openrouter", "/v1/chat/completions", {
      n: 20,
      models: ["expensive-backup"],
      fallbacks: ["expensive-backup"],
      route: "fallback",
      provider: { order: ["unapproved"], allow_fallbacks: true },
      max_tokens: 10,
    });
    await new Response(out.body).text();
    await out.usage;
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({
      model: "owner-selected-model",
      n: 1,
      provider: { data_collection: "deny", zdr: true, allow_fallbacks: false },
    });
    expect(body).not.toHaveProperty("models");
    expect(body).not.toHaveProperty("fallbacks");
    expect(body).not.toHaveProperty("route");
  });

  it.each([
    [
      "google",
      "/v1beta/models/ignored:streamGenerateContent",
      { contents: [{ parts: [{ inlineData: { mimeType: "application/pdf", data: "payload" } }] }] },
    ],
    ["openai", "/v1/responses", { tools: [{ type: "web_search" }] }],
    ["openrouter", "/v1/chat/completions", { plugins: [{ id: "web" }] }],
    ["anthropic", "/v1/messages", { tools: [{ name: "web_search", type: "web_search_20250305" }] }],
  ])("refuses independent provider costs for %s before dispatch", async (provider, path, body) => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    await expect(request(provider as KeyProvider, path as string, body as Record<string, unknown>)).rejects.toThrow(
      "unavailable",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not let one key's quota failure block another member", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Quota exceeded", { status: 429 }))
      .mockResolvedValueOnce(streamed({ usage: { input_tokens: 10, output_tokens: 10 } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(request("anthropic", "/v1/messages")).rejects.toThrow("Anthropic's rate or quota limit was reached");
    const out = await forward({
      route: "anthropic",
      selectedRoute: providerRoute("anthropic", "Selected model", "owner-selected-model", price),
      apiKey: "another-members-key",
      path: "/v1/messages",
      body: {},
      headers: {},
    });
    await new Response(out.body).text();
    expect((await out.usage).input).toBe(10);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("keeps retries on the chosen provider even with Fireworks backup enabled", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("Temporary failure", { status: 500 }))
      .mockResolvedValueOnce(streamed({ usage: { input_tokens: 10, output_tokens: 10 } }));
    vi.stubGlobal("fetch", fetcher);
    const out = await forward({
      route: "anthropic",
      selectedRoute: providerRoute("anthropic", "Claude", "claude", price),
      apiKey: "key",
      path: "/v1/messages",
      body: {},
      headers: {},
      backupModel: "GLM-5.3 Flash",
      log: () => {},
    });
    await new Response(out.body).text();
    await out.usage;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith("https://api.anthropic.com/"))).toBe(true);
  });

  it("redacts an echoed key in logs and returns an actionable provider error", async () => {
    const logs: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ error: { message: "Invalid owner-private-provider-key" } }), { status: 401 }),
    );
    await expect(
      forward({
        route: "anthropic",
        selectedRoute: providerRoute("anthropic", "Claude", "claude", price),
        apiKey: "owner-private-provider-key",
        path: "/v1/messages",
        body: {},
        headers: {},
        log: (event) => logs.push(event),
      }),
    ).rejects.toThrow("Anthropic rejected this API key");
    expect(JSON.stringify(logs)).not.toContain("owner-private-provider-key");
    expect(JSON.stringify(logs)).toContain("[redacted]");
  });
});

describe("inference body allowlists", () => {
  it.each([
    ["openai", "/v1/chat/completions", { messages: [{ role: "user", content: "Hello" }], temperature: 0.5 }],
    ["anthropic", "/v1/messages", { messages: [{ role: "user", content: "Hello" }], thinking: { type: "disabled" } }],
    ["openai", "/v1/responses", { input: "Hello", reasoning: { effort: "low" } }],
  ])("drops unknown fields for %s %s", async (provider, path, allowed) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(streamed({ usage: { input_tokens: 10, output_tokens: 1 } }));
    vi.stubGlobal("fetch", fetcher);
    const out = await request(provider as KeyProvider, path, {
      ...allowed,
      unpriced_future_feature: true,
      fallbacks: [{ model: "expensive" }],
      metadata: { private: true },
      provider: { order: ["unapproved"] },
      container: "managed",
    });
    await new Response(out.body).text();
    await out.usage;
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body).toMatchObject(allowed);
    for (const field of ["unpriced_future_feature", "fallbacks", "metadata", "container", "provider"])
      expect(body).not.toHaveProperty(field);
  });

  it("allows only pi inference betas and drops unknown or hosted-feature betas", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(streamed({ usage: { input_tokens: 10, output_tokens: 1 } }));
    vi.stubGlobal("fetch", fetcher);
    const out = await forward({
      route: "anthropic",
      path: "/v1/messages",
      body: {},
      apiKey: "fixture-key",
      selectedRoute: providerRoute("anthropic", "Claude", "claude", price),
      headers: {
        "anthropic-beta":
          "fine-grained-tool-streaming-2025-05-14, unknown-billing-feature,server-side-fallback-2026-07-01,interleaved-thinking-2025-05-14",
      },
    });
    await new Response(out.body).text();
    await out.usage;
    expect(fetcher.mock.calls[0]![1]?.headers).toMatchObject({
      "anthropic-beta": "fine-grained-tool-streaming-2025-05-14,interleaved-thinking-2025-05-14",
    });
  });
});

describe("provider bounds", () => {
  it.each([
    { max_output_tokens: 1000 },
    { max_completion_tokens: 1000 },
    { max_tokens: 1000 },
    { generationConfig: { maxOutputTokens: 1000, temperature: 0.3 } },
  ])("caps output in each wire format within the reservation", (body) => {
    const capped = boundedRequest(body, price, 0.09);
    expect(requestBoundUsd(capped, price)).toBeLessThanOrEqual(0.09);
    expect(JSON.stringify(capped)).not.toBe(JSON.stringify(body));
    expect((capped.generationConfig as { temperature?: number } | undefined)?.temperature).toBe(
      "generationConfig" in body ? 0.3 : undefined,
    );
  });

  it("reserves the highest long-context price and meters its actual tier", async () => {
    const tiered = {
      ...price,
      tiers: [{ inputTokensAbove: 1000, input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 }],
    };
    expect(requestBoundUsd({ max_tokens: 1000 }, tiered)).toBeGreaterThan(requestBoundUsd({ max_tokens: 1000 }, price));
    vi.stubGlobal("fetch", async () => streamed({ usage: { input_tokens: 1500, output_tokens: 100 } }));
    const out = await forward({
      route: "anthropic",
      selectedRoute: providerRoute("anthropic", "Claude", "claude", tiered),
      apiKey: "key",
      path: "/v1/messages",
      body: {},
      headers: {},
    });
    await new Response(out.body).text();
    expect((await out.usage).costUsd).toBe(0.008);
  });

  it("refuses an unaffordable request before provider access", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    await expect(
      forward({
        route: "anthropic",
        selectedRoute: providerRoute("anthropic", "Claude", "claude", price),
        apiKey: "key",
        path: "/v1/messages",
        body: {},
        headers: {},
        maxCostUsd: 0.001,
      }),
    ).rejects.toThrow("set aside before it is sent");
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("provider key checks", () => {
  it.each(["anthropic", "openai", "google", "openrouter"] as const)("checks %s without inference", async (provider) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetcher);
    expect(await checkProviderKey(provider, "private-key")).toEqual({ ok: true, message: "OK" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: "GET" });
    expect(String(fetcher.mock.calls[0]![0])).toContain(provider === "openrouter" ? "/v1/key" : "/models");
  });

  it("does not return an upstream body that echoes a key", async () => {
    vi.stubGlobal("fetch", async () => new Response("Your private-key is invalid", { status: 401 }));
    const result = await checkProviderKey("openai", "private-key");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("OpenAI rejected this API key");
    expect(result.message).not.toContain("private-key");
  });
});
