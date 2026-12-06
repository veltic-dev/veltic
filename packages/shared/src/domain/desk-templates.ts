import { deskDefinition, type DeskDefinition } from "./desks.ts";
import type { ProductAgentSettings } from "./product.ts";
const make = (
  template: string,
  engine: DeskDefinition["engine"],
  instructions: string,
  tools: DeskDefinition["tools"],
  patch: Record<string, unknown> = {},
) =>
  deskDefinition.parse({
    template,
    engine,
    instructions,
    tools,
    coverage: {},
    ...patch,
    settings: { perRun: 0.5, ...(patch.settings as Record<string, unknown> | undefined) },
  });
export const DESK_TEMPLATES = [
  {
    id: "market",
    name: "Market desk",
    scopes: ["personal", "project", "organization"] as const,
    definition: make(
      "market",
      "research",
      "Find verified unmet needs and product opportunities. Explain the product-specific gap with exact public evidence. Avoid existing board work and remembered findings.",
      ["web_search", "hn_search", "github_public", "code_read", "board_read"],
      { settings: { cadence: "daily", time: "07:00" } },
    ),
  },
  {
    id: "growth",
    name: "Growth desk",
    scopes: ["personal", "project", "organization"] as const,
    definition: make(
      "growth",
      "research",
      "Find current marketing trends, launches, useful angles and concrete post ideas for each product. Cite exact evidence and explain why an angle fits this product.",
      ["web_search", "hn_search", "fetch"],
      { settings: { cadence: "weekly", dayOfWeek: 1, time: "08:00" }, routing: { to: "brief" } },
    ),
  },
  {
    id: "security",
    name: "Security desk",
    scopes: ["personal", "project", "organization"] as const,
    definition: make(
      "security",
      "security",
      "Explain only deterministic dependency advisories, supply-chain warnings and redacted secret locations. Propose concrete fixed-version upgrades when available. Never invent a finding.",
      ["code_read", "board_read"],
      {
        settings: { cadence: "daily", time: "06:00" },
        triggers: ["schedule", "lockfile_change"],
        routing: { to: "suggestions", rules: [{ when: { severityAtLeast: "p1", engine: "security" }, to: "tasks" }] },
      },
    ),
  },
  {
    id: "competitors",
    name: "Competitor Watch",
    scopes: ["personal", "project", "organization"] as const,
    definition: make(
      "competitors",
      "research",
      "Watch listed competitor pages for material changes since the last run. Verify exact quotes and explain the gap against the published product. The first visit establishes a baseline.",
      ["fetch", "code_read", "board_read"],
      { settings: { cadence: "daily", time: "07:00" } },
    ),
  },
  {
    id: "walkthrough",
    name: "Preview Walkthrough",
    scopes: ["project"] as const,
    definition: make(
      "walkthrough",
      "walkthrough",
      "Walk through the published app's main journeys on phone and desktop, with keyboard and accessibility checks. Report verified broken or confusing behavior with screenshots.",
      ["code_read", "board_read"],
      { settings: { cadence: "weekly", dayOfWeek: 1, time: "09:00" }, triggers: ["schedule", "release_tag"] },
    ),
  },
  {
    id: "overnight",
    name: "Overnight digest",
    scopes: ["personal"] as const,
    definition: make(
      "overnight",
      "digest",
      "Summarize my own agents' runs, waits and spend since yesterday. Include decisions that need me. Never read another developer's activity.",
      ["private_activity"],
      { settings: { cadence: "daily", time: "07:00" }, routing: { to: "brief" } },
    ),
  },
  {
    id: "custom",
    name: "Custom",
    scopes: ["personal", "project", "organization"] as const,
    definition: make("custom", "research", "Write what this desk should watch for.", [], { triggers: [] }),
  },
];
export function legacyDefinition(
  kind: "walkthrough" | "market" | "competitors",
  settings: ProductAgentSettings,
  projectId: string,
): DeskDefinition {
  const template = DESK_TEMPLATES.find((t) => t.id === kind)!;
  return deskDefinition.parse({
    ...template.definition,
    settings,
    legacyKind: kind,
    coverage: { projectIds: [projectId] },
    sources: { queries: settings.marketTopics, urls: settings.competitorUrls },
    triggers: settings.onRelease ? ["schedule", "release_tag"] : ["schedule"],
  });
}
