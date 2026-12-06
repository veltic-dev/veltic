/* BYOK: explicit mappings to the installed pi-ai 1.1.0 catalog. Unsupported pairs
   remain unavailable; neither the runner nor the gateway substitutes another model. */
export type AgentProvider = "fireworks" | "anthropic" | "openai" | "google" | "openrouter";
export interface AgentModel {
  provider: AgentProvider;
  id: string;
  api: "anthropic-messages" | "openai-responses" | "openai-completions" | "google-generative-ai";
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    tiers?: { inputTokensAbove: number; input: number; output: number; cacheRead: number; cacheWrite: number }[];
  };
}

export const PI_AGENT_MODELS: Record<string, Record<string, AgentModel>> = {
  veltic: {
    "DeepSeek V4.1 Flash": {
      provider: "fireworks",
      id: "accounts/fireworks/models/deepseek-v4p1-flash",
      api: "anthropic-messages",
      cost: {
        input: 0.3,
        output: 1.2,
        cacheRead: 0.006,
        cacheWrite: 0,
      },
    },
    "MiniMax-M3": {
      provider: "fireworks",
      id: "accounts/fireworks/models/minimax-m3",
      api: "anthropic-messages",
      cost: {
        input: 0.3,
        output: 1.2,
        cacheRead: 0.06,
        cacheWrite: 0,
      },
    },
    "Qwen3.8 Max": {
      provider: "fireworks",
      id: "accounts/fireworks/models/qwen3p8-max",
      api: "anthropic-messages",
      cost: {
        input: 2,
        output: 6,
        cacheRead: 0.25,
        cacheWrite: 0,
      },
    },
    "GLM-5.3": {
      provider: "fireworks",
      id: "accounts/fireworks/models/glm-5p3",
      api: "openai-completions",
      cost: {
        input: 1.4,
        output: 4.4,
        cacheRead: 0.26,
        cacheWrite: 0,
      },
    },
    "GLM-5.3 Flash": {
      provider: "fireworks",
      id: "accounts/fireworks/models/glm-5p3-flash",
      api: "openai-completions",
      cost: {
        input: 0.15,
        output: 0.5,
        cacheRead: 0.03,
        cacheWrite: 0,
      },
    },
    "Kimi K3": {
      provider: "fireworks",
      id: "accounts/fireworks/models/kimi-k3",
      api: "openai-completions",
      cost: {
        input: 3,
        output: 15,
        cacheRead: 0.3,
        cacheWrite: 0,
      },
    },
  },
  anthropic: {
    "Claude Opus 5.5": {
      provider: "anthropic",
      id: "claude-opus-5-5",
      api: "anthropic-messages",
      cost: {
        input: 4,
        output: 20,
        cacheRead: 0.2,
        cacheWrite: 5,
      },
    },
    "Claude Sonnet 5.5": {
      provider: "anthropic",
      id: "claude-sonnet-5-5",
      api: "anthropic-messages",
      cost: {
        input: 2,
        output: 10,
        cacheRead: 0.2,
        cacheWrite: 2.5,
      },
    },
    "Claude Haiku 5.5": {
      provider: "anthropic",
      id: "claude-haiku-5-5",
      api: "anthropic-messages",
      cost: {
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
        cacheWrite: 0.125,
        tiers: [
          {
            inputTokensAbove: 100000,
            input: 0.5,
            output: 2.5,
            cacheRead: 0.05,
            cacheWrite: 0.625,
          },
        ],
      },
    },
    "Claude Fable 5.1": {
      provider: "anthropic",
      id: "claude-fable-5-1",
      api: "anthropic-messages",
      cost: {
        input: 10,
        output: 50,
        cacheRead: 0.25,
        cacheWrite: 12.5,
      },
    },
  },
  openai: {
    "GPT-6.1 Sol": {
      provider: "openai",
      id: "gpt-6.1-sol",
      api: "openai-responses",
      cost: {
        input: 2,
        output: 10,
        cacheRead: 0.1,
        cacheWrite: 2.5,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 4,
            output: 15,
            cacheRead: 0.2,
            cacheWrite: 5,
          },
        ],
      },
    },
    "GPT-6 Astra": {
      provider: "openai",
      id: "gpt-6-astra",
      api: "openai-responses",
      cost: {
        input: 10,
        output: 50,
        cacheRead: 1,
        cacheWrite: 12.5,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 20,
            output: 75,
            cacheRead: 2,
            cacheWrite: 25,
          },
        ],
      },
    },
    "GPT-6 Luna": {
      provider: "openai",
      id: "gpt-6-luna",
      api: "openai-responses",
      cost: {
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
        cacheWrite: 0.125,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 0.2,
            output: 0.75,
            cacheRead: 0.02,
            cacheWrite: 0.25,
          },
        ],
      },
    },
  },
  google: {
    "Gemini 3.1 Pro": {
      provider: "google",
      id: "gemini-3.1-pro-preview",
      api: "google-generative-ai",
      cost: {
        input: 2,
        output: 12,
        cacheRead: 0.2,
        cacheWrite: 0,
        tiers: [
          {
            inputTokensAbove: 200000,
            input: 4,
            output: 18,
            cacheRead: 0.4,
            cacheWrite: 0,
          },
        ],
      },
    },
    "Gemini 3.8 Flash": {
      provider: "google",
      id: "gemini-3.8-flash",
      api: "google-generative-ai",
      cost: {
        input: 0.75,
        output: 3.75,
        cacheRead: 0.075,
        cacheWrite: 0,
      },
    },
  },
  openrouter: {
    "Claude Opus 5.5": {
      provider: "openrouter",
      id: "anthropic/claude-opus-5.5",
      api: "anthropic-messages",
      cost: {
        input: 4,
        output: 20,
        cacheRead: 0.2,
        cacheWrite: 5,
      },
    },
    "Claude Sonnet 5.5": {
      provider: "openrouter",
      id: "anthropic/claude-sonnet-5.5",
      api: "anthropic-messages",
      cost: {
        input: 2,
        output: 10,
        cacheRead: 0.1,
        cacheWrite: 2.5,
      },
    },
    "Claude Haiku 5.5": {
      provider: "openrouter",
      id: "anthropic/claude-haiku-5.5",
      api: "anthropic-messages",
      cost: {
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
        cacheWrite: 0.125,
        tiers: [
          {
            inputTokensAbove: 100000,
            input: 0.5,
            output: 2.5,
            cacheRead: 0.05,
            cacheWrite: 0.625,
          },
        ],
      },
    },
    "Claude Fable 5.1": {
      provider: "openrouter",
      id: "anthropic/claude-fable-5.1",
      api: "anthropic-messages",
      cost: {
        input: 10,
        output: 50,
        cacheRead: 0.25,
        cacheWrite: 12.5,
      },
    },
    "GPT-6.1 Sol": {
      provider: "openrouter",
      id: "openai/gpt-6.1-sol",
      api: "openai-completions",
      cost: {
        input: 2,
        output: 10,
        cacheRead: 0.1,
        cacheWrite: 2.5,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 4,
            output: 15,
            cacheRead: 0.2,
            cacheWrite: 5,
          },
        ],
      },
    },
    "GPT-6 Astra": {
      provider: "openrouter",
      id: "openai/gpt-6-astra",
      api: "openai-completions",
      cost: {
        input: 10,
        output: 50,
        cacheRead: 1,
        cacheWrite: 12.5,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 20,
            output: 75,
            cacheRead: 2,
            cacheWrite: 25,
          },
        ],
      },
    },
    "GPT-6 Luna": {
      provider: "openrouter",
      id: "openai/gpt-6-luna",
      api: "openai-completions",
      cost: {
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
        cacheWrite: 0.125,
        tiers: [
          {
            inputTokensAbove: 272000,
            input: 0.2,
            output: 0.75,
            cacheRead: 0.02,
            cacheWrite: 0.25,
          },
        ],
      },
    },
    "Gemini 3.1 Pro": {
      provider: "openrouter",
      id: "google/gemini-3.1-pro-preview",
      api: "openai-completions",
      cost: {
        input: 2,
        output: 12,
        cacheRead: 0.2,
        cacheWrite: 0.375,
        tiers: [
          {
            inputTokensAbove: 200000,
            input: 4,
            output: 18,
            cacheRead: 0.4,
            cacheWrite: 0.375,
          },
        ],
      },
    },
    "Gemini 3.8 Flash": {
      provider: "openrouter",
      id: "google/gemini-3.8-flash",
      api: "openai-completions",
      cost: {
        input: 0.75,
        output: 3.75,
        cacheRead: 0.075,
        cacheWrite: 0.041667,
      },
    },
    "Grok 4.7": {
      provider: "openrouter",
      id: "x-ai/grok-4.7",
      api: "openai-completions",
      cost: {
        input: 2,
        output: 6,
        cacheRead: 0.5,
        cacheWrite: 0,
        tiers: [
          {
            inputTokensAbove: 200000,
            input: 4,
            output: 12,
            cacheRead: 1,
            cacheWrite: 0,
          },
        ],
      },
    },
    "DeepSeek V4 Pro": {
      provider: "openrouter",
      id: "deepseek/deepseek-v4-pro",
      api: "openai-completions",
      cost: {
        input: 0.2088,
        output: 0.4176,
        cacheRead: 0.0174,
        cacheWrite: 0,
      },
    },
    "DeepSeek V4.1 Flash": {
      provider: "openrouter",
      id: "deepseek/deepseek-v4.1-flash",
      api: "openai-completions",
      cost: {
        input: 0.3,
        output: 1.2,
        cacheRead: 0.006,
        cacheWrite: 0,
      },
    },
    "Kimi K3": {
      provider: "openrouter",
      id: "moonshotai/kimi-k3",
      api: "openai-completions",
      cost: {
        input: 0.5,
        output: 15,
        cacheRead: 0.45,
        cacheWrite: 0,
      },
    },
    "Qwen3.8 Max": {
      provider: "openrouter",
      id: "qwen/qwen3.8-max-0902",
      api: "openai-completions",
      cost: {
        input: 2,
        output: 6,
        cacheRead: 0.25,
        cacheWrite: 2.5,
      },
    },
    "GLM-5.3": {
      provider: "openrouter",
      id: "z-ai/glm-5.3",
      api: "openai-completions",
      cost: {
        input: 0.062,
        output: 3.39,
        cacheRead: 0.06,
        cacheWrite: 0,
      },
    },
    "GLM-5.3 Flash": {
      provider: "openrouter",
      id: "z-ai/glm-5.3-flash",
      api: "openai-completions",
      cost: {
        input: 0.15,
        output: 0.5,
        cacheRead: 0.03,
        cacheWrite: 0,
      },
    },
    "Mistral Medium 3.5": {
      provider: "openrouter",
      id: "mistralai/mistral-medium-3-5",
      api: "openai-completions",
      cost: {
        input: 1.5,
        output: 7.5,
        cacheRead: 0,
        cacheWrite: 0,
      },
    },
    "MiniMax-M3": {
      provider: "openrouter",
      id: "minimax/minimax-m3",
      api: "openai-completions",
      cost: {
        input: 0.3,
        output: 1.2,
        cacheRead: 0.06,
        cacheWrite: 0,
      },
    },
    "MiMo-V2.6 Flash": {
      provider: "openrouter",
      id: "xiaomi/mimo-v2.6-flash",
      api: "openai-completions",
      cost: {
        input: 0.14,
        output: 0.28,
        cacheRead: 0.0028,
        cacheWrite: 0,
      },
    },
  },
};

export const agentModel = (source: string, model: string): AgentModel | undefined => PI_AGENT_MODELS[source]?.[model];
