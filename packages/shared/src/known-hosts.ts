export type KnownHostCategory = "telemetry" | "update check" | "package registry" | "model provider" | "source hosting";
export interface KnownHost {
  label: string;
  category: KnownHostCategory;
  safeToKeepBlocked: boolean;
}

export const KNOWN_HOSTS: Readonly<Record<string, KnownHost>> = {
  "sparrow.cloudflare.com": { label: "Wrangler telemetry", category: "telemetry", safeToKeepBlocked: true },
  "workers.cloudflare.com": { label: "Wrangler update check", category: "update check", safeToKeepBlocked: true },
  "telemetry.nextjs.org": { label: "Next.js telemetry", category: "telemetry", safeToKeepBlocked: true },
  "telemetry.astro.build": { label: "Astro telemetry", category: "telemetry", safeToKeepBlocked: true },
  "registry.npmjs.org": { label: "npm package registry", category: "package registry", safeToKeepBlocked: false },
  "registry.yarnpkg.com": { label: "Yarn package registry", category: "package registry", safeToKeepBlocked: false },
  "pypi.org": { label: "Python package registry", category: "package registry", safeToKeepBlocked: false },
  "files.pythonhosted.org": { label: "Python package downloads", category: "package registry", safeToKeepBlocked: false },
  "api.openai.com": { label: "OpenAI API", category: "model provider", safeToKeepBlocked: false },
  "api.anthropic.com": { label: "Anthropic API", category: "model provider", safeToKeepBlocked: false },
  "api.fireworks.ai": { label: "Fireworks API", category: "model provider", safeToKeepBlocked: false },
  "api.x.ai": { label: "xAI API", category: "model provider", safeToKeepBlocked: false },
  "github.com": { label: "GitHub", category: "source hosting", safeToKeepBlocked: false },
  "api.github.com": { label: "GitHub API", category: "source hosting", safeToKeepBlocked: false },
};

export function classifyKnownHost(host: string): KnownHost | null {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  return Object.hasOwn(KNOWN_HOSTS, normalized) ? { ...KNOWN_HOSTS[normalized]! } : null;
}
