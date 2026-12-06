import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { resilientRequest, type ResilienceOptions } from "./resilience.ts";
import { GatewayRequestError } from "./request.ts";

export type KeyProvider = "anthropic" | "openai" | "google" | "openrouter" | "fireworks";
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  tiers?: Array<{ inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }>;
}

/* The metered pass-through for harnesses that speak a provider's own wire format (pi talks to
   Fireworks' Anthropic Messages endpoint). The caller's token names one workspace and nothing
   else; the gateway swaps in the real provider key, forces the route's model whatever the
   caller asked for, streams the answer back untouched and reports the tokens it carried, so
   every call is billed to that workspace (invariant 6). */
export interface Route {
  upstream: string;
  model: string;
  catalogModel: string;
  deployments?: string[];
  healthScope?: string;
  /* Dollars per million tokens. */
  price: ModelPrice;
}
const PROVIDER_UPSTREAMS: Record<KeyProvider, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com",
  google: "https://generativelanguage.googleapis.com",
  openrouter: "https://openrouter.ai/api",
  fireworks: "https://api.fireworks.ai/inference",
};
export const isKeyProvider = (provider: string): provider is Exclude<KeyProvider, "fireworks"> =>
  provider !== "fireworks" && Object.hasOwn(PROVIDER_UPSTREAMS, provider);
export const providerRoute = (
  provider: KeyProvider,
  catalogModel: string,
  model: string,
  price: ModelPrice,
): Route => ({
  upstream: PROVIDER_UPSTREAMS[provider],
  catalogModel,
  model,
  price,
});
export const ROUTES: Record<string, Route> = {
  fireworks: {
    upstream: "https://api.fireworks.ai/inference",
    /* FIREWORKS_MODEL pins a specific deployment of the same model (for example during a
       provider incident on the moving alias); prices and the catalog entry stay the same. */
    model: process.env.FIREWORKS_MODEL || "accounts/fireworks/models/deepseek-v4p1-flash",
    deployments: [
      "accounts/fireworks/models/deepseek-v4p1-flash",
      "accounts/fireworks/models/deepseek-v4p1-flash-1017",
    ],
    catalogModel: "DeepSeek V4.1 Flash",
    price: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0.3 },
  },
  fireworks_embedding: {
    upstream: "https://api.fireworks.ai/inference",
    model: "nomic-ai/nomic-embed-text-v1.5",
    catalogModel: "Nomic Embed Text v1.5",
    /* 2026-10-25: https://fireworks.ai/pricing, embeddings up to 150M parameters. */
    price: { input: 0.008, output: 0, cacheRead: 0.008, cacheWrite: 0.008 },
  },
};

export interface MeteredUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  served?: string;
  deployment?: string;
  finishReasons?: string[];
  billing?: "your key";
  providerCostUsd?: number;
}

const mac = (secret: string, workspaceId: string) =>
  createHmac("sha256", secret).update(`gateway:${workspaceId}`).digest("base64url").slice(0, 32);
export const gatewayToken = (secret: string, workspaceId: string) => `vg_${workspaceId}.${mac(secret, workspaceId)}`;
export function readGatewayToken(secret: string, token: string | undefined | null) {
  const match = /^vg_([0-9a-f-]{36})\.([\w-]+)$/.exec(String(token ?? "").replace(/^Bearer\s+/i, ""));
  if (!match) return null;
  const [, workspaceId, given] = match;
  const want = Buffer.from(mac(secret, workspaceId!));
  const got = Buffer.from(given!);
  return want.length === got.length && timingSafeEqual(want, got) ? workspaceId! : null;
}

/* Token counts from Anthropic-style (message_start / message_delta) or OpenAI-style (usage on
   the last chunk) responses, streamed or not. */
