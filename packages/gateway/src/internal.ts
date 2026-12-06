import { createHash } from "node:crypto";
import { internalModel, type InternalModelProvider } from "@veltic/shared";
import { fromAnthropicStream, toAnthropicRequest } from "./anthropic-bridge.ts";
import type { GatewayCredential } from "./credentials.ts";
import { providerRoute, ROUTES, type Route } from "./proxy.ts";

/* Where one of Veltic's own calls goes: the configured provider's fast model, in that
   provider's wire format. Callers build a Chat Completions body. */
export interface InternalTarget {
  provider: InternalModelProvider;
  route: Route;
  path: string;
  body: Record<string, unknown>;
  /* Translates a successful response back to Chat Completions. */
  translate?: (streamed: boolean) => TransformStream<Uint8Array, Uint8Array>;
}

const ANTHROPIC_VERSION = "2023-06-01";
const without = (body: Record<string, unknown>, names: string[]) =>
  Object.fromEntries(Object.entries(body).filter(([name]) => !names.includes(name)));

export function internalTarget(
  credential: GatewayCredential | undefined,
  body: Record<string, unknown>,
  options: { modelOverride?: string } = {},
): InternalTarget {
  const provider = credential?.provider ?? "fireworks";
  const healthScope = credential ? createHash("sha256").update(credential.key).digest("hex").slice(0, 16) : undefined;
  const scoped = (route: Route): Route => (healthScope ? { ...route, healthScope } : route);
  if (provider === "fireworks") {
    const override = options.modelOverride;
    return {
      provider,
      route: scoped({ ...ROUTES.fireworks!, ...(override ? { model: override, deployments: [override] } : {}) }),
      path: "/v1/chat/completions",
      body,
    };
  }
  const model = internalModel(provider);
  const route = scoped(providerRoute(provider, model.name, model.id, model.cost));
  if (provider === "anthropic")
    return {
      provider,
      route,
      path: "/v1/messages",
      // Haiku runs without thinking here, so tool loops carry no thinking blocks to preserve.
      // Automatic caching lets tool loops and repeated system prompts read their prefix.
      body: toAnthropicRequest(body, { thinking: "disabled", cache: true }),
      translate: (streamed) => fromAnthropicStream(model.id, streamed),
    };
  const rest = without(body, ["reasoning_effort", ...(provider === "openai" ? ["temperature", "max_tokens"] : [])]);
  return {
    provider,
    route,
    path: "/v1/chat/completions",
    body:
      provider === "openai"
        ? // OpenAI reasoning models take max_completion_tokens and only their default temperature.
          { ...rest, ...(body.max_tokens !== undefined ? { max_completion_tokens: body.max_tokens } : {}) }
        : // The same OpenRouter routing rules as workspace agents: no retention, no other model.
          { ...rest, provider: { data_collection: "deny", zdr: true, allow_fallbacks: false } },
  };
}

export function internalHeaders(provider: InternalModelProvider, key: string): Record<string, string> {
  return provider === "anthropic"
    ? { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" }
    : { authorization: `Bearer ${key}`, "content-type": "application/json" };
}
export const passThroughHeaders = (provider: InternalModelProvider) =>
  provider === "anthropic"
    ? { "content-type": "application/json", "anthropic-version": ANTHROPIC_VERSION }
    : { "content-type": "application/json" };
