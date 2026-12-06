import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const instanceFixtures: Fixtures = async () => ({
  "instance.access": {},
  "instance.get": {},
  "instance.memory": {},
  "instance.update": { expectedRevision: 0, passwordSignin: true, idempotencyKey: key() },
  "instance.revokeRunner": { expectedRevision: 0, idempotencyKey: key() },
  "instance.rotateEnrollment": { expectedRevision: 0, idempotencyKey: key() },
});