type TokenCounts = Pick<MeteredUsage, "input" | "output" | "cacheRead" | "cacheWrite"> & { cacheWrite1h: number };
function readUsage(payload: unknown, into: TokenCounts) {
  const p = payload as {
    type?: string;
    usage?: Record<string, unknown>;
    message?: { usage?: Record<string, unknown> };
    response?: { usage?: Record<string, unknown> };
    usageMetadata?: Record<string, unknown>;
  };
  const u = p.message?.usage ?? p.response?.usage ?? p.usage ?? p.usageMetadata;
  if (!u) return false;
  const n = (key: string) =>
    typeof u[key] === "number" && Number.isFinite(u[key]) && u[key] >= 0 ? (u[key] as number) : undefined;
  const details = (u.prompt_tokens_details ?? u.input_tokens_details) as { cached_tokens?: number } | undefined;
  if (n("input_tokens") !== undefined) {
    into.cacheRead = details?.cached_tokens ?? into.cacheRead;
    into.input = Math.max(0, n("input_tokens")! - (details?.cached_tokens ?? 0));
  }
  if (n("cache_read_input_tokens") !== undefined) into.cacheRead = n("cache_read_input_tokens")!;
  if (n("cache_creation_input_tokens") !== undefined) into.cacheWrite = n("cache_creation_input_tokens")!;
  const creation = u.cache_creation as
    { ephemeral_1h_input_tokens?: unknown; ephemeral_5m_input_tokens?: unknown } | undefined;
  if (
    typeof creation?.ephemeral_1h_input_tokens === "number" &&
    Number.isFinite(creation.ephemeral_1h_input_tokens) &&
    creation.ephemeral_1h_input_tokens >= 0
  )
    into.cacheWrite1h = creation.ephemeral_1h_input_tokens;
  if (n("output_tokens") !== undefined) into.output = n("output_tokens")!;
  if (n("prompt_tokens") !== undefined) {
    into.cacheRead = details?.cached_tokens ?? 0;
    into.input = n("prompt_tokens")! - into.cacheRead;
  }
  if (n("completion_tokens") !== undefined) into.output = n("completion_tokens")!;
  if (n("promptTokenCount") !== undefined) {
    into.cacheRead = n("cachedContentTokenCount") ?? 0;
    into.input = Math.max(0, n("promptTokenCount")! - into.cacheRead);
    into.output = (n("candidatesTokenCount") ?? 0) + (n("thoughtsTokenCount") ?? 0);
  }
  return ["input_tokens", "prompt_tokens", "output_tokens", "completion_tokens", "promptTokenCount"].some(
    (key) => n(key) !== undefined,
  );
}
const costOf = (route: Route, u: TokenCounts) => {
  const tokens = u.input + u.cacheRead + u.cacheWrite;
  const price =
    [...(route.price.tiers ?? [])]
      .sort((a, b) => b.inputTokensAbove - a.inputTokensAbove)
      .find((tier) => tokens > tier.inputTokensAbove) ?? route.price;
  return (
    (u.input * price.input +
      u.output * price.output +
      u.cacheRead * price.cacheRead +
      Math.max(0, u.cacheWrite - u.cacheWrite1h) * price.cacheWrite +
      u.cacheWrite1h * price.input * 2) /
    1_000_000
  );
};

/* Tokens and cost of one complete (not streamed) provider response, read from the
   provider's own usage: cache reads and writes at their listed rates. */
export function responseUsage(route: Route, payload: unknown) {
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  readUsage(payload, counts);
  return { ...counts, costUsd: costOf(route, counts) };
}

