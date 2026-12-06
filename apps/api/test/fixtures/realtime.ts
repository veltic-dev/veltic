import type { Fixtures } from "./env.ts";

export const realtimeFixtures: Fixtures = async ({ ids }) => ({
  "realtime.events": { scope: "project", projectId: ids.ferryman },
});
