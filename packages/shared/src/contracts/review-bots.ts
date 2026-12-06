import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const reviewBotLogins = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[a-z\d-]+(?:\[bot\])?$/i),
  )
  .max(20)
  .transform((bots) => [...new Set(bots.map((bot) => bot.toLowerCase()))]);
export const reviewBotsSettings = z.object({
  projectId: id,
  bots: z.array(z.string()),
  revision,
  canManage: z.boolean(),
  linkState: z.enum(["linked", "not_linked"]),
});
export const reviewBotContracts = {
  getReviewBots: query({
    name: "reviewBots.get",
    path: "/projects/:projectId/review-bots",
    summary: "Review bot allowlist and GitHub pull request linking status",
    scope: "project",
    input: z.object({ projectId: id }),
    output: reviewBotsSettings,
  }),
  setReviewBots: mutation({
    name: "reviewBots.set",
    path: "/projects/:projectId/review-bots",
    summary: "Update the project's review bot allowlist",
    scope: "project",
    input: z.object({ projectId: id, bots: reviewBotLogins, expectedRevision: revision, idempotencyKey }),
    output: reviewBotsSettings,
  }),
};
