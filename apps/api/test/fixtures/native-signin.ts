import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { key } from "../helpers.ts";
import type { Fixtures } from "./env.ts";
export const nativeSigninFixtures: Fixtures = async ({ db, pawel }) => {
  const [session] = await db
    .select()
    .from(schema.session)
    .where(eq(schema.session.token, decodeURIComponent(pawel.token).split(".")[0]!));
  return {
    "sessions.list": {},
    "companion.home": {},
    "sessions.revoke": { sessionId: session!.id, expectedRevision: 0, idempotencyKey: key() },
    "sessions.revokeOthers": { sessionId: session!.id, expectedRevision: 0, idempotencyKey: key() },
  };
};
