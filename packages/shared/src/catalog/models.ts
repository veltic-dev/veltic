/* Every model an agent can use and the three ways to reach one: a subscription through the
   company’s own coding tool, Veltic AI through the metered gateway, or the developer’s own API
   key. Generated from mockups-mvp/models.js (researched 2026-10-09); nothing here contacts a
   provider. price is list dollars per million input and output tokens on Veltic AI. */
export type SourceKind = "tool" | "managed" | "api";
export interface Company {
  name: string;
  mark?: string;
  hue?: number;
}
export interface Model {
  id: string;
  tier: "frontier" | "deep" | "balanced" | "fast";
  lab: string;
  note: string;
  long?: boolean;
  price?: number[];
  veltic?: boolean;
}
export interface Source {
  name: string;
  kind: SourceKind;
  company: string;
  models: string[];
  billing: string;
  detail: string;
  plan?: string;
  tier?: string;
  tool?: string;
  sample?: string;
  /* false: the company hasn’t confirmed its plan may run on a hosted platform, so it runs
     only on compute the developer controls. */
  hosted?: boolean;
}

export const COMPANIES: Record<string, Company> = {
  veltic: {
    name: "Veltic",
  },
  anthropic: {
    name: "Anthropic",
    mark: "A",
    hue: 28,
  },
  openai: {
    name: "OpenAI",
    mark: "O",
    hue: 158,
  },
  google: {
    name: "Google",
    mark: "G",
    hue: 214,
  },
  xai: {
    name: "xAI",
    mark: "X",
  },
  meta: {
    name: "Meta",
    mark: "M",
    hue: 214,
  },
  github: {
    name: "GitHub",
    mark: "GH",
    hue: 262,
  },
  cursor: {
    name: "Cursor",
    mark: "C",
  },
  amazon: {
    name: "Amazon",
    mark: "Ki",
    hue: 36,
  },
  deepseek: {
    name: "DeepSeek",
    mark: "D",
    hue: 222,
  },
  moonshot: {
    name: "Moonshot AI",
    mark: "K",
    hue: 238,
  },
  alibaba: {
    name: "Alibaba",
    mark: "Q",
    hue: 276,
  },
  zai: {
    name: "Z.ai",
    mark: "Z",
    hue: 188,
  },
  mistral: {
    name: "Mistral",
    mark: "M",
    hue: 16,
  },
  minimax: {
    name: "MiniMax",
    mark: "MM",
    hue: 330,
  },
  xiaomi: {
    name: "Xiaomi",
    mark: "Mi",
    hue: 22,
  },
  openrouter: {
    name: "OpenRouter",
    mark: "OR",
    hue: 232,
  },
};

