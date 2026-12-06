import { boundedRequest, GatewayBudgetError, requestBoundUsd, responseUsage } from "./proxy.ts";
import { z } from "zod";
import { failedRequestCost, GatewayRequestError } from "./request.ts";
import { resilientRequest, type ResilienceOptions } from "./resilience.ts";
import { gatewayKey, scopedGatewayCredential, missingGatewayKey } from "./credentials.ts";
import { internalHeaders, internalTarget } from "./internal.ts";
import { fromAnthropicMessage } from "./anthropic-bridge.ts";

/* The metered model gateway (invariant 6): every model call Veltic's own agents make goes
   through here, which picks the provider route and returns the tokens and cost to meter.
   The configured key decides the provider: Fireworks serves DeepSeek V4.1 Flash, using
   another deployment of the same model when necessary (a different model requires the
   organization backup setting); Anthropic, OpenAI and OpenRouter keys serve that
   provider's fast model (INTERNAL_MODELS) with no fallback to another provider. */
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}
export interface ChatResult<T = unknown> {
  data?: T;
  message: Extract<ChatMessage, { role: "assistant" }>;
  finishReason: string;
  usage: { prompt: number; completion: number; cacheRead?: number };
  costUsd: number;
  served: string;
  deployment: string;
}

export const gatewayConfigured = (env = process.env) => Boolean(gatewayKey(env));

export interface ChatInput<S extends z.ZodType = z.ZodType> extends ResilienceOptions {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  maxTokens?: number;
  maxCostUsd?: number;
  signal?: AbortSignal;
  output?: { name: string; schema: S };
  onAttempt?: (input: ChatInput, call: (input: ChatInput) => Promise<ChatResult>) => Promise<ChatResult>;
}

type JsonSchema = z.core.JSONSchema.JSONSchema;
type SchemaNode = JsonSchema | boolean;

/* Keep the original schema beside the strict wire schema: only provider-added nulls
   stand for absent optional properties. Explicit nullable fields retain their nulls. */
export function toStrictJsonSchema(schema: z.ZodType) {
  const sourceSchemas = new Map<string, { schema: z.core.$ZodTypes; path: (string | number)[] }>();
  const pathKey = (path: (string | number)[]) => JSON.stringify(path.map(String));
  const original = z.toJSONSchema(schema, {
    io: "input",
    override: ({ path, zodSchema }) => sourceSchemas.set(pathKey(path), { schema: zodSchema, path }),
  });
  const atPath = (path: (string | number)[]) =>
    path.reduce<unknown>(
      (value, part) => (value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined),
      original,
    );
  const referencePaths = new Map<string, (string | number)[]>([["#", []]]);
  for (const { path } of sourceSchemas.values()) {
    const node = atPath(path) as SchemaNode | undefined;
    if (node && typeof node !== "boolean" && node.$ref && !referencePaths.has(node.$ref))
      referencePaths.set(node.$ref, path);
  }
  const resolve = (node: SchemaNode): SchemaNode => {
    if (typeof node !== "boolean" && node.$ref === "#") return original;
    if (typeof node === "boolean" || !node.$ref?.startsWith("#/")) return node;
    return (
      (atPath(
        node.$ref
          .slice(2)
          .split("/")
          .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~")),
      ) as SchemaNode) ?? node
    );
  };
  const nullable = (node: SchemaNode, seen = new Set<SchemaNode>()): boolean => {
    if (seen.has(node)) return false;
    seen.add(node);
    if (typeof node === "boolean") return node;
    if (node.$ref) return nullable(resolve(node), seen);
    if (node.anyOf || node.oneOf) return (node.anyOf ?? node.oneOf)!.some((child) => nullable(child, new Set(seen)));
    if (node.allOf) return node.allOf.every((child) => nullable(child, new Set(seen)));
    if (node.enum) return node.enum.includes(null);
    if ("const" in node) return node.const === null;
    return !node.type || node.type === "null" || (Array.isArray(node.type) && node.type.includes("null"));
  };
  const strict = (node: SchemaNode): SchemaNode => {
    if (typeof node === "boolean") return node;
    const result = { ...node };
    delete result.default;
    if (node.properties) {
      result.properties = Object.fromEntries(
        Object.entries(node.properties).map(([key, child]) => {
          const converted = strict(child);
          return [
            key,
            !node.required?.includes(key) && !nullable(child)
              ? { anyOf: [converted as JsonSchema, { type: "null" }] }
              : converted,
          ];
        }),
      );
      result.required = Object.keys(node.properties);
    }
    if (node.type === "object" || node.properties) result.additionalProperties = false;
    if (node.items !== undefined)
      result.items = Array.isArray(node.items) ? node.items.map(strict) : strict(node.items);
    if (node.prefixItems) result.prefixItems = node.prefixItems.map(strict);
    for (const key of ["anyOf", "oneOf", "allOf"] as const)
      if (node[key]) result[key] = node[key].map((child) => strict(child) as JsonSchema);
    if (node.$defs)
      result.$defs = Object.fromEntries(
        Object.entries(node.$defs).map(([key, child]) => [key, strict(child) as JsonSchema]),
      );
    return result;
  };
  const normalize = (value: unknown, node: SchemaNode, path: (string | number)[] = []): unknown => {
    if (typeof node === "boolean" || value === null || typeof value !== "object") return value;
    if (node.$ref) {
      const resolved = resolve(node);
      if (resolved === node) return value;
      const target =
        referencePaths.get(node.$ref) ??
        node.$ref
          .slice(2)
          .split("/")
          .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
      return normalize(value, resolved, target);
    }
    const unionKey = node.anyOf ? "anyOf" : "oneOf";
    const branches = node[unionKey];
    if (branches) {
      const options = branches.map((child, index) => ({ child, path: [...path, unionKey, index] }));
      const accepts = (candidate: unknown, branchPath: (string | number)[]) => {
        const source = sourceSchemas.get(pathKey(branchPath));
        return source && z.core.safeParse(source.schema, candidate).success;
      };
      const matching = options.find((option) => accepts(value, option.path));
      if (matching) return normalize(value, matching.child, matching.path);
      for (const option of options) {
        const normalized = normalize(value, option.child, option.path);
        if (accepts(normalized, option.path)) return normalized;
      }
      return value;
    }
    for (const [index, child] of (node.allOf ?? []).entries())
      value = normalize(value, child, [...path, "allOf", index]);
    if (Array.isArray(value))
      return value.map((child, index) => {
        const item = node.prefixItems?.[index] ?? (Array.isArray(node.items) ? node.items[index] : node.items);
        const itemPath =
          node.prefixItems?.[index] !== undefined
            ? [...path, "prefixItems", index]
            : Array.isArray(node.items)
              ? [...path, "items", index]
              : [...path, "items"];
        return item === undefined ? child : normalize(child, item, itemPath);
      });
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).flatMap(([key, child]) => {
        const property = node.properties?.[key];
        if (property === undefined) return [[key, child]];
        if (child === null && !node.required?.includes(key) && !nullable(property)) return [];
        return [[key, normalize(child, property, [...path, "properties", key])]];
      }),
    );
  };
  return { jsonSchema: strict(original), normalize: (value: unknown) => normalize(value, original) };
}

