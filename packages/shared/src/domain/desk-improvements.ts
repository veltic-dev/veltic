import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { productFinding } from "./product.ts";
import { deskDefinition, type DeskDefinition } from "./desks.ts";

export const deskImprovementSchedule = deskDefinition.shape.settings
  .pick({
    cadence: true,
    dayOfWeek: true,
    time: true,
    timezone: true,
  })
  .extend({ triggers: deskDefinition.shape.triggers, cadenceMultiplier: deskDefinition.shape.cadenceMultiplier })
  .strict();
export const deskImprovementBudget = deskDefinition.shape.settings.pick({ perRun: true, monthlyCap: true }).strict();
const change = <F extends string, S extends z.ZodType>(field: F, value: S) =>
  z
    .object({
      field: z.literal(field),
      before: value,
      after: value,
      why: z.string().min(1).max(2000),
    })
    .strict();
export const deskImprovementChange = z.discriminatedUnion("field", [
  change("instructions", deskDefinition.shape.instructions),
  change("sources", deskDefinition.shape.sources.unwrap().strict()),
  change("schedule", deskImprovementSchedule),
  change("routing", deskDefinition.shape.routing.unwrap().strict()),
  change("budget", deskImprovementBudget),
]);
export const deskImprovementOutput = z
  .object({
    observations: z
      .array(z.object({ text: z.string().min(1).max(2000), evidence: z.array(id).min(1).max(20) }).strict())
      .max(20),
    changes: z.array(deskImprovementChange).min(1).max(5),
    expected: z.string().min(1).max(2000),
  })
  .strict();
export type DeskImprovementOutput = z.infer<typeof deskImprovementOutput>;
export type DeskImprovementField = DeskImprovementOutput["changes"][number]["field"];
export function improvementValue(d: DeskDefinition, field: DeskImprovementField) {
  if (field === "schedule")
    return deskImprovementSchedule.parse({
      cadence: d.settings.cadence,
      dayOfWeek: d.settings.dayOfWeek,
      time: d.settings.time,
      timezone: d.settings.timezone,
      triggers: d.triggers,
      cadenceMultiplier: d.cadenceMultiplier,
    });
  if (field === "budget")
    return deskImprovementBudget.parse({ perRun: d.settings.perRun, monthlyCap: d.settings.monthlyCap });
  return d[field];
}
export function applyDeskImprovement(base: DeskDefinition, raw: DeskImprovementOutput): DeskDefinition {
  const proposal = deskImprovementOutput.parse(raw);
  const seen = new Set<string>();
  let result = structuredClone(base);
  for (const row of proposal.changes) {
    if (seen.has(row.field)) throw new Error("Each field may change only once.");
    seen.add(row.field);
    if (JSON.stringify(improvementValue(base, row.field)) !== JSON.stringify(row.before))
      throw new Error("The proposed before value does not match the current version.");
    if (row.field === "schedule") {
      const { triggers, cadenceMultiplier, ...settings } = row.after;
      result = { ...result, triggers, cadenceMultiplier, settings: { ...result.settings, ...settings } };
    } else if (row.field === "budget") result.settings = { ...result.settings, ...row.after };
    else if (row.field === "instructions") result.instructions = row.after;
    else if (row.field === "sources") result.sources = row.after;
    else result.routing = row.after;
  }
  return deskDefinition.parse(result);
}
export const deskImprovement = z.object({
  id,
  deskId: id,
  baseVersionId: id,
  analysisRunId: id,
  sourceRunId: id.nullable(),
  evidence: z.array(z.object({ id, runId: id, projectId: id.optional() })),
  requestedByUserId: z.string(),
  proposedBy: z.literal("desk"),
  status: z.enum(["queued", "ready", "approved", "dismissed", "failed"]),
  proposalRevision: revision,
  baseDefinition: deskDefinition,
  proposedDefinition: deskDefinition.nullable(),
  payload: deskImprovementOutput.nullable(),
  costUsd: z.number(),
  reservedUsd: z.number(),
  error: z.string().nullable(),
  trialRunId: id.nullable(),
  approvedVersionId: id.nullable(),
  approvedByName: z.string().nullable(),
  dismissReason: z.string().nullable(),
  createdAt: timestamp,
});

const trialFinding = productFinding.omit({ fingerprint: true, evidence: true, security: true }).strict();
export const deskTrialOutput = z
  .object({
    findings: z
      .array(
        z.discriminatedUnion("kind", [
          z
            .object({ kind: z.literal("observed"), findingId: z.string().min(1), explanation: z.string().max(3000) })
            .strict(),
          z
            .object({
              kind: z.literal("discovered"),
              inputIndex: z.number().int().nonnegative(),
              quote: z.string().min(1).max(1000),
              finding: trialFinding,
            })
            .strict(),
          z.object({ kind: z.literal("visual"), shotId: z.string().min(1), finding: trialFinding }).strict(),
        ]),
      )
      .max(50),
  })
  .strict();
