import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestUpstream } from "./request.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("upstream request cleanup", () => {
  it("clears both deadlines and the owner cancellation listener after completion", async () => {
    const owner = new AbortController();
    const removed = vi.spyOn(owner.signal, "removeEventListener");
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(new Response("done")));
    const result = await requestUpstream(
      "https://provider.test/model",
      { signal: owner.signal },
      { firstByteTimeoutMs: 45_000, totalTimeoutMs: 300_000 },
    );
    expect(await result.response.text()).toBe("done");
    expect(vi.getTimerCount()).toBe(0);
    expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("cancels a stalled body and cleans up when the total deadline expires", async () => {
    const owner = new AbortController();
    const removed = vi.spyOn(owner.signal, "removeEventListener");
    const cancelled = vi.fn<() => void>();
    let upstreamSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
        upstreamSignal = options?.signal as AbortSignal;
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"));
            },
            cancel: cancelled,
          }),
        );
      }),
    );
    const result = await requestUpstream(
      "https://provider.test/model",
      { signal: owner.signal },
      { firstByteTimeoutMs: 45_000, totalTimeoutMs: 300_000 },
    );
    const body = result.response.text().catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(300_000);
    await expect(body).resolves.toMatchObject({ kind: "total_duration", responseStarted: true });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(upstreamSignal?.aborted).toBe(true);
    expect(removed).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still aborts and cleans up when timeout logging throws", async () => {
    let upstreamSignal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockImplementation(async (_url, options) => {
        upstreamSignal = options?.signal as AbortSignal;
        return new Promise<Response>(() => {});
      }),
    );
    const failure = requestUpstream(
      "https://provider.test/model",
      {},
      {
        firstByteTimeoutMs: 45_000,
        totalTimeoutMs: 300_000,
        onTimeout: () => {
          throw new Error("logger unavailable");
        },
      },
    ).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(failure).resolves.toMatchObject({ kind: "first_byte", responseStarted: false });
    expect(upstreamSignal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("consumes an immediately rejected fetch when the owner already cancelled", async () => {
    const owner = new AbortController();
    owner.abort();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("already aborted")));
    await expect(
      requestUpstream(
        "https://provider.test/model",
        { signal: owner.signal },
        { firstByteTimeoutMs: 45_000, totalTimeoutMs: 300_000 },
      ),
    ).rejects.toMatchObject({ responseStarted: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