export const MODELS: Model[] = [
  {
    id: "Claude Opus 5.5",
    tier: "deep",
    long: true,
    lab: "anthropic",
    note: "Strong default for long agentic work",
    price: [4, 20],
  },
  {
    id: "Claude Sonnet 5.5",
    tier: "balanced",
    long: true,
    lab: "anthropic",
    note: "Fast, strong everyday coder",
    price: [2, 10],
  },
  {
    id: "Claude Haiku 5.5",
    tier: "fast",
    lab: "anthropic",
    note: "Quick, low-cost edits",
    price: [0.1, 0.5],
  },
  {
    id: "Claude Fable 5.1",
    tier: "frontier",
    long: true,
    lab: "anthropic",
    note: "Hardest reasoning, long-horizon runs",
    price: [10, 50],
  },
  {
    id: "GPT-6.1 Sol",
    tier: "deep",
    long: true,
    lab: "openai",
    note: "Codex’s pick for complex agentic coding",
    price: [2, 10],
  },
  {
    id: "GPT-6 Astra",
    tier: "frontier",
    long: true,
    lab: "openai",
    note: "OpenAI’s flagship for the hardest problems",
    price: [10, 50],
  },
  {
    id: "GPT-6 Luna",
    tier: "fast",
    long: true,
    lab: "openai",
    note: "Cheap, focused, high volume",
    price: [0.1, 0.5],
  },
  {
    id: "Gemini 3.1 Pro",
    tier: "deep",
    long: true,
    lab: "google",
    note: "Google’s newest Pro, in preview",
    price: [2, 12],
  },
  {
    id: "Gemini 3.8 Flash",
    tier: "fast",
    long: true,
    lab: "google",
    note: "Long tasks at Flash cost",
    price: [0.75, 3.75],
  },
  {
    id: "Grok 4.7",
    tier: "balanced",
    lab: "xai",
    note: "xAI’s flagship, Grok Build’s default",
    price: [2, 6],
  },
  {
    id: "Grok Build 0.1",
    tier: "fast",
    lab: "xai",
    note: "Fast, cheap agentic coding",
    price: [1, 2],
  },
  {
    id: "muse-wonder-full-1.0",
    tier: "balanced",
    lab: "meta",
    note: "Meta’s coding model for Muse Code",
    veltic: false,
  },
  {
    id: "DeepSeek V4 Pro",
    tier: "deep",
    long: true,
    lab: "deepseek",
    note: "Open weights, hard repository tasks",
    price: [1.32, 3.96],
  },
  {
    id: "DeepSeek V4.1 Flash",
    tier: "fast",
    long: true,
    lab: "deepseek",
    note: "Most-used coding model, very cheap",
    price: [0.3, 1.2],
  },
  {
    id: "Kimi K3",
    tier: "deep",
    long: true,
    lab: "moonshot",
    note: "Frontier open weights, long runs",
    price: [3, 15],
  },
  {
    id: "Qwen3.8 Max",
    tier: "balanced",
    long: true,
    lab: "alibaba",
    note: "Alibaba’s flagship coder",
    price: [2, 6],
  },
  {
    id: "GLM-5.3",
    tier: "balanced",
    long: true,
    lab: "zai",
    note: "Open weights, long agentic runs",
    price: [1.4, 4.4],
  },
  {
    id: "GLM-5.3 Flash",
    tier: "fast",
    long: true,
    lab: "zai",
    note: "Fast and very cheap",
    price: [0.15, 0.5],
  },
  {
    id: "Mistral Medium 3.5",
    tier: "balanced",
    lab: "mistral",
    note: "Mistral’s agentic coder",
    price: [1.5, 7.5],
  },
  {
    id: "MiniMax-M3",
    tier: "balanced",
    long: true,
    lab: "minimax",
    note: "Multimodal, long-horizon agents",
    price: [0.3, 1.2],
  },
  {
    id: "MiMo-V2.6 Flash",
    tier: "fast",
    long: true,
    lab: "xiaomi",
    note: "Ultra-cheap, high volume",
    price: [0.14, 0.28],
  },
  {
    id: "Cursor Composer",
    tier: "balanced",
    lab: "cursor",
    note: "Cursor’s own model",
    veltic: false,
  },
  {
    id: "Grok 4.7 Fast",
    tier: "fast",
    lab: "xai",
    note: "Plan-only fast Grok",
    veltic: false,
  },
];

export const VELTIC_MODELS = MODELS.filter((m) => m.veltic !== false).map((m) => m.id);

/* Model resilience: only deployments the managed gateway can serve are backup choices. */
export const FIREWORKS_BACKUP_MODELS = [
  { id: "GLM-5.3 Flash", deployment: "accounts/fireworks/models/glm-5p3-flash" },
  { id: "Qwen3.8 Max", deployment: "accounts/fireworks/models/qwen3p8-max" },
  { id: "Kimi K3", deployment: "accounts/fireworks/models/kimi-k3" },
].map((entry) => {
  const price = MODELS.find((model) => model.id === entry.id)!.price!;
  return { ...entry, price: [price[0]!, price[1]!] as readonly [number, number] };
});

/* Names used before the 2026-10-09 catalog, so saved agents and defaults keep working. */
export const RENAMED_MODELS: Record<string, string> = {
  "Claude Sonnet": "Claude Sonnet 5.5",
  "Claude Opus": "Claude Opus 5.5",
  "Claude Haiku": "Claude Haiku 5.5",
  "GPT-5.6 Luna": "GPT-6 Luna",
  "Gemini 3 Pro": "Gemini 3.1 Pro",
  "Gemini 3 Flash": "Gemini 3.8 Flash",
  "DeepSeek 4.1 Flash": "DeepSeek V4.1 Flash",
  "Qwen 4 Coder": "Qwen3.8 Max",
  "GLM-5": "GLM-5.3",
  "Devstral 2": "Mistral Medium 3.5",
  "Grok Code Fast": "Grok Build 0.1",
};

