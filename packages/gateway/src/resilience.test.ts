import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chat,
  failedRequestCost,
  forward,
  gatewayDeploymentHealth,
  GatewayUnavailableError,
  resetGatewayHealth,
  ROUTES,
  type GatewayLog,
  type GatewayProgress,
} from "./index.ts";

const primary = "accounts/fireworks/models/deepseek-v4p1-flash";
const pinned = "accounts/fireworks/models/deepseek-v4p1-flash-1017";
const request = {
  route: "fireworks",
  path: "/v1/messages",
  body: { messages: [{ role: "user", content: "private prompt" }] },
  headers: {},
};
const answer = () =>
  Response.json({
    choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  });
const modelSent = (fetcher: ReturnType<typeof vi.fn<typeof fetch>>, index: number) =>
  JSON.parse(String(fetcher.mock.calls[index]?.[1]?.body)).model;
const consume = async (result: Awaited<ReturnType<typeof forward>>) => {
  await new Response(result.body).text();
  return result.usage;
};

beforeEach(() => {
  resetGatewayHealth();
  vi.stubEnv("FIREWORKS_API_KEY", "provider-test-key");
  vi.stubEnv("FIREWORKS_MODEL", "");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("provider resilience", () => {
  it("charges a non-streaming timed-out attempt's bound and retries once", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => new Promise<Response>(() => {}))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const progress: GatewayProgress[] = [];
    const call = chat({
      messages: [{ role: "user", content: "private prompt" }],
      maxCostUsd: 1,
      onProgress: (event) => {
        progress.push(event);
      },
      log: () => {},
    });
    await vi.advanceTimersByTimeAsync(100);
    const result = await call;
    expect(fetcher).toHaveBeenCalledTimes(2);
    const firstBound = progress.find((event) => event.type === "started")!.boundUsd!;
    expect(firstBound).toBeGreaterThan(0);
    expect(result.costUsd).toBeCloseTo(firstBound + (100 * 0.3 + 20 * 1.2) / 1_000_000, 12);
  });

  it("retains both timeout bounds when the non-streaming retry also times out", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const bounds: number[] = [];
    const call = chat({
      messages: [{ role: "user", content: "private prompt" }],
      maxCostUsd: 1,
      onProgress: (event) => {
        if (event.type === "started") bounds.push(event.boundUsd!);
      },
      log: () => {},
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(200);
    const failure = await call;
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(failedRequestCost(failure, 1)).toBeCloseTo(
      bounds.reduce((sum, bound) => sum + bound, 0),
      12,
    );
  });

  it("charges the first timeout even when its bound leaves no retry budget", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const call = chat({
      messages: [{ role: "user", content: "private prompt" }],
      maxCostUsd: 0.011,
      log: () => {},
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(failedRequestCost(await call, 0.011)).toBeGreaterThan(0.0109);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it.each(["1", "date"])("honours short retry-after (%s) and charges only the successful response", async (header) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-25T12:00:00Z"));
    vi.stubEnv("FIREWORKS_MODEL", primary);
    const retryAfter = header === "date" ? new Date(Date.now() + 1000).toUTCString() : header;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": retryAfter } }))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const call = chat({ messages: [{ role: "user", content: "private prompt" }], log: () => {} });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const result = await call;
    expect(result.costUsd).toBeCloseTo((100 * 0.3 + 20 * 1.2) / 1_000_000, 12);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(modelSent(fetcher, 1)).toBe(primary);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["60", "date", null, "invalid"])(
    "fails fast for a long or missing retry-after (%s) without a charge",
    async (header) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-10-25T12:00:00Z"));
      const retryAfter = header === "date" ? new Date(Date.now() + 60_000).toUTCString() : header;
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        new Response("rate limited", {
          status: 429,
          headers: retryAfter ? { "retry-after": retryAfter } : {},
        }),
      );
      vi.stubGlobal("fetch", fetcher);
      const started = Date.now();
      const failure = await chat({ messages: [{ role: "user", content: "private prompt" }], log: () => {} }).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(GatewayUnavailableError);
      expect(failure).toMatchObject({ retryAfterMs: 60_000, responseStarted: false });
      expect(failedRequestCost(failure, 1)).toBe(0);
      expect(Date.now()).toBe(started);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("tries the fallback after a 429 and skips the unhealthy deployment on the next call", async () => {
    vi.useFakeTimers();
    const logs: GatewayLog[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response("provider-test-key private prompt: quota exhausted", {
          status: 429,
          headers: { "retry-after": "0.1" },
        }),
      )
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: (entry) => logs.push(entry) });
    await vi.advanceTimersByTimeAsync(100);
    await consume(await call);
    await consume(await forward(request));
    expect(modelSent(fetcher, 0)).toBe(primary);
    expect(modelSent(fetcher, 1)).toBe(pinned);
    expect(modelSent(fetcher, 2)).toBe(pinned);
    expect(logs).toEqual([
      {
        route: "fireworks",
        deployment: primary,
        status: 429,
        durationMs: 0,
        reason: "upstream_error",
        body: "[redacted] [redacted]: quota exhausted",
      },
    ]);
    expect(gatewayDeploymentHealth()[`${ROUTES.fireworks!.upstream}:${primary}`]?.unhealthyUntil).toBeGreaterThan(
      Date.now(),
    );
  });

  it("does not wait when retry-after would pass the first-byte deadline", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "1000");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "2" },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const started = Date.now();
    const failure = await forward({ ...request, log: () => {} }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ retryAfterMs: 2000 });
    expect(Date.now()).toBe(started);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("bounds stalled 429 diagnostics by the first-byte deadline", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
    const cancelled = vi.fn<() => void>();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(new ReadableStream({ cancel: cancelled }), {
        status: 429,
        headers: { "retry-after": "1" },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: () => {} }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await call).toBeInstanceOf(GatewayUnavailableError);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(cancelled).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the retry within the original first-byte deadline", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "1000");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0.1" } }))
      .mockImplementation(async () => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: () => {} }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    const failure = await call;
    expect(failure).toBeInstanceOf(GatewayUnavailableError);
    expect(failedRequestCost(failure, 1)).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses one shared retry budget for 429 and 5xx responses", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0.1" } }))
      .mockResolvedValueOnce(new Response("overloaded", { status: 503 }));
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: () => {} }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await call).toBeInstanceOf(GatewayUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("cancels a rate-limit wait immediately without another upstream call", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "10" },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, signal: controller.signal, log: () => {} }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await call).toMatchObject({ responseStarted: false });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts at the default 45 s before headers and retries only the pinned deployment", async () => {
    vi.useFakeTimers();
    const logs: GatewayLog[] = [];
    const progress: GatewayProgress[] = [];
    let firstSignal: AbortSignal | undefined;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async (_url, init) => {
        firstSignal = init?.signal as AbortSignal;
        return new Promise<Response>(() => {});
      })
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    let settled = false;
    const call = forward({
      ...request,
      log: (record) => logs.push(record),
      onProgress: (event) => {
        progress.push(event);
      },
    }).then((result) => {
      settled = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(44_999);
    expect(settled).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const result = await call;
    const usage = await consume(result);
    expect(firstSignal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(modelSent(fetcher, 0)).toBe(primary);
    expect(modelSent(fetcher, 1)).toBe(pinned);
    expect(usage).toMatchObject({ input: 100, output: 20, served: "DeepSeek V4.1 Flash", deployment: pinned });
    expect(usage.costUsd).toBeCloseTo(
      progress.find((event) => event.type === "started")!.boundUsd! + (100 * 0.3 + 20 * 1.2) / 1_000_000,
      12,
    );
    expect(logs).toEqual([
      { route: "fireworks", deployment: primary, status: null, durationMs: 45_000, reason: "first_byte", body: "" },
    ]);
    expect(progress.map((event) => event.type)).toEqual([
      "started",
      "retry",
      "fallback",
      "started",
      "response",
      "finished",
    ]);
    expect(progress[0]?.boundUsd).toBeGreaterThan(0);
    expect(progress[4]?.boundUsd).toBeCloseTo(result.boundUsd - progress[0]!.boundUsd!, 12);
    expect(progress.every((event) => event.startedAt === progress[0]?.startedAt)).toBe(true);
  });

  it("does not mistake fast headers for the first byte", async () => {
    vi.useFakeTimers();
    vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "30");
    const cancelled = vi.fn<() => void>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled })))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: () => {} });
    await vi.advanceTimersByTimeAsync(29);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    const result = await call;
    await consume(result);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(result.deployment).toBe(pinned);
  });

  it("logs a bounded, redacted error preview and retries upstream 5xx once before sending bytes", async () => {
    const logs: GatewayLog[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(`provider-test-key private prompt: deployment overloaded ${"x".repeat(500)}`, { status: 503 }),
      )
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const result = await forward({ ...request, log: (record) => logs.push(record) });
    await consume(result);
    expect(result.status).toBe(200);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ route: "fireworks", deployment: primary, status: 503, reason: "upstream_error" });
    expect(logs[0]?.body).toHaveLength(300);
    expect(logs[0]?.body).toContain("deployment overloaded");
    expect(JSON.stringify(logs)).not.toContain("provider-test-key");
    expect(JSON.stringify(logs)).not.toContain("private prompt");
    expect(modelSent(fetcher, 1)).toBe(pinned);
  });

  it.each([
    {
      name: "JSON-escaped quotes, newlines and Unicode",
      prompt: 'Private line "with quotes"\nSecond confidential line.',
      error: JSON.stringify({
        error: { message: 'Rejected: Private line "with quotes"\nSecond confidential line.' },
      }).replace("Private", "\\u0050rivate"),
      absent: ["Private line", "Second confidential", "with quotes"],
    },
    {
      name: "a truncated long prompt in a provider message",
      prompt: `Confidential project directions with private identifiers ${"and implementation details ".repeat(50)}`,
      error: JSON.stringify({
        error: {
          message: "Input excerpt: Confidential project directions with private identifiers and implementation det",
        },
      }),
      absent: ["Confidential project", "private identifiers", "implementation det"],
    },
    {
      name: "a middle fragment of a long prompt",
      prompt:
        "First private instruction. A second sentence contains internal customer information. Last private instruction.",
      error: "Invalid input excerpt: sentence contains internal customer information",
      absent: ["sentence contains", "internal customer"],
    },
    {
      name: "an incomplete JSON body echo",
      prompt: "A very long secret prompt that should never enter a provider log.",
      error: '{"error":"overloaded","input":{"messages":[{"content":"A very long secret',
      absent: ["A very long secret"],
    },
    {
      name: "unknown credentials inside echoed request headers",
      prompt: "Private request.",
      error: JSON.stringify({
        error: {
          message: "overloaded",
          request: {
            headers: { "x-api-key": "unknown-sensitive-key", authorization: "unrelated credential" },
            input: "unknown private request",
          },
        },
      }),
      absent: ["unknown-sensitive-key", "unrelated credential", "unknown private request"],
    },
    {
      name: "embedded JSON headers inside a diagnostic string",
      prompt: "Private request.",
      error: JSON.stringify({
        error: { message: 'Rejected headers: {"headers":{"odd-header":"unknown-sensitive-key"}}' },
      }),
      absent: ["unknown-sensitive-key"],
    },
  ])("redacts $name from provider diagnostics", async ({ prompt, error, absent }) => {
    const logs: GatewayLog[] = [];
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response(error, { status: 400 })));
    await expect(
      forward({
        ...request,
        body: { messages: [{ role: "user", content: prompt }] },
        log: (record) => logs.push(record),
      }),
    ).rejects.toMatchObject({ responseStarted: false });
    expect(logs).toHaveLength(1);
    for (const value of absent) expect(logs[0]?.body).not.toContain(value);
    expect(logs[0]?.body.length).toBeLessThanOrEqual(300);
    expect(logs[0]?.body).toContain("[redacted]");
  });

  it("retries known 5xx within one second even when the error body never starts", async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn<() => void>();
    const logs: GatewayLog[] = [];
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(new ReadableStream({ cancel: cancelled }), { status: 503 }))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const call = forward({ ...request, log: (record) => logs.push(record) });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await consume(await call);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(logs).toEqual([
      { route: "fireworks", deployment: primary, status: 503, durationMs: 1000, reason: "upstream_error", body: "" },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses a healthy fallback for new calls and probes the primary after its cool-down", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    await consume(await forward({ ...request, log: () => {} }));
    await consume(await forward(request));
    expect(modelSent(fetcher, 2)).toBe(pinned);
    expect(Object.values(gatewayDeploymentHealth()).find((entry) => entry.serverErrors === 1)).toMatchObject({
      firstByteMs: 0,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await consume(await forward(request));
    expect(modelSent(fetcher, 3)).toBe(primary);
    await consume(await forward(request));
    expect(modelSent(fetcher, 4)).toBe(primary);
  });

  it("allows only one recovery probe while the primary is awaiting its first byte", async () => {
    vi.useFakeTimers();
    let resolveProbe: (response: Response) => void = () => {};
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockResolvedValueOnce(answer())
      .mockImplementationOnce(
        async () =>
          new Promise<Response>((resolve) => {
            resolveProbe = resolve;
          }),
      )
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    await consume(await forward({ ...request, log: () => {} }));
    await vi.advanceTimersByTimeAsync(60_000);
    const probe = forward(request);
    await vi.advanceTimersByTimeAsync(0);
    await consume(await forward(request));
    expect(modelSent(fetcher, 2)).toBe(primary);
    expect(modelSent(fetcher, 3)).toBe(pinned);
    resolveProbe(answer());
    await consume(await probe);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for the cool-down while every eligible deployment has a recovery probe in flight", async () => {
    vi.useFakeTimers();
    let resolvePrimary: (response: Response) => void = () => {};
    let resolvePinned: (response: Response) => void = () => {};
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockImplementationOnce(
        async () =>
          new Promise<Response>((resolve) => {
            resolvePrimary = resolve;
          }),
      )
      .mockImplementationOnce(
        async () =>
          new Promise<Response>((resolve) => {
            resolvePinned = resolve;
          }),
      );
    vi.stubGlobal("fetch", fetcher);
    await expect(forward({ ...request, log: () => {} })).rejects.toBeInstanceOf(GatewayUnavailableError);
    await vi.advanceTimersByTimeAsync(60_000);
    const primaryProbe = forward(request);
    await vi.advanceTimersByTimeAsync(0);
    const pinnedProbe = forward(request);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(4);
    const progress: GatewayProgress[] = [];
    await expect(
      forward({
        ...request,
        onProgress: (event) => {
          progress.push(event);
        },
      }),
    ).rejects.toMatchObject({ retryAfterMs: 60_000 });
    expect(progress.at(-1)).toMatchObject({ type: "waiting", retryAfterMs: 60_000 });
    expect(fetcher).toHaveBeenCalledTimes(4);
    resolvePrimary(answer());
    resolvePinned(answer());
    await Promise.all([primaryProbe.then(consume), pinnedProbe.then(consume)]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("marks a failed probe unhealthy while its error body is still arriving", async () => {
    vi.useFakeTimers();
    const cancelled = vi.fn<() => void>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockResolvedValueOnce(answer())
      .mockImplementationOnce(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("overloaded"));
              },
              cancel: cancelled,
            }),
            { status: 503 },
          ),
      )
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    await consume(await forward({ ...request, log: () => {} }));
    await vi.advanceTimersByTimeAsync(60_000);
    const probe = forward({ ...request, log: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    await consume(await forward(request));
    expect(modelSent(fetcher, 2)).toBe(primary);
    expect(modelSent(fetcher, 3)).toBe(pinned);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    await consume(await probe);
    expect(cancelled).toHaveBeenCalledOnce();
    expect(modelSent(fetcher, 4)).toBe(pinned);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("remembers unusually slow first bytes even when the request succeeds", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40_000));
        return answer();
      })
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    const call = forward(request);
    await vi.advanceTimersByTimeAsync(40_000);
    await consume(await call);
    await consume(await forward(request));
    expect(modelSent(fetcher, 1)).toBe(pinned);
    expect(Object.values(gatewayDeploymentHealth()).find((entry) => entry.firstByteMs === 40_000)).toBeDefined();
  });

  it("waits without billing or contacting another model when every deployment is unhealthy", async () => {
    const progress: GatewayProgress[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response("unavailable", { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    const failure = await forward({
      ...request,
      log: () => {},
      onProgress: (event) => {
        progress.push(event);
      },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayUnavailableError);
    expect(failedRequestCost(failure, 1)).toBe(0);
    expect((failure as GatewayUnavailableError).retryAfterMs).toBeGreaterThan(0);
    expect(progress.at(-1)?.type).toBe("waiting");
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(forward(request)).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("uses and prices an explicitly allowed backup only after same-model deployments are unhealthy", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 500 }))
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    await expect(forward({ ...request, log: () => {} })).rejects.toBeInstanceOf(GatewayUnavailableError);
    await expect(forward(request)).rejects.toBeInstanceOf(GatewayUnavailableError);
    const progress: GatewayProgress[] = [];
    const backup = await forward({
      ...request,
      backupModel: "GLM-5.3 Flash",
      onProgress: (event) => {
        progress.push(event);
      },
    });
    const usage = await consume(backup);
    expect(modelSent(fetcher, 2)).toBe("accounts/fireworks/models/glm-5p3-flash");
    expect(usage).toMatchObject({ served: "GLM-5.3 Flash", deployment: "accounts/fireworks/models/glm-5p3-flash" });
    expect(usage.costUsd).toBeCloseTo((100 * 0.15 + 20 * 0.5) / 1_000_000);
    expect(progress[0]).toMatchObject({ type: "fallback", reason: "backup", model: "GLM-5.3 Flash" });
    await expect(forward({ ...request, backupModel: "an unserved model" })).rejects.toThrow(
      "backup model is unavailable",
    );
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("pins FIREWORKS_MODEL through its one retry and never selects an alternate deployment", async () => {
    vi.stubEnv("FIREWORKS_MODEL", "accounts/fireworks/models/custom-pinned");
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response("unavailable", { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(forward({ ...request, log: () => {} })).rejects.toBeInstanceOf(GatewayUnavailableError);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(modelSent(fetcher, 0)).toBe("accounts/fireworks/models/custom-pinned");
    expect(modelSent(fetcher, 1)).toBe("accounts/fireworks/models/custom-pinned");
  });

  it("caps the entire stream at five minutes and never retries a partially delivered answer", async () => {
    vi.useFakeTimers();
    const logs: GatewayLog[] = [];
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = await forward({ ...request, log: (record) => logs.push(record) });
    const client = new Response(result.body).text().catch((error: unknown) => error);
    const usage = result.usage.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(logs).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await expect(client).resolves.toMatchObject({ message: expect.stringContaining("duration limit") });
    await expect(usage).resolves.toMatchObject({ message: expect.stringContaining("duration limit") });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(logs).toEqual([
      { route: "fireworks", deployment: primary, status: 200, durationMs: 300_000, reason: "total_duration", body: "" },
    ]);
  });

  it("does not retry owner cancellation and clears the progress state", async () => {
    const controller = new AbortController();
    const progress: GatewayProgress[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Promise<Response>(() => {}));
    vi.stubGlobal("fetch", fetcher);
    const call = forward({
      ...request,
      signal: controller.signal,
      onProgress: (event) => {
        progress.push(event);
      },
    });
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    controller.abort();
    await expect(call).rejects.toMatchObject({ responseStarted: false });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(progress.at(-1)?.type).toBe("finished");
  });

  it("never dispatches when the initial call state cannot be saved", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    await expect(
      forward({
        ...request,
        onProgress: () => {
          throw new Error("database unavailable");
        },
      }),
    ).rejects.toMatchObject({ responseStarted: false });
    expect(fetcher).not.toHaveBeenCalled();
    await consume(await forward(request));
    expect(modelSent(fetcher, 0)).toBe(primary);
  });

  it("never replays an accepted response when persisting its progress fails", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => answer());
    vi.stubGlobal("fetch", fetcher);
    const failure = await forward({
      ...request,
      onProgress: (event) => {
        if (event.type === "response") throw new Error("database unavailable");
      },
    }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ responseStarted: true });
    expect(failedRequestCost(failure, 1)).toBeGreaterThan(0);
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("uses the same deployment routing and usage attribution for non-streaming chat", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("overloaded", { status: 500 }))
      .mockResolvedValueOnce(answer());
    vi.stubGlobal("fetch", fetcher);
    const result = await chat({ messages: [{ role: "user", content: "private prompt" }], log: () => {} });
    expect(result).toMatchObject({
      served: "DeepSeek V4.1 Flash",
      deployment: pinned,
      usage: { prompt: 100, completion: 20 },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
