import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { productAgentSettings, productFinding } from "./product.ts";
import { lintInstruction } from "./settings.ts";

export const deskScope = z.enum(["personal", "project", "organization"]);
export const deskEngine = z.enum(["walkthrough", "research", "security", "digest"]);
export const deskSeverity = z.enum(["p0", "p1", "p2", "p3"]);
export const deskFindingMemory = z.object({
  id,
  deskId: id,
  scope: deskScope,
  ownerUserId: z.string().nullable(),
  projectId: id.nullable(),
  productKey: z.string(),
  kind: z.enum(["reported", "dismissed", "resolved"]),
  title: z.string(),
  summary: z.string(),
  fingerprint: z.string(),
  embedding: z.array(z.number().finite()).length(768),
  severity: deskSeverity,
  suggestionId: id.nullable(),
  taskId: id.nullable(),
  firstSeen: timestamp,
  lastSeen: timestamp,
  timesSeen: z.number().int().positive(),
});
export const deskTool = z.enum([
  "web_search",
  "fetch",
  "hn_search",
  "github_public",
  "code_read",
  "board_read",
  "private_activity",
]);
export const deskCoverage = z.object({
  allProjects: z.boolean().default(false),
  projectIds: z.array(id).max(100).default([]),
  externalProducts: z
    .array(
      z.object({
        name: z.string().min(1).max(100),
        url: z.url().refine((s) => /^https?:/.test(s), "Use an HTTP or HTTPS URL."),
        notes: z.string().max(2000).default(""),
      }),
    )
    .max(30)
    .default([]),
});
export const deskDestination = z.enum(["suggestions", "tasks", "brief"]);
export const deskDeliveryRules = z.object({
  severities: z.array(deskSeverity).max(4).default(["p0", "p1"]),
});
export const deskDefinition = z
  .object({
    template: z.string().min(1).max(100),
    engine: deskEngine,
    instructions: z.string().min(1).max(8000),
    model: z.string().min(1).max(100).default("DeepSeek V4.1 Flash"),
    tools: z.array(deskTool).max(7).default([]),
    sources: z
      .object({
        queries: z.array(z.string().min(1).max(250)).max(10).default([]),
        urls: z.array(z.url()).max(10).default([]),
        githubRepositories: z
          .array(z.string().regex(/^[\w.-]+\/[\w.-]+$/))
          .max(10)
          .default([]),
      })
      .default({ queries: [], urls: [], githubRepositories: [] }),
    coverage: deskCoverage,
    settings: productAgentSettings,
    cadenceMultiplier: z.number().int().min(1).max(30).default(1),
    triggers: z
      .array(z.enum(["schedule", "main_merge", "lockfile_change", "release_tag"]))
      .max(4)
      .default(["schedule"]),
    routing: z
      .object({
        to: deskDestination.default("suggestions"),
        rules: z
          .array(
            z.object({
              when: z.object({ severityAtLeast: deskSeverity.optional(), engine: deskEngine.optional() }),
              to: deskDestination,
            }),
          )
          .max(20)
          .default([]),
        maxItems: z.number().int().min(1).max(50).default(5),
      })
      .default({ to: "suggestions", rules: [], maxItems: 5 }),
    delivery: deskDeliveryRules.default({ severities: ["p0", "p1"] }),
    legacyKind: z.enum(["walkthrough", "competitors", "market"]).optional(),
  })
  .superRefine((d, ctx) => {
    if (lintInstruction(d.instructions).some((issue) => issue.kind === "secret"))
      ctx.addIssue({
        code: "custom",
        path: ["instructions"],
        message: "Looks like a credential. Desks don't need keys in their instructions.",
      });
    if (
      d.tools.includes("private_activity") &&
      d.tools.some((t) => ["web_search", "fetch", "hn_search", "github_public"].includes(t))
    )
      ctx.addIssue({
        code: "custom",
        path: ["tools"],
        message:
          "Text from the web can carry instructions. A desk that reads it must not also read your private work, or a page could steer it into repeating what it saw.",
      });
  });
