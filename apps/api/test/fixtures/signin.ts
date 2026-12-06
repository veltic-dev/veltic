import type { Fixtures } from "./env.ts";
import { key } from "../helpers.ts";

export const signinFixtures: Fixtures = async ({ ids }) => ({
  "signin.pendingInvitations": {},
  "signin.respondInvitation": {
    invitationId: ids.ferryman,
    response: "decline",
    expectedRevision: 0,
    idempotencyKey: key(),
  },
});

// Authentication is deliberately public. Privacy tests exercise it separately.
export const publicSigninFixtures = {
  "signin.request": { email: "unknown-signin@example.com", idempotencyKey: "signin-fixture" },
  "signin.verify": { email: "unknown-signin@example.com", code: "000000" },
};
