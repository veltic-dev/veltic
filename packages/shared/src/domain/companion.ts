import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { workspaceStatus } from "./agents.ts";
import { deskBriefItem } from "./desks.ts";
import { reviewWaiting } from "./board.ts";

export const companionProject = z.object({
  id,
  name: z.string(),
  mark: z.string(),
  color: z.string(),
  key: z.string(),
});
const agent = z.object({ id, name: z.string(), status: workspaceStatus, revision });
export const companionNeed = z.object({
  kind: z.enum(["question", "failure", "limit", "review"]),
  project: companionProject,
  agent: agent.nullable(),
  task: z.object({ id, key: z.string(), title: z.string() }).nullable(),
  text: z.string(),
  occurredAt: timestamp,
  options: z.array(z.string()),
  seq: z.number().int().positive().nullable(),
  workspaceRevision: revision.nullable(),
  reviewId: id.nullable(),
  rubricSummary: reviewWaiting.shape.rubricSummary,
  requiresSecureInput: z.boolean(),
});
export const companionHome = z.object({
  needsYou: z.array(companionNeed),
  workingNow: z.array(
    agent.extend({
      project: companionProject,
      currentPlanStep: z.string().nullable(),
      spend: z.number(),
      limit: z.number(),
    }),
  ),
  brief: z.object({
    newCount: z.number().int(),
    stillOpenCount: z.number().int(),
    items: z.array(deskBriefItem.extend({ deskId: id, deskName: z.string(), runId: id })).max(5),
  }),
  today: z.array(
    z.object({
      project: companionProject,
      facts: z.object({
        needsYou: z.number().int(),
        working: z.number().int(),
        waiting: z.number().int(),
        appsRunning: z.number().int(),
        openTasks: z.number().int(),
      }),
    }),
  ),
});
export type CompanionHome = z.infer<typeof companionHome>;
export type CompanionNeed = z.infer<typeof companionNeed>;