export const SOURCES: Record<string, Source> = {
  veltic: {
    name: "Veltic AI",
    kind: "managed",
    company: "veltic",
    models: [
      "Claude Opus 5.5",
      "Claude Sonnet 5.5",
      "Claude Haiku 5.5",
      "Claude Fable 5.1",
      "GPT-6.1 Sol",
      "GPT-6 Astra",
      "GPT-6 Luna",
      "Gemini 3.1 Pro",
      "Gemini 3.8 Flash",
      "Grok 4.7",
      "Grok Build 0.1",
      "DeepSeek V4 Pro",
      "DeepSeek V4.1 Flash",
      "Kimi K3",
      "Qwen3.8 Max",
      "GLM-5.3",
      "GLM-5.3 Flash",
      "Mistral Medium 3.5",
      "MiniMax-M3",
      "MiMo-V2.6 Flash",
    ],
    billing: "Veltic-billed API usage",
    detail: "Every major lab through Veltic’s metered gateway, on one bill. Counts toward each agent’s spending limit.",
  },
  claude: {
    name: "Claude Code",
    kind: "tool",
    company: "anthropic",
    plan: "Claude",
    tier: "Pro or Max",
    tool: "Claude Code",
    models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.1"],
    billing: "Your Claude subscription",
    detail:
      "Unmodified Claude Code, signed in through Anthropic’s own flow, which Anthropic permits on hosted platforms. Your plan’s limits apply; Fable needs Max.",
  },
  codex: {
    name: "Codex",
    kind: "tool",
    company: "openai",
    plan: "ChatGPT",
    tier: "Plus, Pro or Business",
    tool: "Codex",
    models: ["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Luna"],
    billing: "Your ChatGPT subscription",
    detail: "Official Codex with Sign in with ChatGPT. Your plan’s limits and the weekly cap you set for Veltic apply.",
  },
  copilot: {
    name: "GitHub Copilot",
    kind: "tool",
    company: "github",
    plan: "GitHub Copilot",
    tier: "Pro, Pro+ or Business",
    tool: "Copilot CLI",
    models: ["Claude Sonnet 5.5", "Claude Opus 5.5", "GPT-6.1 Sol", "Gemini 3.1 Pro"],
    billing: "Your Copilot subscription",
    detail:
      "Copilot CLI with your own GitHub sign-in. Models draw on your plan’s AI credits. Separate from repository sync.",
  },
  cursor: {
    name: "Cursor",
    kind: "tool",
    company: "cursor",
    plan: "Cursor",
    tier: "Pro, Pro+ or Ultra",
    tool: "Cursor CLI",
    models: ["Cursor Composer", "Claude Sonnet 5.5", "GPT-6.1 Sol", "Grok 4.7 Fast"],
    billing: "Your Cursor subscription",
    detail: "Cursor CLI with your own Cursor key, billed to your plan. Cursor permits its agent inside other products.",
  },
  grok: {
    name: "Grok Build",
    kind: "tool",
    company: "xai",
    plan: "SuperGrok",
    tier: "SuperGrok or X Premium+",
    tool: "Grok Build",
    models: ["Grok 4.7", "Grok 4.7 Fast", "Grok Build 0.1"],
    billing: "Your SuperGrok subscription",
    detail:
      "xAI’s official Grok Build CLI with your own sign-in. Chat, Build and API use share your plan’s weekly pool.",
    hosted: false,
  },
  muse: {
    name: "Muse Code",
    kind: "tool",
    company: "meta",
    plan: "Muse Code",
    tool: "Muse Code",
    models: ["muse-wonder-full-1.0"],
    billing: "Your Meta account",
    detail: "Meta’s official Muse Code CLI with your own Meta sign-in. Authentication stays in the workspace.",
    hosted: false,
  },
  antigravity: {
    name: "Antigravity CLI",
    kind: "tool",
    company: "google",
    plan: "Google AI",
    tier: "Pro or Ultra",
    tool: "Antigravity CLI",
    models: ["Gemini 3.1 Pro", "Gemini 3.8 Flash"],
    billing: "Your Google AI subscription",
    detail:
      "Google’s Antigravity CLI with your own Google sign-in. Google forbids reusing that sign-in in other tools.",
    hosted: false,
  },
  mistral: {
    name: "Mistral Vibe",
    kind: "tool",
    company: "mistral",
    plan: "Mistral Vibe",
    tier: "Pro or Team",
    tool: "Vibe CLI",
    models: ["Mistral Medium 3.5"],
    billing: "Your Mistral Vibe subscription",
    detail: "Mistral’s Vibe CLI with your own Mistral sign-in.",
    hosted: false,
  },
  kiro: {
    name: "Kiro",
    kind: "tool",
    company: "amazon",
    plan: "Kiro",
    tier: "Pro, Pro+ or Power",
    tool: "Kiro CLI",
    models: ["Claude Sonnet 5.5"],
    billing: "Your Kiro subscription",
    detail: "Amazon’s official Kiro CLI with your Kiro key, billed to your plan.",
    hosted: false,
  },
  anthropic: {
    name: "Anthropic API key",
    kind: "api",
    company: "anthropic",
    models: ["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5", "Claude Fable 5.1"],
    billing: "Your Anthropic API account",
    detail: "Bring your own key for a custom API agent. A Claude subscription is not an API key.",
    sample: "sk-ant-sample-veltic-demo",
  },
  openai: {
    name: "OpenAI API key",
    kind: "api",
    company: "openai",
    models: ["GPT-6.1 Sol", "GPT-6 Astra", "GPT-6 Luna"],
    billing: "Your OpenAI API account",
    detail: "Bring your own key. API billing is separate from a ChatGPT subscription.",
    sample: "sk-proj-sample-veltic-demo",
  },
  google: {
    name: "Google AI API key",
    kind: "api",
    company: "google",
    models: ["Gemini 3.1 Pro", "Gemini 3.8 Flash"],
    billing: "Your Google AI Studio account",
    detail: "A Gemini API key from Google AI Studio. Separate from a Google AI subscription.",
    sample: "AIza-sample-veltic-demo",
  },
  xai: {
    name: "xAI API key",
    kind: "api",
    company: "xai",
    models: ["Grok 4.7", "Grok Build 0.1"],
    billing: "Your xAI API account",
    detail: "An xAI API key. Separate from a SuperGrok subscription.",
    sample: "xai-sample-veltic-demo",
  },
  openrouter: {
    name: "OpenRouter key",
    kind: "api",
    company: "openrouter",
    models: [
      "Claude Opus 5.5",
      "Claude Sonnet 5.5",
      "Claude Haiku 5.5",
      "Claude Fable 5.1",
      "GPT-6.1 Sol",
      "GPT-6 Astra",
      "GPT-6 Luna",
      "Gemini 3.1 Pro",
      "Gemini 3.8 Flash",
      "Grok 4.7",
      "Grok Build 0.1",
      "DeepSeek V4 Pro",
      "DeepSeek V4.1 Flash",
      "Kimi K3",
      "Qwen3.8 Max",
      "GLM-5.3",
      "GLM-5.3 Flash",
      "Mistral Medium 3.5",
      "MiniMax-M3",
      "MiMo-V2.6 Flash",
    ],
    billing: "Your OpenRouter account",
    detail: "One key for models from every major lab. OpenRouter bills you at its rates.",
    sample: "sk-or-sample-veltic-demo",
  },
};

