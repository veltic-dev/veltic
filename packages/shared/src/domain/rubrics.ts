import { z } from "zod";

export const RUBRIC_CHECK_ID = "rubric.grade";
export const RUBRIC_GRADE_CAP_USD = 0.05;
export const rubricVerdict = z.enum(["met", "not_met", "unclear"]);
export const rubricEvidence = z.object({
  kind: z.enum(["file", "check", "screenshot"]),
  ref: z.string().min(1).max(500),
});
export const rubricGrade = z.object({
  criteria: z
    .array(
      z.object({
        index: z.number().int().min(0).max(7),
        verdict: rubricVerdict,
        reason: z.string().min(1).max(240),
        evidence: z.array(rubricEvidence).max(12),
      }),
    )
    .min(1)
    .max(8),
  summary: z.string().max(300),
});
export const rubricScreenshot = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(200),
  data: z
    .string()
    .max(2_800_000)
    .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/),
});
export const rubricCheck = z.object({
  runId: z.string(),
  criteria: z.array(z.string().min(1).max(200)).min(1).max(8),
  capUsd: z.number().positive().max(RUBRIC_GRADE_CAP_USD),
  costUsd: z.number().nonnegative().max(RUBRIC_GRADE_CAP_USD),
  state: z.enum(["pending", "completed", "failed"]),
  grade: rubricGrade.nullable(),
  error: z.string().max(300).nullable(),
  screenshots: z.array(rubricScreenshot).max(4),
});
export type RubricGrade = z.infer<typeof rubricGrade>;
export type RubricCheck = z.infer<typeof rubricCheck>;
export type RubricScreenshot = z.infer<typeof rubricScreenshot>;