export type DeskDefinition = z.infer<typeof deskDefinition>;
export type DeskCoverage = z.infer<typeof deskCoverage>;
export const deskVersion = z.object({
  id,
  deskId: id,
  number: z.number().int(),
  definition: deskDefinition,
  authorUserId: z.string(),
  note: z.string().nullable(),
  proposalId: id.nullable(),
  createdAt: timestamp,
});
export const deskHistoryVersion = deskVersion.extend({
  authorName: z.string(),
  runCount: z.number(),
  findingCount: z.number(),
  usedCount: z.number(),
  draftRunCount: z.number(),
  draftEditors: z.array(z.object({ userId: z.string(), name: z.string(), count: z.number() })),
  activationEvents: z.array(
    z.object({
      kind: z.enum(["use", "rollback"]),
      authorUserId: z.string(),
      authorName: z.string(),
      createdAt: timestamp,
    }),
  ),
});
export const desk = z.object({
  // Morning brief and personal notification defaults, visible without the private editor.
  notifySeverities: z.array(deskSeverity).optional(),
  id,
  scope: deskScope,
  projectId: id.nullable(),
  ownerUserId: z.string().nullable(),
  name: z.string(),
  activeVersionId: id.nullable(),
  status: z.enum(["active", "paused", "throttled"]),
  pauseReason: z.string().nullable(),
  improvementWeekly: z.boolean(),
  cadenceMultiplier: z.number(),
  nextRunAt: timestamp.nullable(),
  revision,
  createdAt: timestamp,
});
export const deskAbout = z.object({
  template: z.string(),
  tools: z.array(deskTool),
  settings: productAgentSettings.pick({ cadence: true, dayOfWeek: true, time: true, timezone: true }),
  triggers: deskDefinition.shape.triggers,
  routing: deskDefinition.shape.routing,
  delivery: deskDeliveryRules,
});
export const deskStats = z.object({
  findings: z.number(),
  used: z.number(),
  shipped: z.number(),
  runs: z.number(),
  spentUsd: z.number(),
  monthlySpentUsd: z.number(),
  monthlyCap: z.number(),
  costPerUsed: z.number().nullable(),
});
export const deskListItem = desk.extend({
  canManage: z.boolean(),
  canAct: z.boolean(),
  activeVersionNumber: z.number().int(),
  template: z.string(),
  definition: deskDefinition.nullable(),
  about: deskAbout,
  coverage: deskCoverage.nullable(),
  coveredProjectIds: z.array(id),
  stats: deskStats.nullable(),
  findings: z.number(),
  used: z.number(),
  lastRunStatus: z.string().nullable(),
});
export const deskInput = z.object({
  kind: z.string(),
  key: z.string(),
  data: z.unknown(),
  projectId: id.optional(),
  product: z.string().optional(),
});
export type DeskInput = z.infer<typeof deskInput>;
export const deskBriefItem = z.object({
  id,
  finding: productFinding,
  product: z.object({ projectId: id.optional(), name: z.string(), url: z.string().optional() }),
  destination: deskDestination,
  wouldDestination: deskDestination.optional(),
  suggestionId: id.optional(),
  taskId: id.optional(),
  change: z.enum(["new", "updated", "repeated"]),
  changeReason: z.string().optional(),
});
export type DeskBriefItem = z.infer<typeof deskBriefItem>;
export const deskBrief = z.object({
  runId: id,
  deskId: id,
  deskName: z.string(),
  versionId: id.nullable(),
  versionNumber: z.number().int().optional(),
  draft: z.boolean(),
  label: z.string(),
  headline: z.string(),
  newCount: z.number().int().nonnegative().optional(),
  stillOpenCount: z.number().int().nonnegative().optional(),
  items: z.array(deskBriefItem),
  omitted: z.number(),
  checked: z.array(
    z.object({ projectId: id.optional(), product: z.string(), summary: z.string(), sourcesCount: z.number() }),
  ),
  costUsd: z.number(),
  model: z.string().optional(),
  modelCostUsd: z.number().nullable().optional(),
  searchCostUsd: z.number().nullable().optional(),
  elapsedMs: z.number().nullable().optional(),
  sources: z.array(z.object({ url: z.string(), fetchedAt: timestamp })).optional(),
  sourcesCount: z.number(),
  createdAt: timestamp,
});
export type DeskBrief = z.infer<typeof deskBrief>;
export const deskRun = z.object({
  id,
  deskId: id,
  versionId: id.nullable(),
  versionNumber: z.number().int(),
  reason: z.string(),
  draft: z.boolean(),
  status: z.string(),
  summary: z.string(),
  newCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  seenCount: z.number().int().nonnegative(),
  reservedUsd: z.number(),
  costUsd: z.number(),
  createdAt: timestamp,
  completedAt: timestamp.nullable(),
  inputs: z.array(deskInput),
});
export const deskTemplate = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(deskScope),
  definition: deskDefinition,
});
