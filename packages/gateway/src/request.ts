export class GatewayRequestError extends Error {
  readonly responseStarted: boolean;
  /* The most this one request could have cost: its input plus its capped output. */
  readonly boundUsd: number | undefined;
  readonly priorCostUsd: number;

  constructor(message: string, responseStarted: boolean, cause?: unknown, boundUsd?: number, priorCostUsd = 0) {
    super(message, { cause });
    this.name = "GatewayRequestError";
    this.responseStarted = responseStarted;
    this.boundUsd = boundUsd;
    this.priorCostUsd = priorCostUsd;
  }
}

export class GatewayTimeoutError extends GatewayRequestError {
  readonly kind: "first_byte" | "total_duration";
  readonly status: number | null;

  constructor(kind: "first_byte" | "total_duration", responseStarted: boolean, status: number | null) {
    super(
      kind === "first_byte"
        ? "The model did not start responding in time."
        : "The model call exceeded its duration limit.",
      responseStarted,
    );
    this.name = "GatewayTimeoutError";
    this.kind = kind;
    this.status = status;
  }
}

/* A dispatched non-streaming timeout may have completed at the provider. Charge its
   request bound and still permit one retry within the remaining reservation. Explicit
   pre-response rejections are free; interrupted successful responses retain their bound. */
export const failedRequestCost = (error: unknown, reservation: number) =>
  error instanceof GatewayRequestError
    ? Math.max(0, Math.min(error.responseStarted ? (error.boundUsd ?? 0) : error.priorCostUsd, reservation))
    : 0;

export function positiveMilliseconds(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/* Wait for actual response bytes, not just headers. The total deadline continues while
   the caller consumes the body, including when an upstream ignores cancellation. */
export async function requestUpstream(
  url: string,
  options: RequestInit,
  limits: {
    firstByteTimeoutMs: number;
    totalTimeoutMs: number;
    onTimeout?: (error: GatewayTimeoutError) => void;
  },
): Promise<{ response: Response; firstByteMs: number }> {
  const startedAt = Date.now();
  const controller = new AbortController();
  let response: Response | undefined;
  let responseStarted = false;
  let firstTimer: ReturnType<typeof setTimeout> | undefined;
  let totalTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    clearTimeout(firstTimer);
    clearTimeout(totalTimer);
    options.signal?.removeEventListener("abort", cancel);
  };
  const cancel = () => controller.abort(options.signal?.reason);
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener("abort", cancel, { once: true });
  const timeout = (kind: GatewayTimeoutError["kind"]) => {
    const error = new GatewayTimeoutError(kind, responseStarted, response?.status ?? null);
    try {
      limits.onTimeout?.(error);
    } catch {
      /* Logging must not prevent cancelling an upstream request. */
    }
    controller.abort(error);
  };
  firstTimer = setTimeout(() => timeout("first_byte"), limits.firstByteTimeoutMs);
  totalTimer = setTimeout(() => timeout("total_duration"), limits.totalTimeoutMs);
  firstTimer.unref();
  totalTimer.unref();
  const withAbort = <T>(work: Promise<T>): Promise<T> => {
    if (controller.signal.aborted) {
      void work.catch(() => {});
      return Promise.reject(controller.signal.reason);
    }
    return new Promise<T>((resolve, reject) => {
      const aborted = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", aborted, { once: true });
      work.then(resolve, reject).finally(() => controller.signal.removeEventListener("abort", aborted));
    });
  };
  try {
    response = await withAbort(fetch(url, { ...options, signal: controller.signal }));
    if (!response.body) {
      cleanup();
      return { response, firstByteMs: Date.now() - startedAt };
    }
    const reader = response.body.getReader();
    let first: Awaited<ReturnType<typeof reader.read>> = { done: false, value: new Uint8Array() };
    try {
      if (response.ok) {
        do {
          first = await withAbort(reader.read());
        } while (!first.done && first.value.byteLength === 0);
      }
    } catch (error) {
      void reader.cancel(error).catch(() => {});
      throw error;
    }
    clearTimeout(firstTimer);
    const firstByteMs = Date.now() - startedAt;
    responseStarted = response.ok && !first.done && first.value.byteLength > 0;
    if (first.done) cleanup();
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        if (first.done) stream.close();
        else if (first.value.byteLength) stream.enqueue(first.value);
      },
      async pull(stream) {
        try {
          const next = await withAbort(reader.read());
          if (!next.done) {
            stream.enqueue(next.value);
            return;
          }
          cleanup();
          stream.close();
        } catch (error) {
          cleanup();
          void reader.cancel(error).catch(() => {});
          stream.error(error);
        }
      },
      cancel(reason) {
        cleanup();
        controller.abort(reason);
        return reader.cancel(reason);
      },
    });
    return {
      response: new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      firstByteMs,
    };
  } catch (error) {
    cleanup();
    if (error instanceof GatewayRequestError) throw error;
    throw new GatewayRequestError(
      options.signal?.aborted ? "The model call was cancelled." : "The model connection failed.",
      responseStarted,
      error,
    );
  }
}
