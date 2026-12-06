import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const askFixtures: Fixtures = async ({ ids }) => ({
  "ask.ask": { question: "What needs me?", projectId: ids.ferryman, history: [], idempotencyKey: key() },
});
