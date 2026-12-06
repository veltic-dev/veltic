import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat, failedRequestCost, GatewayRequestError, resetGatewayHealth } from "./index.ts";

beforeEach(() => resetGatewayHealth());

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("bounded model requests", () => {
  const request = { messages: [{ role: "user" as const, content: "Check this app." }], maxCostUsd: 0.25 };

  it("retries once when the connection fails before headers and charges only the successful call", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed", { cause: { code: "EAI_AGAIN" } }))
      .mockResolvedValueOnce(
        Response.json({
          choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
      );
    vi.stubGlobal("fetch", fetcher);
    const result = await chat(request);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.costUsd).toBeCloseTo((100 * 0.3 + 20 * 1.2) / 1_000_000);
  });

  it.each(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "connect timed out", "fetch failed"])(
    "charges zero after two pre-header failures: %s",
    async (reason) => {
      vi.stubEnv("FIREWORKS_API_KEY", "test-key");
      const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError(reason));
      vi.stubGlobal("fetch", fetcher);
      const error = await chat(request).catch((failure: unknown) => failure);
      expect(error).toBeInstanceOf(GatewayRequestError);
      expect(error).toMatchObject({ responseStarted: false });
      expect(failedRequestCost(error, request.maxCostUsd)).toBe(0);
      expect(fetcher).toHaveBeenCalledTimes(2);
    },
  );

  it("retains the reservation and never retries when a response body fails after headers", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"choices":['));
          },
          pull(controller) {
            controller.error(new Error("connection reset during response"));
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const error = await chat(request).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ responseStarted: true });
    const charged = failedRequestCost(error, request.maxCostUsd);
    expect(charged).toBeGreaterThan(0);
    expect(charged).toBeLessThan(request.maxCostUsd);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("never charges the rest of a large budget for one broken response", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const broken = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"choices":['));
          },
          pull(controller) {
            controller.error(new TypeError("fetch failed"));
          },
        }),
      );
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => broken()),
    );
    const error = await chat({ ...request, maxCostUsd: 5 }).catch((failure: unknown) => failure);
    const charged = failedRequestCost(error, 5);
    /* A short prompt with 8,192 output tokens at $0.30 / $1.20 per million is about a cent. */
    expect(charged).toBeLessThan(0.05);
    expect(charged).toBeCloseTo((error as GatewayRequestError).boundUsd!);
  });

  it("charges nothing when the provider answers with an error status", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response("Payment required", { status: 402 })),
    );
    const error = await chat({ ...request, maxCostUsd: 5 }).catch((failure: unknown) => failure);
    expect(error).toMatchObject({ responseStarted: false });
    expect(failedRequestCost(error, 5)).toBe(0);
  });

  it("retries a provider 5xx once without charging it", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>(async () => new Response("Unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(chat({ messages: [{ role: "user", content: "Check this app." }], maxCostUsd: 0.25 })).rejects.toThrow(
      "degraded",
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects input that cannot fit before contacting a model", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "test-key");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    await expect(chat({ messages: [{ role: "user", content: "private text" }], maxCostUsd: 0.00001 })).rejects.toThrow(
      "set aside before it is sent",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});