async function meter(
  stream: ReadableStream<Uint8Array>,
  route: Route,
  reportedCost: boolean,
  boundUsd: number,
): Promise<MeteredUsage> {
  const counts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  const decoder = new TextDecoder();
  let buffered = "";
  const reader = stream.getReader();
  const finishReasons = new Set<string>();
  let providerCostUsd: number | undefined;
  let measured = false;
  let complete = false;
  const read = (payload: unknown) => {
    measured = readUsage(payload, counts) || measured;
    const data = payload as {
      type?: string;
      choices?: Array<{ finish_reason?: unknown }>;
      stop_reason?: unknown;
      delta?: { stop_reason?: unknown };
      candidates?: Array<{ finishReason?: unknown }>;
      usage?: { cost?: unknown; output_tokens?: unknown; completion_tokens?: unknown };
      response?: { status?: string };
    };
    if (
      data.type === "message_stop" ||
      data.type === "response.completed" ||
      data.response?.status === "completed" ||
      (data.type !== "message_start" &&
        (typeof data.usage?.output_tokens === "number" || typeof data.usage?.completion_tokens === "number"))
    )
      complete = true;
    if (
      reportedCost &&
      typeof data.usage?.cost === "number" &&
      Number.isFinite(data.usage.cost) &&
      data.usage.cost >= 0
    )
      providerCostUsd = data.usage.cost;
    const reasons = [
      ...(data.choices ?? []).map((choice) => choice.finish_reason),
      data.stop_reason,
      data.delta?.stop_reason,
      ...(data.candidates ?? []).map((candidate) => candidate.finishReason),
    ];
    for (const reason of reasons)
      if (
        typeof reason === "string" &&
        [
          "stop",
          "length",
          "tool_calls",
          "function_call",
          "content_filter",
          "end_turn",
          "max_tokens",
          "stop_sequence",
          "tool_use",
          "refusal",
          "pause_turn",
          "STOP",
          "MAX_TOKENS",
          "SAFETY",
          "RECITATION",
        ].includes(reason)
      )
        finishReasons.add(reason);
    if (finishReasons.size) complete = true;
  };
  for (;;) {
    let next: Awaited<ReturnType<typeof reader.read>>;
    try {
      next = await reader.read();
    } catch (error) {
      /* Clients may cancel once they have the final event, before the body ends. A
         complete, measured answer keeps its usage; anything else costs its bound. */
      if (complete && measured) break;
      throw error;
    }
    const { done, value } = next;
    if (done) break;
    buffered += decoder.decode(value, { stream: true });
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (data === "[DONE]") {
        complete = true;
        continue;
      }
      if (!data) continue;
      try {
        read(JSON.parse(data));
      } catch {
        /* not JSON: ignore */
      }
    }
  }
  const rest = buffered.trim();
  if (rest.startsWith("{")) {
    try {
      read(JSON.parse(rest));
    } catch {
      /* a partial body: nothing to read */
    }
  }
  return {
    input: counts.input,
    output: counts.output,
    cacheRead: counts.cacheRead,
    cacheWrite: counts.cacheWrite,
    costUsd: complete && measured ? (providerCostUsd ?? costOf(route, counts)) : boundUsd,
    ...(complete && providerCostUsd !== undefined ? { providerCostUsd } : {}),
    ...(finishReasons.size ? { finishReasons: [...finishReasons] } : {}),
  };
}

export interface Forwarded {
  status: number;
  served: string;
  deployment: string;
  /* The most this request can cost; recorded when its usage can't be read. */
  boundUsd: number;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
  usage: Promise<MeteredUsage>;
}

/* Image bytes are transport encoding, not text tokens. Use a per-image allowance for
   provider image blocks; the provider's reported usage remains authoritative. */
const IMAGE_INPUT_TOKENS = 4096;
function estimatedInputTokens(body: Record<string, unknown>) {
  let imageTokens = 0;
  const text = JSON.stringify(body, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const block = value as Record<string, unknown>;
    if (block.inlineData || block.fileData) {
      imageTokens += IMAGE_INPUT_TOKENS;
      return { type: "image" };
    }
    if (block.type !== "image_url" && block.type !== "image" && block.type !== "input_image") return value;
    imageTokens += IMAGE_INPUT_TOKENS;
    return { type: block.type };
  });
  return Buffer.byteLength(text, "utf8") + imageTokens + 32_768;
}

/* UTF-8 bytes bound text tokens conservatively; the fixed allowance covers provider
   framing. Reject requests whose estimated input cannot fit, before any network access. */
export class GatewayBudgetError extends Error {
  /* Set when a call was refused for its reservation: what was left and the least it needed. */
  readonly remainingUsd?: number;
  readonly neededUsd?: number;
  constructor(message: string, reservation?: { remainingUsd: number; neededUsd: number }) {
    super(message);
    this.remainingUsd = reservation?.remainingUsd;
    this.neededUsd = reservation?.neededUsd;
  }
}

/* Small limits need tenths of a cent. What is left rounds down and what is needed rounds up,
   so the two never read as equal. */
export function reserveUsd(value: number, round: "down" | "up") {
  const places = value >= 1 ? 2 : 4;
  const scale = 10 ** places;
  const scaled = value * scale;
  const rounded = round === "down" ? Math.floor(scaled + 1e-9) : Math.ceil(scaled - 1e-9);
  return `$${(rounded / scale).toFixed(places)}`;
}

