import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const githubAppFixtures: Fixtures = async () => ({
  "githubApp.get": {},
  "githubApp.beginSetup": { accountType: "personal", idempotencyKey: key() },
  "githubApp.beginConnect": { idempotencyKey: key() },
  "githubApp.disconnect": {
    installationId: "00000000-0000-4000-8000-000000000000",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
  "githubApp.repositories": { search: "private" },
});
