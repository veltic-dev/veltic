import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

// Sentry
export const sentryFixtures: Fixtures = async ({ ids }) => ({
  "sentrySetup.get": { projectId: ids.ferryman },
  "sentrySetup.connect": {
    projectId: ids.ferryman,
    clientSecret: "fixture-sentry-client-secret",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "sentrySetup.disconnect": { projectId: ids.ferryman, expectedRevision: 0, idempotencyKey: key() },
});