/* Sources earlier demos offered: readable for saved agents, never listed or available. */
export const RETIRED_SOURCES: Record<string, string[]> = {
  deepseek: [
    "DeepSeek API",
    "DeepSeek API is no longer offered as an agent source. Use its models through Veltic AI or an OpenRouter key.",
  ],
  gemini: [
    "Gemini CLI",
    "Gemini CLI no longer serves Google AI plans. Connect Antigravity CLI, or use Gemini through Veltic AI or your own key.",
  ],
  kimi: [
    "Kimi CLI",
    "Kimi’s coding plans allow only interactive use, so agents can’t run on them. Use Kimi K3 through Veltic AI or an OpenRouter key.",
  ],
};

/* Coding plans whose terms allow only interactive use; their models stay on Veltic AI and keys. */
export const INTERACTIVE_ONLY = ["Kimi", "Z.ai", "MiniMax", "Qwen"];

export const SOURCE_KINDS: Record<SourceKind, string[]> = {
  tool: ["Subscriptions", "Members’ own coding plans. Each company bills them."],
  managed: ["Veltic AI", "Metered through Veltic and billed to the organization."],
  api: ["API keys", "Members’ own provider accounts, through Veltic’s gateway."],
};

export const modelInfo = (id: string): Model =>
  MODELS.find((m) => m.id === id) ?? { id, tier: "balanced", lab: "", note: "" };