export type GatewayOutputIssue = { path: PropertyKey[]; code: string };
export class GatewayOutputError extends GatewayRequestError {
  readonly rawText: string;
  readonly issues: GatewayOutputIssue[];
  readonly costUsd: number;
  constructor(rawText: string, issues: GatewayOutputIssue[], costUsd: number, cause?: unknown) {
    super("The model returned invalid structured output.", true, cause, costUsd);
    this.name = "GatewayOutputError";
    this.rawText = rawText;
    this.issues = issues;
    this.costUsd = costUsd;
  }
}

export function chat<S extends z.ZodType>(
  input: ChatInput<S> & { output: { name: string; schema: S }; tools?: undefined },
): Promise<ChatResult<z.output<S>> & { data: z.output<S> }>;
export function chat<S extends z.ZodType = z.ZodType>(input: ChatInput<S>): Promise<ChatResult<z.output<S>>>;
export async function chat<S extends z.ZodType = z.ZodType>(input: ChatInput<S>): Promise<ChatResult<z.output<S>>> {
  const structured = input.output && toStrictJsonSchema(input.output.schema);
  const messages = [...input.messages];
  const usage: ChatResult["usage"] = { prompt: 0, completion: 0 };
  const startedAt = Date.now();
  let costUsd = 0;
  let invalid: GatewayOutputError | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = input.maxCostUsd === undefined ? undefined : Math.max(0, input.maxCostUsd - costUsd);
    let response: Omit<ChatResult, "data">;
    try {
      const request = { ...input, messages, maxCostUsd: remaining };
      const call = (patched: ChatInput) => chatOnce(patched, structured?.jsonSchema);
      response = input.onAttempt ? await input.onAttempt(request, call) : await call(request);
    } catch (error) {
      if (!invalid) throw error;
      if (error instanceof GatewayBudgetError) throw invalid;
      if (error instanceof GatewayRequestError && !error.responseStarted)
        throw new GatewayOutputError(
          invalid.rawText,
          invalid.issues,
          costUsd + failedRequestCost(error, remaining ?? Infinity),
          error,
        );
      throw new GatewayRequestError(
        error instanceof Error ? error.message : "The repair request failed.",
        true,
        error,
        costUsd + failedRequestCost(error, remaining ?? Infinity),
      );
    }
    costUsd += response.costUsd;
    usage.prompt += response.usage.prompt;
    usage.completion += response.usage.completion;
    if (response.usage.cacheRead !== undefined) usage.cacheRead = (usage.cacheRead ?? 0) + response.usage.cacheRead;
    const result: ChatResult<z.output<S>> = { ...response, costUsd, usage };
    if (!input.output || !structured || (input.tools?.length && response.message.tool_calls?.length)) return result;
    const rawText = response.message.content ?? "";
    let issues: GatewayOutputIssue[];
    try {
      const parsed = input.output.schema.safeParse(structured.normalize(JSON.parse(rawText)));
      if (parsed.success) return { ...result, data: parsed.data };
      issues = parsed.error.issues.map(({ path, code }) => ({ path, code }));
    } catch {
      issues = [{ path: [], code: "invalid_json" }];
    }
    invalid = new GatewayOutputError(rawText, issues, costUsd);
    try {
      (input.log ?? ((record) => console.warn("[gateway] output validation failed", record)))({
        route: scopedGatewayCredential()?.provider ?? "fireworks",
        deployment: response.deployment,
        status: 200,
        durationMs: Date.now() - startedAt,
        reason: "output_validation",
        body: "",
        schemaName: input.output.name,
        issues,
        rawTextLength: rawText.length,
      });
    } catch {
      /* Diagnostics must not discard measured usage or prevent output repair. */
    }
    if (attempt === 1) throw invalid;
    messages.push(response.message, {
      role: "user",
      content: `Correct the JSON to match the output schema. Issues: ${JSON.stringify(issues)}. Return corrected JSON only.`,
    });
  }
  throw invalid!;
}

