import { z } from "zod";
import { id, revision } from "./common.ts";

export const sentrySetup = z.object({
  projectId: id,
  connected: z.boolean(),
  revision,
  webhookUrl: z.string(),
  instructions: z.string(),
  canManage: z.boolean(),
});
export type SentrySetup = z.infer<typeof sentrySetup>;
