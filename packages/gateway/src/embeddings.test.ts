import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { embed, EMBEDDING_DIMENSIONS } from "./embeddings.ts";
import { GatewayBudgetError, ROUTES, type MeteredUsage } from "./proxy.ts";
import { GatewayRequestError } from "./request.ts";
import { resetGatewayHealth } from "./resilience.ts";
import type { SpendScope } from "./tanstack.ts";

const zero: MeteredUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
const scope = (maxCostUsd = 0.02) => ({
  label: "desk:embeddings:test",
  reserve: vi.fn<SpendScope["reserve"]>().mockResolvedValue({ ok: true, maxCostUsd }),
  record: vi.fn<SpendScope["record"]>(),
});
const vector = (value: number) => Array<number>(EMBEDDING_DIMENSIONS).fill(value);
const inputBound = (texts: string[]) =>
  (texts.reduce((total, text) => total + Buffer.byteLength(`clustering: ${text}`, "utf8") + 2, 0) *
    ROUTES.fireworks_embedding!.price.input) /
  1_000_000;

beforeEach(() => {
  resetGatewayHealth();
  vi.stubEnv("MODEL_MODE", "live");
  vi.stubEnv("FIREWORKS_API_KEY", "test-key");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Desk embeddings", () => {
  it.each([false, true])(
    "charges accepted embedding body timeouts including prior liability, retry=%s",
    async (retry) => {
      vi.useFakeTimers();
      vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
      vi.stubEnv("GATEWAY_TOTAL_TIMEOUT_MS", "200");
      const fetcher = vi.fn<typeof fetch>();
      if (retry) fetcher.mockImplementationOnce(async () => new Promise<Response>(() => {}));
      fetcher.mockImplementation(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode('{"data":['));
              },
            }),
          ),
      );
      vi.stubGlobal("fetch", fetcher);
      const spend = scope();
      const call = embed(["A finding"], spend).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(200);
      expect(await call).toBeInstanceOf(GatewayRequestError);
      expect(fetcher).toHaveBeenCalledTimes(retry ? 2 : 1);
      expect(spend.record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ costUsd: inputBound(["A finding"]) * (retry ? 2 : 1) }),
      );
    },
  );

  it.each(["malformed retry", "second timeout"])(
    "retains both uncapped embedding attempt bounds after %s",
    async (mode) => {
      vi.useFakeTimers();
      vi.stubEnv("GATEWAY_FIRST_BYTE_TIMEOUT_MS", "100");
      const fetcher = vi.fn<typeof fetch>().mockImplementationOnce(async () => new Promise<Response>(() => {}));
      if (mode === "malformed retry") fetcher.mockResolvedValueOnce(new Response("invalid JSON"));
      else fetcher.mockImplementation(async () => new Promise<Response>(() => {}));
      vi.stubGlobal("fetch", fetcher);
      const spend = scope();
      spend.reserve.mockResolvedValue({ ok: true });
      const call = embed(["A finding"], spend).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(200);
      await call;
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(spend.record).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ costUsd: inputBound(["A finding"]) * 2 }),
      );
      vi.useRealTimers();
    },
  );

  it("sends a batched Fireworks request and meters input usage once before returning", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        data: [
          { index: 1, embedding: vector(2) },
          { index: 0, embedding: vector(1) },
        ],
        usage: { prompt_tokens: 10, total_tokens: 10 },
      }),
    );
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    let recorded = false;
    spend.record.mockImplementation(async () => {
      recorded = true;
    });

    expect(await embed(["Mobile menu blocks checkout", "Missing form label"], spend)).toEqual([vector(1), vector(2)]);
    expect(recorded).toBe(true);
    expect(spend.reserve).toHaveBeenCalledOnce();
    expect(spend.record).toHaveBeenCalledExactlyOnceWith({
      ...zero,
      input: 10,
      costUsd: (10 * 0.008) / 1_000_000,
      served: "Nomic Embed Text v1.5",
      deployment: "nomic-ai/nomic-embed-text-v1.5",
    });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      "https://api.fireworks.ai/inference/v1/embeddings",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          input: ["clustering: Mobile menu blocks checkout", "clustering: Missing form label"],
          model: "nomic-ai/nomic-embed-text-v1.5",
          dimensions: 768,
          encoding_format: "float",
        }),
      }),
    );
  });

  it("does not call the provider when reservation is refused", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    spend.reserve.mockResolvedValue({ ok: false, status: 402, message: "Run limit reached." });
    await expect(embed(["A finding"], spend)).rejects.toThrow("Run limit reached.");
    expect(fetcher).not.toHaveBeenCalled();
    expect(spend.record).not.toHaveBeenCalled();
  });

  it("releases the reservation when the input does not fit its remaining budget", async () => {
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const spend = scope(inputBound(["A finding"]) / 2);
    await expect(embed(["A finding"], spend)).rejects.toBeInstanceOf(GatewayBudgetError);
    expect(fetcher).not.toHaveBeenCalled();
    expect(spend.record).toHaveBeenCalledExactlyOnceWith(zero);
  });

  it("retries connection failures and releases the reservation without charging", async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    await expect(embed(["A finding"], spend, { log: () => {} })).rejects.toMatchObject({ responseStarted: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(spend.reserve).toHaveBeenCalledOnce();
    expect(spend.record).toHaveBeenCalledExactlyOnceWith(zero);
  });

  it("does not charge an unsuccessful HTTP response", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: "Invalid input" }, { status: 400 }));
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    await expect(embed(["A finding"], spend, { log: () => {} })).rejects.toMatchObject({ responseStarted: false });
    expect(spend.record).toHaveBeenCalledExactlyOnceWith(zero);
  });

  it("retains the bound for a successful response with no body bytes", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("")));
    const spend = scope();
    await expect(embed(["A finding"], spend)).rejects.toMatchObject({ responseStarted: true });
    expect(spend.record).toHaveBeenCalledExactlyOnceWith({ ...zero, costUsd: inputBound(["A finding"]) });
  });

  it("charges a truncated response at its input bound without retrying", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"data":['));
          },
          pull(controller) {
            controller.error(new Error("connection reset"));
          },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    await expect(embed(["A finding"], spend)).rejects.toMatchObject({ responseStarted: true });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(spend.record).toHaveBeenCalledExactlyOnceWith({ ...zero, costUsd: inputBound(["A finding"]) });
  });

  it.each([
    { rows: [{ index: 0, embedding: vector(1).slice(1) }] },
    { rows: [{ index: 1, embedding: vector(1) }] },
    { rows: [{ index: 0, embedding: vector(0) }] },
    { rows: [] },
  ])("charges measured usage when vectors are malformed", async ({ rows }) => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          data: rows,
          usage: { prompt_tokens: 4 },
        }),
      ),
    );
    const spend = scope();
    await expect(embed(["A finding"], spend)).rejects.toBeInstanceOf(GatewayRequestError);
    expect(spend.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        input: 4,
        costUsd: (4 * 0.008) / 1_000_000,
      }),
    );
  });

  it("reserves the conservative input cost if a successful response omits usage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          data: [{ index: 0, embedding: vector(1) }],
        }),
      ),
    );
    const spend = scope();
    await embed(["A finding"], spend);
    expect(spend.record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ costUsd: inputBound(["A finding"]) }),
    );
  });

  it("returns deterministic hash-based unit vectors in mock mode", async () => {
    vi.stubEnv("MODEL_MODE", "mock");
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const spend = scope();
    const vectors = await embed(["A finding", "Another finding", "A finding"], spend);
    expect(vectors).toEqual(await embed(["A finding", "Another finding", "A finding"], spend));
    expect(vectors[0]).toEqual(vectors[2]);
    expect(vectors[0]).not.toEqual(vectors[1]);
    for (const embedding of vectors) {
      expect(embedding).toHaveLength(768);
      expect(Math.hypot(...embedding)).toBeCloseTo(1, 12);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(spend.reserve).not.toHaveBeenCalled();
    expect(spend.record).not.toHaveBeenCalled();
  });

  it("requires a model key in live mode instead of returning mock vectors", async () => {
    vi.stubEnv("FIREWORKS_API_KEY", "");
    await expect(embed(["A finding"], scope())).rejects.toThrow("Fireworks key");
  });

  it("does no work for an empty batch", async () => {
    const spend = scope();
    expect(await embed([], spend)).toEqual([]);
    expect(spend.reserve).not.toHaveBeenCalled();
    expect(spend.record).not.toHaveBeenCalled();
  });
});
