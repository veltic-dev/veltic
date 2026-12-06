import { FIREWORKS_BACKUP_MODELS } from "@veltic/shared";
import type { Route } from "./proxy.ts";
import { GatewayRequestError, GatewayTimeoutError, positiveMilliseconds, requestUpstream } from "./request.ts";

export interface GatewayProgress {
  type: "started" | "response" | "retry" | "fallback" | "waiting" | "finished";
  model: string;
  deployment: string;
  startedAt: number;
  attempt: 0 | 1;
  reason?: "deployment" | "backup";
  retryAfterMs?: number;
  boundUsd?: number;
}
export interface GatewayLog {
  route: string;
  deployment: string;
  status: number | null;
  durationMs: number;
  reason: "upstream_error" | "first_byte" | "total_duration" | "connection_error" | "output_validation";
  body: string;
  schemaName?: string;
  issues?: { path: PropertyKey[]; code: string }[];
  rawTextLength?: number;
}
export interface ResilienceOptions {
  backupModel?: string | null;
  onProgress?: (event: GatewayProgress) => void | Promise<void>;
  log?: (record: GatewayLog) => void;
}

export function providerErrorMessage(provider: string, status: number) {
  const name = (
    { anthropic: "Anthropic", openai: "OpenAI", google: "Google", openrouter: "OpenRouter" } as Record<string, string>
  )[provider];
  if (!name) return `The model is unavailable right now (HTTP ${status}).`;
  if (status === 401) return `${name} rejected this API key. Check the key in Personal → API keys.`;
  if (status === 403) return `${name} did not allow this request. Check the key's model permissions.`;
  if (status === 402) return `${name} has no credit available for this key. Add credit with the provider.`;
  if (status === 404) return `${name} could not find this model or the key cannot use it.`;
  if (status === 429)
    return `${name}'s rate or quota limit was reached. Try again later or check your provider account.`;
  if (status === 400 || status === 422)
    return `${name} could not accept this model request. Check the selected model and its settings.`;
  return `${name} is unavailable right now (HTTP ${status}). Try again later.`;
}
interface Health {
  timeouts: number;
  serverErrors: number;
  firstByteMs: number | null;
  unhealthyUntil: number;
  probe: boolean;
}
const health = new Map<string, Health>();
export const gatewayDeploymentHealth = () => Object.fromEntries([...health].map(([key, value]) => [key, { ...value }]));
export const resetGatewayHealth = () => health.clear();
const keyOf = (route: Route, deployment: string) =>
  `${route.upstream}:${deployment}${route.healthScope ? `:${route.healthScope}` : ""}`;
const healthOf = (route: Route, deployment: string) => {
  const key = keyOf(route, deployment);
  const found = health.get(key);
  if (found) return found;
  const fresh: Health = { timeouts: 0, serverErrors: 0, firstByteMs: null, unhealthyUntil: 0, probe: false };
  health.set(key, fresh);
  return fresh;
};
const coolDown = () => positiveMilliseconds(process.env.GATEWAY_DEPLOYMENT_COOLDOWN_MS, 60_000);
const deploymentsOf = (routeName: string, route: Route) =>
  routeName === "fireworks" && route.catalogModel === "DeepSeek V4.1 Flash" && process.env.FIREWORKS_MODEL
    ? [process.env.FIREWORKS_MODEL]
    : route.deployments?.length
      ? route.deployments
      : [route.model];

export class GatewayUnavailableError extends GatewayRequestError {
  readonly retryAfterMs: number;

  constructor(
    retryAfterMs: number,
    message = "The model provider is degraded. Waiting for a healthy deployment.",
    chargedUsd = 0,
  ) {
    super(message, false, undefined, chargedUsd, chargedUsd);
    this.name = "GatewayUnavailableError";
    this.retryAfterMs = retryAfterMs;
  }
}

const sensitiveField =
  /^(?:request|request_?body|body|inputs?|messages|prompt|system|content|text|arguments|headers?|authorization|proxy[_-]?authorization|(?:x[_-]?)?api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secrets?|credentials?|cookies?|set[_-]?cookie)$/i;

function withoutSensitiveTail(text: string) {
  const fields = /("(?:\\.|[^"\\])*"|(?:^|[{,\n])\s*[\w-]+)\s*:/g;
  for (const match of text.matchAll(fields)) {
    let name = match[1]!.replace(/^[{,\s]+/, "");
    if (name.startsWith('"')) {
      try {
        name = JSON.parse(name) as string;
      } catch {
        continue;
      }
    }
    if (sensitiveField.test(name)) return `${text.slice(0, match.index)}${name}: [redacted]`;
  }
  return text;
}

