import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";

export const productAgentKind = z.enum(["walkthrough", "competitors", "market"]);
export const productAgentSettings = z.object({
  cadence: z.enum(["hourly", "daily", "weekdays", "weekly"]).default("weekly"),
  dayOfWeek: z.number().int().min(0).max(6).optional(),
  time: z
    .string()
    .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, "Choose a valid time.")
    .optional(),
  onRelease: z.boolean().optional(),
  timezone: z
    .string()
    .max(100)
    .refine((zone) => {
      try {
        return Boolean(new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone);
      } catch {
        return false;
      }
    }, "Choose a valid time zone.")
    .default("UTC"),
  perRun: z.number().positive().max(100).default(1),
  monthlyCap: z.number().positive().max(10000).default(10),
  journeys: z
    .array(
      z.object({
        name: z.string().min(1).max(100),
        path: z.string().startsWith("/").max(500),
        steps: z.array(z.string().min(1).max(500)).max(20),
      }),
    )
    .max(10)
    .default([]),
  personas: z.array(z.string().min(1).max(300)).max(10).default([]),
  competitorUrls: z.array(z.url().max(2000)).max(10).default([]),
  marketTopics: z.array(z.string().min(1).max(200)).max(10).default([]),
});
export const productAgent = z.object({
  id,
  projectId: id,
  serviceUserId: z.string(),
  kind: productAgentKind,
  name: z.string(),
  settings: productAgentSettings,
  status: z.enum(["active", "paused", "throttled"]),
  pauseReason: z.string().nullable(),
  cadenceMultiplier: z.number(),
  nextRunAt: timestamp.nullable(),
  revision,
  createdAt: timestamp,
});
export const productEvidence = z.object({
  kind: z.enum(["screenshot", "url", "quote", "metric", "code"]),
  url: z.url().optional(),
  quote: z.string().max(1000).optional(),
  shotId: z.string().optional(),
  path: z.string().max(500).optional(),
  note: z.string().max(2000),
});
export const productSecurity = z.object({
  kind: z.enum(["advisory", "install-script", "recent-version", "similar-name", "secret"]),
  package: z.string().optional(),
  ecosystem: z.enum(["npm", "PyPI", "crates.io", "Go"]).optional(),
  versions: z.array(z.string()).optional(),
  advisoryId: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  fixedVersions: z.array(z.string()).optional(),
  locations: z
    .array(z.object({ repositoryId: z.string(), path: z.string(), line: z.number().int().positive().optional() }))
    .optional(),
});
export const productFinding = z.object({
  fingerprint: z.string().min(1).max(300),
  title: z.string().min(1).max(100),
  problem: z.string().min(1).max(3000),
  evidence: z.array(productEvidence).min(1).max(30),
  severity: z.enum(["p0", "p1", "p2", "p3"]),
  confidence: z.number().min(0).max(1),
  proposedChange: z.string().max(3000),
  predictedMetric: z.string().max(500),
  checkDate: timestamp.optional(),
  security: productSecurity.optional(),
});
export const productSuggestion = productFinding.extend({
  id,
  projectId: id,
  agentId: id,
  agentName: z.string().optional(),
  agentKind: productAgentKind.optional(),
  deskScope: z.enum(["personal", "project", "organization"]).optional(),
  deskTemplate: z.string().optional(),
  deskRunId: id.optional(),
  deskOrganizationName: z.string().optional(),
  status: z.enum(["new", "accepted", "rejected", "snoozed"]),
  rejectReason: z.string().nullable(),
  revisitCondition: z.string().nullable(),
  taskId: id.nullable(),
  snoozedUntil: timestamp.nullable(),
  revision,
  createdAt: timestamp,
  updatedAt: timestamp,
});
export const productRun = z.object({
  id,
  agentId: id,
  projectId: id,
  scheduledFor: timestamp,
  status: z.enum(["queued", "running", "succeeded", "failed", "missed", "stopped", "uncertain"]),
  reservedUsd: z.number(),
  costUsd: z.number(),
  summary: z.string(),
  createdAt: timestamp,
  completedAt: timestamp.nullable(),
  suggestionIds: z.array(id).default([]),
});
export const productMemory = z.object({ id, agentId: id, key: z.string(), value: z.unknown(), updatedAt: timestamp });
export const productScorecard = z.object({
  suggestions: z.number(),
  accepted: z.number(),
  rejected: z.number(),
  actedOn: z.number(),
  acceptedRate: z.number(),
  rejectedRate: z.number(),
  actedOnRate: z.number(),
  costUsd: z.number(),
  costPerAccepted: z.number().nullable(),
  monthlySpentUsd: z.number(),
  monthlyReservedUsd: z.number(),
  cadenceMultiplier: z.number(),
  reason: z.string().nullable(),
  runs: z.array(productRun),
});
export const productShot = z.object({
  id: z.string(),
  runId: id,
  path: z.string(),
  viewport: z.number(),
  mimeType: z.string(),
  data: z.string(),
});
export type ProductAgentSettings = z.infer<typeof productAgentSettings>;
export type ProductFinding = z.infer<typeof productFinding>;

export const productImpact = z.object({
  id,
  suggestionId: id,
  taskId: id,
  scheduledFor: timestamp,
  verdict: z.enum(["fixed", "still happening", "unclear"]).nullable(),
});
