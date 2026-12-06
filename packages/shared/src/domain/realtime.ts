import { z } from "zod";

export const eventCursor = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .refine((s) => /^\d+$/.test(s) && BigInt(s) <= 9223372036854775807n);
export const eventScope = z.enum(["project", "workspace", "account"]);
export const eventInput = z.object({
  scope: eventScope,
  projectId: z.uuid().optional(),
  workspaceId: z.uuid().optional(),
  grantId: z.uuid().optional(),
  lastEventId: eventCursor.nullish(),
});
export const scopeEvent = z.object({
  cursor: eventCursor,
  topic: z.string(),
  sourceSeq: eventCursor.nullable(),
});
export type EventInput = z.infer<typeof eventInput>;
export type ScopeEvent = z.infer<typeof scopeEvent>;