/* Provider diagnostics sometimes contain all or part of the original payload. Remove
   request fields before formatting and match partial echoes before taking the preview. */
function safeBody(text: string, request: Record<string, unknown>, key: string) {
  const sensitive = new Set<string>([key]);
  const collect = (value: unknown, privateValue = false) => {
    if (typeof value === "string") {
      if (privateValue && value) sensitive.add(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry) => collect(entry, privateValue));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [name, entry] of Object.entries(value)) {
      if (["role", "type", "name", "model"].includes(name)) continue;
      collect(entry, privateValue || sensitiveField.test(name) || name === "description");
    }
  };
  collect(request);
  const sources = [...sensitive].filter(Boolean).flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]);
  const redact = (value: string) => {
    let scrubbed = withoutSensitiveTail(value);
    for (const source of sources) scrubbed = scrubbed.replaceAll(source, "[redacted]");
    for (let offset = 0; offset <= scrubbed.length - 8; offset++) {
      const seed = scrubbed.slice(offset, offset + 8);
      if (!sources.some((source) => source.includes(seed))) continue;
      let low = 8;
      let high = scrubbed.length - offset;
      while (low < high) {
        const length = Math.ceil((low + high) / 2);
        if (sources.some((source) => source.includes(scrubbed.slice(offset, offset + length)))) low = length;
        else high = length - 1;
      }
      scrubbed = `${scrubbed.slice(0, offset)}[redacted]${scrubbed.slice(offset + low)}`;
      offset += "[redacted]".length - 1;
    }
    return scrubbed
      .replace(/Bearer\s+[^\s"',}]+|\b(?:sk|fw)[_-][\w-]{8,}/gi, "[redacted]")
      .replace(/\b((?:api[_-]?key|authorization|token|secret)\s*[=:]\s*)[^\s,;}]+/gi, "$1[redacted]");
  };
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return redact(value);
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, sensitiveField.test(name) ? "[redacted]" : clean(entry)]),
    );
  };
  try {
    return JSON.stringify(clean(JSON.parse(text))).slice(0, 300);
  } catch {
    /* An error may end midway through echoed JSON. Discard a sensitive field's entire
       tail rather than trying to retain an incomplete value or nested headers. */
    return redact(text).slice(0, 300);
  }
}

async function errorPreview(response: Response, timeoutMs = 1000) {
  if (!response.body) return "";
  if (timeoutMs <= 0) {
    void response.body.cancel().catch(() => {});
    return "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref();
  });
  try {
    while (text.length < 1024) {
      const next = await Promise.race([reader.read(), deadline]);
      if (!next || next.done) break;
      text += decoder.decode(next.value.subarray(0, 4096), { stream: true });
      text = text.slice(0, 4096);
    }
  } catch {
    /* A partial provider error still explains more than its HTTP status alone. */
  } finally {
    clearTimeout(timer!);
    void reader.cancel().catch(() => {});
  }
  return text;
}

function retryAfterMilliseconds(value: string | null) {
  if (!value?.trim()) return undefined;
  const trimmed = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1000;
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }
  const date = Date.parse(trimmed);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function waitForRetry(milliseconds: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      cleanup();
      reject(new GatewayRequestError("The model call was cancelled.", false, signal?.reason));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    timer.unref();
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
  });
}