/* A call is sent only when the most it could cost fits what is left: its input at one token per
   UTF-8 byte plus the framing allowance, at the highest input price, and at least one output
   token. On a small limit that reservation can exceed what is left long before the limit itself
   is spent, so the refusal names both amounts. */
export function reservationShortfall(remainingUsd: number, neededUsd: number) {
  return new GatewayBudgetError(
    `Stopped at limit. ${reserveUsd(remainingUsd, "down")} is left, but the next model call needs ${reserveUsd(neededUsd, "up")} set aside before it is sent. Veltic sets aside the most a call could cost and charges only what it uses.`,
    { remainingUsd, neededUsd },
  );
}

/* A long-prompt tier applies only above its threshold, and the input estimate bounds the
   real token count, so tiers above the estimate cannot apply. */
const worstPrice = (price: ModelPrice, body: Record<string, unknown>, inputTokens = Infinity) => {
  const prices = [price, ...(price.tiers ?? []).filter((tier) => inputTokens > tier.inputTokensAbove)];
  const longCache = JSON.stringify(body).includes('"ttl":"1h"');
  return {
    input: Math.max(...prices.flatMap((tier) => [tier.input * (longCache ? 2 : 1), tier.cacheRead, tier.cacheWrite])),
    output: Math.max(...prices.map((tier) => tier.output)),
  };
};
const outputLimit = (body: Record<string, unknown>) => {
  const config = body.generationConfig as Record<string, unknown> | undefined;
  const requested = [body.max_completion_tokens, body.max_output_tokens, body.max_tokens, config?.maxOutputTokens]
    .map(Number)
    .filter((value) => Number.isFinite(value) && value > 0);
  return requested.length ? Math.floor(Math.max(...requested)) : 8192;
};
const withOutputLimit = (body: Record<string, unknown>, output: number): Record<string, unknown> => ({
  ...body,
  ...(body.max_tokens !== undefined ? { max_tokens: output } : {}),
  ...(body.max_completion_tokens !== undefined ? { max_completion_tokens: output } : {}),
  ...(body.max_output_tokens !== undefined ? { max_output_tokens: output } : {}),
  ...(body.generationConfig !== undefined
    ? { generationConfig: { ...(body.generationConfig as Record<string, unknown>), maxOutputTokens: output } }
    : body.max_output_tokens !== undefined
      ? { max_output_tokens: output }
      : body.max_completion_tokens !== undefined
        ? { max_completion_tokens: output }
        : { max_tokens: output }),
});

/* The most a request can cost: its input, counted conservatively, plus its capped output. */
export function requestBoundUsd(body: Record<string, unknown>, price: Route["price"]) {
  const inputTokens = estimatedInputTokens(withOutputLimit(body, outputLimit(body)));
  const worst = worstPrice(price, body, inputTokens);
  return (inputTokens * worst.input + outputLimit(body) * worst.output) / 1_000_000;
}

export function boundedRequest(
  body: Record<string, unknown>,
  price: Route["price"],
  maxCostUsd: number,
): Record<string, unknown> {
  if (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0) throw new GatewayBudgetError("Stopped at limit");
  const inputTokens = estimatedInputTokens(withOutputLimit(body, outputLimit(body)));
  const worst = worstPrice(price, body, inputTokens);
  const inputCost = (inputTokens * worst.input) / 1_000_000;
  const needed = inputCost + worst.output / 1_000_000;
  if (inputCost > maxCostUsd) throw reservationShortfall(maxCostUsd, needed);
  const maxOutput = worst.output > 0 ? Math.floor(((maxCostUsd - inputCost) * 1_000_000) / worst.output) : Infinity;
  const output = Math.min(outputLimit(body), maxOutput);
  if (output < 1) throw reservationShortfall(maxCostUsd, needed);
  return withOutputLimit(body, output);
}

/* Only pi's stateless, token-priced inference shapes may use a workspace reservation.
   Provider-hosted tools, stored histories and premium tiers have independent charges. */
