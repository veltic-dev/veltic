import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const observabilityFixtures: Fixtures = async () => ({
  "observability.get": {},
  "observability.update": {
    endpoint: "https://93.184.216.34/v1/traces",
    protocol: "http/json",
    headers: [],
    captureContent: false,
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "observability.disable": { expectedRevision: 0, idempotencyKey: key() },
  "observability.test": { expectedRevision: 0, idempotencyKey: key() },
});