export async function resilientRequest(
  input: ResilienceOptions & {
    routeName: string;
    route: Route;
    path: string;
    body: Record<string, unknown>;
    headers: Record<string, string>;
    signal?: AbortSignal;
    maxCostUsd?: number;
    prepare: (
      route: Route,
      remainingCostUsd?: number,
    ) => { body: Record<string, unknown>; boundUsd: number; path?: string };
  },
) {
  const startedAt = Date.now();
  const totalMs = positiveMilliseconds(process.env.GATEWAY_TOTAL_TIMEOUT_MS, 300_000);
  const firstByteMs = positiveMilliseconds(process.env.GATEWAY_FIRST_BYTE_TIMEOUT_MS, 45_000);
  const deployments = deploymentsOf(input.routeName, input.route);
  const primary = deployments[0]!;
  const attempted = new Set<string>();
  let chargedUsd = 0;
  let lastError: GatewayRequestError | undefined;
  let lastSelection = primary;
  let rateLimitDeadline: number | undefined;
  const backup =
    input.routeName === "fireworks" && input.backupModel
      ? FIREWORKS_BACKUP_MODELS.find((model) => model.id === input.backupModel)
      : undefined;
  if (input.backupModel && !backup)
    throw new GatewayRequestError("This backup model is unavailable on the gateway.", false);
  const candidates = [
    ...deployments.map((deployment) => ({ route: input.route, deployment })),
    ...(backup
      ? [
          {
            deployment: backup.deployment,
            route: {
              ...input.route,
              model: backup.deployment,
              catalogModel: backup.id,
              price: {
                input: backup.price[0],
                output: backup.price[1],
                cacheRead: backup.price[0],
                cacheWrite: backup.price[0],
              },
            },
          },
        ]
      : []),
  ];
  const emit = async (event: Omit<GatewayProgress, "startedAt">) => input.onProgress?.({ ...event, startedAt });
  const unavailable = async (attempt: 0 | 1, providerRetryAfterMs?: number) => {
    const retryAfterMs =
      providerRetryAfterMs ??
      Math.max(
        1,
        Math.min(
          ...candidates.map(({ route, deployment }) => {
            const state = healthOf(route, deployment);
            return state.probe ? coolDown() : Math.max(1, state.unhealthyUntil - Date.now());
          }),
        ),
      );
    await emit({ type: "waiting", model: input.route.catalogModel, deployment: lastSelection, attempt, retryAfterMs });
    return new GatewayUnavailableError(
      retryAfterMs,
      input.routeName === "fireworks" ? undefined : lastError?.message,
      chargedUsd,
    );
  };
  for (let attempt = 0; attempt <= 1; attempt++) {
    if (input.signal?.aborted)
      throw new GatewayRequestError(
        "The model call was cancelled.",
        false,
        input.signal.reason,
        chargedUsd,
        chargedUsd,
      );
    const remainingMs = totalMs - (Date.now() - startedAt);
    if (rateLimitDeadline !== undefined && rateLimitDeadline <= Date.now()) throw await unavailable(attempt as 0 | 1);
    if (remainingMs <= 0) {
      await emit({
        type: "finished",
        model: input.route.catalogModel,
        deployment: lastSelection,
        attempt: attempt as 0 | 1,
      });
      throw chargedUsd
        ? new GatewayRequestError(
            "The model call exceeded its duration limit.",
            false,
            lastError,
            chargedUsd,
            chargedUsd,
          )
        : (lastError ?? new GatewayTimeoutError("total_duration", false, null));
    }
    const selected =
      candidates.find(({ route, deployment }) => {
        if (attempted.has(deployment)) return false;
        const state = healthOf(route, deployment);
        return state.unhealthyUntil <= Date.now() && !state.probe;
      }) ?? (attempt === 1 && candidates.length === 1 ? candidates[0] : undefined);
    if (!selected) throw await unavailable(attempt as 0 | 1);
    const { route, deployment } = selected;
    lastSelection = deployment;
    let prepared: ReturnType<typeof input.prepare>;
    try {
      prepared = input.prepare(
        { ...route, model: deployment },
        input.maxCostUsd === undefined ? undefined : Math.max(0, input.maxCostUsd - chargedUsd),
      );
      if (input.maxCostUsd !== undefined && prepared.boundUsd > input.maxCostUsd - chargedUsd + 1e-12)
        throw new Error("The retry cannot fit the remaining model budget.");
    } catch (error) {
      if (!chargedUsd) throw error;
      throw new GatewayRequestError(
        "Stopped at limit after a timed-out model attempt.",
        false,
        error,
        chargedUsd,
        chargedUsd,
      );
    }
    const state = healthOf(route, deployment);
    state.probe = state.unhealthyUntil > 0;
    attempted.add(deployment);
    const progress = { model: route.catalogModel, deployment, attempt: attempt as 0 | 1 };
    try {
      if (attempt === 1) await emit({ type: "retry", ...progress });
      if (deployment !== primary)
        await emit({
          type: "fallback",
          ...progress,
          reason: route.catalogModel === input.route.catalogModel ? "deployment" : "backup",
        });
      await emit({ type: "started", ...progress, boundUsd: prepared.boundUsd });
    } catch (error) {
      state.probe = false;
      throw new GatewayRequestError("Could not persist the model call state.", false, error, chargedUsd, chargedUsd);
    }
    const attemptStart = Date.now();
    const log = (record: Omit<GatewayLog, "route" | "deployment" | "durationMs">) =>
      (input.log ?? ((entry: GatewayLog) => console.warn("[gateway] upstream request failed", entry)))({
        route: input.routeName,
        deployment,
        durationMs: Date.now() - attemptStart,
        ...record,
      });
    let acceptedResponse: Response | undefined;
    try {
      if (rateLimitDeadline !== undefined && rateLimitDeadline <= Date.now()) throw await unavailable(attempt as 0 | 1);
      const result = await requestUpstream(
        `${route.upstream}${prepared.path ?? input.path}`,
        {
          method: "POST",
          headers: input.headers,
          body: JSON.stringify(prepared.body),
          signal: input.signal,
        },
        {
          firstByteTimeoutMs:
            rateLimitDeadline === undefined ? firstByteMs : Math.min(firstByteMs, rateLimitDeadline - Date.now()),
          totalTimeoutMs: Math.max(1, totalMs - (Date.now() - startedAt)),
          onTimeout: (error) => {
            state.timeouts++;
            state.unhealthyUntil = Date.now() + coolDown();
            log({ status: error.status, reason: error.kind, body: "" });
          },
        },
      );
      state.firstByteMs = result.firstByteMs;
      if (!result.response.ok) {
        if (result.response.status >= 500 || result.response.status === 429) {
          if (result.response.status >= 500) state.serverErrors++;
          state.unhealthyUntil = Date.now() + coolDown();
        }
        const retryAfterMs = retryAfterMilliseconds(result.response.headers.get("retry-after"));
        if (result.response.status === 429) rateLimitDeadline ??= startedAt + firstByteMs;
        const providerBody = await errorPreview(
          result.response,
          Math.min(
            1000,
            startedAt + totalMs - Date.now(),
            rateLimitDeadline === undefined ? Infinity : rateLimitDeadline - Date.now(),
          ),
        );
        log({
          status: result.response.status,
          reason: "upstream_error",
          body: safeBody(
            providerBody,
            input.body,
            input.headers["x-api-key"] ??
              input.headers["x-goog-api-key"] ??
              input.headers.authorization?.replace(/^Bearer\s+/i, "") ??
              "",
          ),
        });
        state.probe = false;
        lastError = new GatewayRequestError(providerErrorMessage(input.routeName, result.response.status), false);
        if (result.response.status === 429) {
          const remainingDeadline =
            Math.min(rateLimitDeadline ?? startedAt + firstByteMs, startedAt + totalMs) - Date.now();
          if (attempt === 1 || retryAfterMs === undefined || retryAfterMs > 20_000 || retryAfterMs >= remainingDeadline)
            throw await unavailable(attempt as 0 | 1, retryAfterMs ?? coolDown());
          await emit({ type: "waiting", ...progress, retryAfterMs });
          if (retryAfterMs >= Math.min(rateLimitDeadline ?? startedAt + firstByteMs, startedAt + totalMs) - Date.now())
            throw await unavailable(attempt as 0 | 1, retryAfterMs);
          await waitForRetry(retryAfterMs, input.signal);
          continue;
        }
        if (result.response.status >= 500) {
          if (attempt === 0) continue;
          throw await unavailable(1);
        }
        throw lastError;
      }
      state.probe = false;
      acceptedResponse = result.response;
      state.unhealthyUntil = result.firstByteMs >= firstByteMs * 0.8 ? Date.now() + coolDown() : 0;
      await emit({ type: "response", ...progress, boundUsd: prepared.boundUsd });
      return {
        response: result.response,
        route,
        deployment,
        priorCostUsd: chargedUsd,
        boundUsd: chargedUsd + prepared.boundUsd,
        finished: () => emit({ type: "finished", ...progress, boundUsd: prepared.boundUsd }),
      };
    } catch (error) {
      state.probe = false;
      if (acceptedResponse?.body) void acceptedResponse.body.cancel(error).catch(() => {});
      if (error instanceof GatewayUnavailableError) throw error;
      const failure =
        error instanceof GatewayRequestError
          ? error
          : new GatewayRequestError("The model connection failed.", Boolean(acceptedResponse), error);
      if (
        failure instanceof GatewayTimeoutError &&
        !failure.responseStarted &&
        input.body.stream !== true &&
        !input.path.includes("streamGenerateContent")
      )
        chargedUsd += prepared.boundUsd;
      if (failure.responseStarted || input.signal?.aborted || failure === lastError) {
        await emit({ type: "finished", ...progress, boundUsd: prepared.boundUsd });
        if (failure.responseStarted)
          throw new GatewayRequestError(failure.message, true, failure, chargedUsd + prepared.boundUsd);
        throw chargedUsd
          ? new GatewayRequestError(failure.message, failure.responseStarted, failure, chargedUsd, chargedUsd)
          : failure;
      }
      state.unhealthyUntil = Date.now() + coolDown();
      if (!(failure instanceof GatewayTimeoutError)) log({ status: null, reason: "connection_error", body: "" });
      lastError = failure;
      if (attempt === 1) throw await unavailable(1);
    }
  }
  throw lastError ?? (await unavailable(1));
}
