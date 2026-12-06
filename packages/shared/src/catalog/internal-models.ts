import { agentModel, type AgentModel } from "./agent-models.ts";

/* The model behind Ask, Desks and other calls Veltic's own agents make outside a workspace.
   It follows the keys the organization configured; every call passes through the metered
   gateway (invariant 6). Fireworks keeps Veltic AI's model; the others use the provider's
   fast tier. Each entry maps to a priced agent model, so metering always has a rate. */
export const INTERNAL_MODEL_PROVIDERS = ["fireworks", "anthropic", "openai", "openrouter"] as const;
export type InternalModelProvider = (typeof INTERNAL_MODEL_PROVIDERS)[number];
export const INTERNAL_MODELS: Record<InternalModelProvider, { source: string; model: string }> = {
  fireworks: { source: "veltic", model: "DeepSeek V4.1 Flash" },
  anthropic: { source: "anthropic", model: "Claude Haiku 5.5" },
  openai: { source: "openai", model: "GPT-6 Luna" },
  openrouter: { source: "openrouter", model: "DeepSeek V4.1 Flash" },
};
export const isInternalModelProvider = (provider: string): provider is InternalModelProvider =>
  (INTERNAL_MODEL_PROVIDERS as readonly string[]).includes(provider);
export function internalModel(provider: InternalModelProvider): AgentModel & { name: string } {
  const { source, model } = INTERNAL_MODELS[provider];
  return { ...agentModel(source, model)!, name: model };
}

/* Which provider serves Veltic's own calls: a Fireworks key (or the operator's managed
   Fireworks key) first, as before; otherwise the first other configured provider. Google
   keys run workspace agents only. */
export function internalModelProvider(available: readonly string[], managed: boolean): InternalModelProvider | null {
  if (managed || available.includes("fireworks")) return "fireworks";
  return INTERNAL_MODEL_PROVIDERS.find((provider) => available.includes(provider)) ?? null;
}

/* Starting models when a member has not saved a default and the organization default
   cannot run with the configured keys. */
export const SOURCE_DEFAULT_MODELS: Record<string, string> = {
  veltic: "DeepSeek V4.1 Flash",
  anthropic: "Claude Sonnet 5.5",
  claude: "Claude Sonnet 5.5",
  openai: "GPT-6.1 Sol",
  codex: "GPT-6.1 Sol",
  openrouter: "DeepSeek V4.1 Flash",
  google: "Gemini 3.1 Pro",
};

export const MISSING_INTERNAL_MODEL =
  "Ask and Desks need a model API key. Official coding CLIs such as Claude Code and Codex sign in inside each agent's workspace, so Veltic cannot use them for Ask or Desks. Add an Anthropic, OpenAI, OpenRouter or Fireworks key in Organization → Models or Personal → API keys.";
