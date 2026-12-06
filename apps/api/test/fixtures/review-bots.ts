import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";
export const reviewBotFixtures: Fixtures = async ({ ids }) => ({
  "reviewBots.get": { projectId: ids.ferryman },
  "reviewBots.set": {
    projectId: ids.ferryman,
    bots: ["coderabbitai[bot]"],
    expectedRevision: 0,
    idempotencyKey: key(),
  },
});
