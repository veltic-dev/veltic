import { z } from "zod";
import { productFinding } from "./product.ts";

const findingContent = z.object({
  title: z.string().regex(/\S/),
  problem: z.string().regex(/\S/),
  severity: productFinding.shape.severity,
  confidence: productFinding.shape.confidence,
  proposedChange: z.string().regex(/\S/),
  predictedMetric: z.string().regex(/\S/),
});

export const productJudgeOutput = z.object({
  findings: z.array(findingContent.extend({ observationId: z.string() })).max(5),
});
export const researchDeskOutput = z.object({
  findings: z.array(findingContent.extend({ url: z.string(), quote: z.string() })).max(20),
});
export const securityExplanationOutput = z.object({
  findings: z.array(z.object({ fingerprint: z.string(), problem: z.string().regex(/\S/) })),
});

export type ProductJudgeModelOutput = z.infer<typeof productJudgeOutput>;
export type ProductJudgeFinding = ProductJudgeModelOutput["findings"][number];
export type ResearchDeskModelOutput = z.infer<typeof researchDeskOutput>;
export type SecurityExplanationModelOutput = z.infer<typeof securityExplanationOutput>;
