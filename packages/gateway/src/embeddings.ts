import { createHash } from "node:crypto";
import { GatewayBudgetError, reservationShortfall, ROUTES, type MeteredUsage } from "./proxy.ts";
import { failedRequestCost, GatewayRequestError } from "./request.ts";
import { resilientRequest, type ResilienceOptions } from "./resilience.ts";
import type { SpendScope } from "./tanstack.ts";
import { fireworksKey, scopedGatewayCredential, missingGatewayKey } from "./credentials.ts";

export const EMBEDDING_DIMENSIONS = 768;
export interface EmbeddingOptions extends Omit<ResilienceOptions, "backupModel"> {
  signal?: AbortSignal;
}

const zero: MeteredUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };

function mockVector(text: string) {
  const vector: number[] = [];
  for (let block = 0; vector.length < EMBEDDING_DIMENSIONS; block++) {
    const bytes = createHash("sha256").update(`${block}:${text}`).digest();
    for (let index = 0; index < bytes.length && vector.length < EMBEDDING_DIMENSIONS; index += 4)
      vector.push(bytes.readUInt32LE(index) / 0xffff_ffff - 0.5);
  }
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

/* Feature-hashed words and word pairs: a real, local similarity for keys whose provider has
   no embedding endpoint here. It needs no model call and costs nothing. Its vectors are not
   comparable with Nomic's, so memory stored under one provider matches poorly under another. */
export function lexicalVector(text: string) {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const features = [...words, ...words.slice(1).map((word, index) => `${words[index]} ${word}`)];
  for (const feature of features) {
    const hash = createHash("sha256").update(feature).digest();
    const index = hash.readUInt32LE(0) % EMBEDDING_DIMENSIONS;
    vector[index] = (vector[index] ?? 0) + (hash[4]! & 1 ? 1 : -1);
  }
  const norm = Math.hypot(...vector);
  return norm ? vector.map((value) => value / norm) : mockVector(text);
}

function vectorsFrom(data: unknown, count: number) {
  if (!Array.isArray(data) || data.length !== count) throw new Error("The embedding response has missing vectors.");
  const vectors: number[][] = Array(count);
  for (const row of data as { index?: unknown; embedding?: unknown }[]) {
    if (
      !row ||
      !Number.isInteger(row.index) ||
      Number(row.index) < 0 ||
      Number(row.index) >= count ||
      vectors[Number(row.index)] !== undefined ||
      !Array.isArray(row.embedding) ||
      row.embedding.length !== EMBEDDING_DIMENSIONS ||
      !row.embedding.every((value: unknown) => typeof value === "number" && Number.isFinite(value)) ||
      !row.embedding.some((value: number) => value !== 0)
    )
      throw new Error("The embedding response has invalid vectors.");
    vectors[Number(row.index)] = row.embedding;
  }
  return vectors;
}

async function readJson(response: Response, onBytes: () => void): Promise<unknown> {
  if (!response.body) throw new Error("The embedding response is empty.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.byteLength) onBytes();
      text += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

/** Vectors for comparing Desk findings. Nomic's clustering prefix targets semantic duplicates. */
export async function embed(
  texts: readonly string[],
  scope: SpendScope,
  options: EmbeddingOptions = {},
): Promise<number[][]> {
  if (!texts.length) return [];
  const input = texts.map((text) => `clustering: ${text}`);
  const key = fireworksKey();
  if (process.env.MODEL_MODE !== "live") return input.map(mockVector);
  if (!key && scopedGatewayCredential()) return texts.map(lexicalVector);
  if (!key) throw new GatewayRequestError(missingGatewayKey, false);

  const allowed = await scope.reserve();
  if (!allowed.ok) throw new GatewayBudgetError(allowed.message);
  const route = {
    ...ROUTES.fireworks_embedding!,
    ...(scopedGatewayCredential() ? { healthScope: createHash("sha256").update(key).digest("hex").slice(0, 16) } : {}),
  };
  // UTF-8 bytes bound WordPiece tokens; each input also receives CLS and SEP tokens.
  const inputBound = input.reduce((total, text) => total + Buffer.byteLength(text, "utf8") + 2, 0);
  const boundUsd = (inputBound * route.price.input) / 1_000_000;
  let usage: MeteredUsage = zero;
  let measured = false;
  let responseStarted = false;
  let result: Awaited<ReturnType<typeof resilientRequest>> | undefined;
  try {
    if (allowed.maxCostUsd !== undefined && !Number.isFinite(allowed.maxCostUsd))
      throw new GatewayBudgetError("Stopped at limit");
    if (allowed.maxCostUsd !== undefined && boundUsd > allowed.maxCostUsd)
      throw reservationShortfall(allowed.maxCostUsd, boundUsd);
    const body = { input, model: route.model, dimensions: EMBEDDING_DIMENSIONS, encoding_format: "float" };
    result = await resilientRequest({
      ...options,
      maxCostUsd: allowed.maxCostUsd,
      routeName: "fireworks_embedding",
      route,
      path: "/v1/embeddings",
      body,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      prepare: () => ({ body, boundUsd }),
    });
    const data = (await readJson(result.response, () => {
      responseStarted = true;
    })) as {
      data?: unknown;
      usage?: { prompt_tokens?: unknown; total_tokens?: unknown };
    } | null;
    const tokens = data?.usage?.prompt_tokens ?? data?.usage?.total_tokens;
    if (typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0) {
      measured = true;
      usage = {
        ...zero,
        input: tokens,
        costUsd: result.priorCostUsd + (tokens * route.price.input) / 1_000_000,
        served: route.catalogModel,
        deployment: result.deployment,
      };
    }
    if (!measured)
      usage = { ...zero, costUsd: result.boundUsd, served: route.catalogModel, deployment: result.deployment };
    return vectorsFrom(data?.data, texts.length);
  } catch (error) {
    const failure =
      result && !measured
        ? new GatewayRequestError(
            error instanceof Error ? error.message : "The embedding response failed.",
            true,
            error,
            result.boundUsd,
            result.priorCostUsd,
          )
        : error instanceof GatewayRequestError || error instanceof GatewayBudgetError
          ? error
          : new GatewayRequestError(
              error instanceof Error ? error.message : "The embedding response failed.",
              responseStarted,
              error,
              boundUsd,
            );
    if (!measured) usage = { ...zero, costUsd: failedRequestCost(failure, allowed.maxCostUsd ?? Infinity) };
    throw failure;
  } finally {
    try {
      await result?.finished();
    } finally {
      await scope.record(usage);
    }
  }
}
