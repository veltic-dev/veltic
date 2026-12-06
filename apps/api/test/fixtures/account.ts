import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const accountFixtures: Fixtures = async () => ({
  "account.me": {},
  "account.updatePrefs": { patch: {}, expectedRevision: 0, idempotencyKey: key() },
});