function modelRequest(route: string, path: string, body: Record<string, unknown>, model: string) {
  const request = { ...body };
  const google = route === "google";
  const messages = path === "/v1/messages";
  const responses = path === "/v1/responses";
  const config = body.generationConfig as Record<string, unknown> | undefined;
  const field = google
    ? "maxOutputTokens"
    : messages
      ? "max_tokens"
      : responses
        ? "max_output_tokens"
        : body.max_completion_tokens !== undefined
          ? "max_completion_tokens"
          : "max_tokens";
  const limit = google ? config?.maxOutputTokens : body[field];
  for (const name of [
    "max_tokens",
    "max_output_tokens",
    "max_completion_tokens",
    "generationConfig",
    "model",
    "service_tier",
    "n",
    "best_of",
    "candidateCount",
    "container",
    "mcp_servers",
  ])
    delete request[name];
  if (google) request.generationConfig = { ...config, maxOutputTokens: limit ?? 8192, candidateCount: 1 };
  else {
    request.model = model;
    request[field] = limit ?? 8192;
    if (!messages && !responses) request.n = 1;
  }
  if (route === "openai") {
    request.service_tier = "default";
    if (responses) {
      request.store = false;
      for (const name of ["previous_response_id", "conversation", "prompt", "background"]) delete request[name];
    }
  }
  if (route === "anthropic") request.service_tier = "standard_only";
  if (google) delete request.cachedContent;
  if (route === "openrouter") {
    if (Array.isArray(request.plugins) && request.plugins.length)
      throw new GatewayRequestError("Provider plugins are unavailable for this agent.", false);
    for (const name of ["models", "fallbacks", "route", "plugins", "transforms"]) delete request[name];
    request.provider = { data_collection: "deny", zdr: true, allow_fallbacks: false };
  }
  if (
    (Array.isArray(request.modalities) && request.modalities.some((mode) => mode !== "text")) ||
    (Array.isArray(config?.responseModalities) && config.responseModalities.some((mode) => mode !== "TEXT"))
  )
    throw new GatewayRequestError("This agent supports text output and image input.", false);
  const attachments = (value: unknown): void => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      value.forEach(attachments);
      return;
    }
    const block = value as Record<string, unknown>;
    const inline = block.inlineData as { mimeType?: unknown } | undefined;
    if (
      block.fileData ||
      (inline && (typeof inline.mimeType !== "string" || !/^image\/(?:png|jpeg|webp|gif)$/i.test(inline.mimeType))) ||
      ["document", "input_file", "video", "audio", "input_audio"].includes(String(block.type))
    )
      throw new GatewayRequestError(
        "This agent supports text and images. Document, audio and video inputs are unavailable.",
        false,
      );
    Object.values(block).forEach(attachments);
  };
  for (const content of [request.messages, request.input, request.contents, request.system]) attachments(content);
  if (
    Array.isArray(request.tools) &&
    request.tools.some((entry) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return true;
      const tool = entry as Record<string, unknown>;
      if (google)
        return (
          !Array.isArray(tool.functionDeclarations) || Object.keys(tool).some((name) => name !== "functionDeclarations")
        );
      if (messages) return tool.type !== undefined || typeof tool.name !== "string" || !tool.input_schema;
      return !["function", "custom"].includes(String(tool.type));
    })
  )
    throw new GatewayRequestError(
      "This gateway supports agent function tools. Provider-hosted tools are unavailable.",
      false,
    );
  const common = ["model", "stream", "temperature", "top_p", "tools", "tool_choice"];
  const fields = google
    ? ["contents", "systemInstruction", "generationConfig", "tools", "toolConfig", "safetySettings"]
    : messages
      ? [
          ...common,
          "messages",
          "system",
          "max_tokens",
          "top_k",
          "stop_sequences",
          "thinking",
          "output_config",
          "service_tier",
          "cache_control",
        ]
      : responses
        ? [
            ...common,
            "input",
            "instructions",
            "max_output_tokens",
            "reasoning",
            "text",
            "include",
            "parallel_tool_calls",
            "store",
            "service_tier",
            "prompt_cache_key",
            "prompt_cache_retention",
          ]
        : [
            ...common,
            "messages",
            "max_tokens",
            "max_completion_tokens",
            "stream_options",
            "stop",
            "frequency_penalty",
            "presence_penalty",
            "seed",
            "response_format",
            "reasoning_effort",
            "reasoning",
            "thinking",
            "include_reasoning",
            "parallel_tool_calls",
            "n",
            "service_tier",
            ...(route === "openrouter" ? ["provider"] : []),
            "prompt_cache_key",
            "prompt_cache_retention",
          ];
  return Object.fromEntries(fields.filter((name) => Object.hasOwn(request, name)).map((name) => [name, request[name]]));
}