async function chatOnce(input: ChatInput, jsonSchema?: SchemaNode): Promise<Omit<ChatResult, "data">> {
  const key = gatewayKey();
  if (!key) throw new GatewayRequestError(missingGatewayKey, false);
  const credential = scopedGatewayCredential();
  const provider = credential?.provider ?? "fireworks";
  const target = internalTarget(
    credential,
    {
      messages: input.messages,
      ...(input.output
        ? {
            response_format: {
              type: "json_schema",
              json_schema: { name: input.output.name, strict: true, schema: jsonSchema },
            },
          }
        : {}),
      ...(input.tools?.length ? { tools: input.tools, tool_choice: "auto" } : {}),
      max_tokens: input.maxTokens ?? 8192,
      temperature: 0.2,
      reasoning_effort: process.env.LIVE_REASONING ?? "none",
    },
    { modelOverride: input.maxCostUsd === undefined ? process.env.LIVE_MODEL : undefined },
  );
  const body = target.body;
  const result = await resilientRequest({
    ...input,
    ...(provider === "fireworks" ? {} : { backupModel: undefined }),
    routeName: provider,
    route: target.route,
    path: target.path,
    body,
    headers: internalHeaders(provider, key),
    prepare: (selected, remainingCostUsd) => {
      const request = { ...body, model: selected.model };
      const sent = remainingCostUsd === undefined ? request : boundedRequest(request, selected.price, remainingCostUsd);
      return { body: sent, boundUsd: requestBoundUsd(sent, selected.price) };
    },
  });
  const { response: res, boundUsd } = result;
  try {
    const raw = (await res.json()) as Record<string, unknown>;
    const data = (provider === "anthropic" ? fromAnthropicMessage(raw, result.route.model) : raw) as {
      choices: Array<{ message: ChatResult["message"]; finish_reason: string }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const choice = data.choices[0];
    if (!choice) throw new Error("The model returned no answer.");
    const usage = {
      prompt: data.usage?.prompt_tokens ?? 0,
      completion: data.usage?.completion_tokens ?? 0,
      ...(data.usage?.prompt_tokens_details?.cached_tokens
        ? { cacheRead: data.usage.prompt_tokens_details.cached_tokens }
        : {}),
    };
    /* Metered from the provider's own usage before translation, so cache reads and writes
       are billed at their own rates. The request's bound already prices every input token
       at the highest of the input, cache read and cache write rates. */
    const metered = responseUsage(result.route, raw);
    return {
      message: {
        role: "assistant",
        content: choice.message.content ?? null,
        ...(choice.message.tool_calls?.length
          ? {
              tool_calls: choice.message.tool_calls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.function.name, arguments: c.function.arguments },
              })),
            }
          : {}),
      },
      finishReason: choice.finish_reason,
      usage,
      costUsd: result.priorCostUsd + metered.costUsd,
      served: result.route.catalogModel,
      deployment: result.deployment,
    };
  } catch (error) {
    throw new GatewayRequestError(
      error instanceof Error ? error.message : "The model response failed.",
      true,
      error,
      boundUsd,
    );
  } finally {
    await result.finished();
  }
}

export { GatewayRequestError, failedRequestCost } from "./request.ts";
export { velticText, type SpendScope, type VelticTextOptions } from "./tanstack.ts";
export { embed, EMBEDDING_DIMENSIONS, type EmbeddingOptions } from "./embeddings.ts";
export { checkProviderKey } from "./provider-keys.ts";
export { withGatewayKey, gatewayKey, missingGatewayKey, type GatewayCredential } from "./credentials.ts";

export {
  forward,
  requestBoundUsd,
  gatewayToken,
  readGatewayToken,
  ROUTES,
  GatewayBudgetError,
  reserveUsd,
  providerRoute,
  isKeyProvider,
  type KeyProvider,
  type ModelPrice,
  type MeteredUsage,
  type Route,
} from "./proxy.ts";

export {
  GatewayUnavailableError,
  gatewayDeploymentHealth,
  resetGatewayHealth,
  type GatewayProgress,
  type GatewayLog,
  type ResilienceOptions,
} from "./resilience.ts";
