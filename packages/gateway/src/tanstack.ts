import { createModel } from "@tanstack/ai";
import { fakeText, type FakeResponseStep } from "@tanstack/ai/testing";
import { openaiCompatible } from "@tanstack/ai-openai/compatible";
import { forward, GatewayBudgetError, type MeteredUsage } from "./proxy.ts";
import { failedRequestCost } from "./request.ts";
import type { ResilienceOptions } from "./resilience.ts";
import { gatewayKey, scopedGatewayCredential, missingGatewayKey, type GatewayCredential } from "./credentials.ts";
import { GatewayRequestError } from "./request.ts";
import { internalTarget, passThroughHeaders } from "./internal.ts";

export interface SpendScope {
  reserve(): Promise<{ ok: true; maxCostUsd?: number } | { ok: false; status: number; message: string }>;
  record(usage: MeteredUsage): void | Promise<void>;
  label: string;
}

export interface VelticTextOptions extends ResilienceOptions {
  /* The resolved provider key for this call. */
  credential?: GatewayCredential;
  /* A Fireworks key, as before provider choice existed. */
  apiKey?: string;
  responses?: FakeResponseStep[];
  tokensPerSecond?: number;
}

const model = createModel("accounts/fireworks/models/deepseek-v4p1-flash", {
  input: ["text", "image"],
  features: ["reasoning", "structured_outputs"],
});
const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };

function gatewayFetch(scope: SpendScope, options: ResilienceOptions & { credential?: GatewayCredential }): typeof fetch {
  const { credential, ...resilience } = options;
  return async (input, init) => {
    const request = new Request(input, init);
    const body = (await request.json()) as Record<string, unknown>;
    if (body.stream && body.stream_options === undefined) body.stream_options = { include_usage: true };
    const allowed = await scope.reserve();
    if (!allowed.ok)
      return Response.json(
        { error: { type: "permission_error", message: allowed.message } },
        { status: allowed.status },
      );

    const controller = new AbortController();
    const abort = () => controller.abort(request.signal.reason);
    if (request.signal.aborted) abort();
    else request.signal.addEventListener("abort", abort, { once: true });
    const cleanup = () => request.signal.removeEventListener("abort", abort);
    const target = internalTarget(credential, body);
    let upstream;
    try {
      upstream = await forward({
        route: target.provider,
        path: target.path,
        body: target.body,
        headers:
          target.provider === "fireworks" ? Object.fromEntries(request.headers) : passThroughHeaders(target.provider),
        signal: controller.signal,
        maxCostUsd: allowed.maxCostUsd,
        ...resilience,
        ...(target.provider === "fireworks" ? {} : { selectedRoute: target.route }),
        ...(credential ? { apiKey: credential.key } : {}),
      });
    } catch (error) {
      cleanup();
      await scope.record({ ...zero, costUsd: failedRequestCost(error, allowed.maxCostUsd ?? Infinity) });
      // A thrown fetch reads as "Connection error." to the client; a refusal is a 402.
      if (error instanceof GatewayBudgetError)
        return Response.json({ error: { type: "permission_error", message: error.message } }, { status: 402 });
      throw error;
    }

    const worstCase: MeteredUsage = {
      ...zero,
      costUsd: Math.max(0, Math.min(upstream.boundUsd, allowed.maxCostUsd ?? upstream.boundUsd)),
      served: upstream.served,
      deployment: upstream.deployment,
    };
    const recorded = upstream.usage
      .then(
        (usage) =>
          scope.record(
            body.stream && usage.input + usage.output + usage.cacheRead + usage.cacheWrite === 0 ? worstCase : usage,
          ),
        () => scope.record(worstCase),
      )
      .finally(cleanup);
    // Observe failures immediately even when the caller stops consuming the response.
    void recorded.catch((error: unknown) =>
      console.error("[gateway] Could not record model spend", { label: scope.label, error }),
    );
    if (!upstream.body) {
      await recorded;
      return new Response(null, { status: upstream.status, headers: upstream.headers });
    }

    const translated =
      target.translate && upstream.status < 400
        ? upstream.body.pipeThrough(target.translate(Boolean(body.stream)))
        : upstream.body;
    const reader = translated.getReader();
    const stream = new ReadableStream<Uint8Array>({
      async pull(out) {
        try {
          const next = await reader.read();
          if (!next.done) {
            out.enqueue(next.value);
            return;
          }
          // A completed model call is visible only after its spend has been persisted.
          await recorded;
          out.close();
        } catch (error) {
          await recorded.catch(() => {});
          out.error(error);
        }
      },
      async cancel(reason) {
        controller.abort(reason);
        await Promise.allSettled([reader.cancel(reason), recorded]);
      },
    });
    return new Response(stream, { status: upstream.status, headers: upstream.headers });
  };
}

export function velticText(scope: SpendScope, options: VelticTextOptions = {}) {
  if (process.env.MODEL_MODE !== "live") {
    const adapter = fakeText({ model: model.name, input: ["text", "image"], tokensPerSecond: options.tokensPerSecond });
    adapter.setResponses(options.responses ?? []);
    return adapter;
  }
  const credential =
    options.credential ??
    (options.apiKey ? { provider: "fireworks" as const, key: options.apiKey } : scopedGatewayCredential());
  if (!(credential ?? gatewayKey())) throw new GatewayRequestError(missingGatewayKey, false);
  const {
    responses: _responses,
    tokensPerSecond: _tokensPerSecond,
    apiKey: _apiKey,
    credential: _credential,
    ...resilience
  } = options;
  const provider = openaiCompatible({
    name: "veltic",
    baseURL: "https://gateway.veltic.invalid/v1",
    apiKey: "veltic-in-process",
    maxRetries: 0,
    models: [model],
    fetch: gatewayFetch(scope, { ...resilience, ...(credential ? { credential } : {}) }),
  });
  return provider(model.name);
}
