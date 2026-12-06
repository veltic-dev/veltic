import { z } from "zod";
import { reviewChange } from "./board.ts";
import { id, revision, timestamp } from "./common.ts";

const lines = z.array(z.string().trim().min(1).max(1000)).max(80);
export const runSummaryContent = z.object({
  plan: lines,
  commands: lines,
  checks: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        status: z.enum(["passed", "failed", "pending", "unknown"]),
      }),
    )
    .max(80),
  includeCost: z.boolean().optional(),
  cost: z
    .object({
      model: z.number().nonnegative(),
      compute: z.number().nonnegative(),
      total: z.number().nonnegative(),
    })
    .nullable(),
  decisions: lines,
});
export const runSummaryDraft = z.object({
  id,
  workspaceId: id.nullable(),
  workspaceRevision: revision,
  content: runSummaryContent,
  revision,
});
export const approvedRunSummary = z.object({
  shareId: id,
  candidate: z.string(),
  authorUserId: z.string(),
  content: runSummaryContent,
  approvedAt: timestamp,
});
export const teammateHandoff = z.object({
  id,
  projectId: id,
  senderUserId: z.string(),
  recipientUserId: z.string(),
  shareId: id,
  candidate: z.string(),
  changes: z.array(reviewChange),
  summary: runSummaryContent,
  status: z.enum(["pending", "accepted", "cancelled"]),
  revision,
  createdAt: timestamp,
});
export type RunSummaryContent = z.infer<typeof runSummaryContent>;
export type RunSummaryDraft = z.infer<typeof runSummaryDraft>;
export type ApprovedRunSummary = z.infer<typeof approvedRunSummary>;
export type TeammateHandoff = z.infer<typeof teammateHandoff>;