const anthropicBetas = new Set([
  "fine-grained-tool-streaming-2025-05-14",
  "interleaved-thinking-2025-05-14",
  "mid-conversation-output-config-2026-07-01",
  "thinking-binding-controls-2026-08-01",
  "inline-tools-2026-09-15",
]);

/* Sends a request upstream with the provider's key and the route's model. */
export async function forward(
  input: {
    route: string;
    path: string;
    body: Record<string, unknown>;
    headers: Record<string, string | string[] | undefined>;
    signal?: AbortSignal;
    maxCostUsd?: number;
    selectedRoute?: Route;
    apiKey?: string;
  } & ResilienceOptions,
): Promise<Forwarded> {
  const byok = Boolean(input.apiKey) || isKeyProvider(input.route);
  const selectedRoute = input.selectedRoute ?? ROUTES[input.route];
  if (!selectedRoute) throw new Error(`Unknown gateway route ${input.route}`);
  const key = byok ? input.apiKey : process.env.FIREWORKS_API_KEY;
  if (!key)
    throw new GatewayRequestError(
      byok ? "Add your provider key in Personal → API keys." : "FIREWORKS_API_KEY isn't set.",
      false,
    );
  const route = byok
    ? { ...selectedRoute, healthScope: createHash("sha256").update(key).digest("hex").slice(0, 16) }
    : selectedRoute;
  const pass = ["content-type", "accept", "anthropic-version", "anthropic-beta"];
  const headers: Record<string, string> =
    input.route === "google"
      ? { "x-goog-api-key": key }
      : input.route === "anthropic"
        ? { "x-api-key": key }
        : { authorization: `Bearer ${key}`, ...(input.route === "fireworks" || !byok ? { "x-api-key": key } : {}) };
  for (const name of pass) {
    const value = input.headers[name];
    if (typeof value !== "string") continue;
    if (name === "anthropic-beta") {
      const allowed = [
        ...new Set(
          value
            .split(",")
            .map((beta) => beta.trim())
            .filter((beta) => anthropicBetas.has(beta)),
        ),
      ];
      if (input.route === "anthropic" && allowed.length) headers[name] = allowed.join(",");
    } else headers[name] = value;
  }
  headers["content-type"] ??= "application/json";
  const result = await resilientRequest({
    ...input,
    ...(byok ? { backupModel: undefined } : {}),
    routeName: input.route,
    route,
    headers,
    prepare: (selected, remainingCostUsd) => {
      const request = modelRequest(input.route, input.path, input.body, selected.model);
      const body = remainingCostUsd === undefined ? request : boundedRequest(request, selected.price, remainingCostUsd);
      return {
        body,
        boundUsd: requestBoundUsd(body, selected.price),
        ...(input.route === "google"
          ? {
              path: `/v1beta/models/${encodeURIComponent(selected.model)}:streamGenerateContent?alt=sse`,
            }
          : {}),
      };
    },
  });
  const { response: res, boundUsd, deployment } = result;
  const provenance = {
    served: result.route.catalogModel,
    deployment,
    ...(byok ? { billing: "your key" as const } : {}),
  };

  const out: Record<string, string> = {};
  res.headers.forEach((value, name) => {
    if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(name)) out[name] = value;
  });
  if (!res.body) {
    await result.finished();
    return {
      status: res.status,
      boundUsd,
      ...provenance,
      headers: out,
      body: null,
      usage: Promise.resolve({ ...ZERO, ...provenance, costUsd: boundUsd }),
    };
  }
  const [client, metered] = res.body.tee();
  return {
    status: res.status,
    boundUsd,
    ...provenance,
    headers: out,
    body: client,
    usage: meter(metered, result.route, input.route === "openrouter", boundUsd - result.priorCostUsd)
      .then((usage) => ({ ...usage, costUsd: usage.costUsd + result.priorCostUsd, ...provenance }))
      .finally(() => result.finished()),
  };
}
const ZERO: MeteredUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
