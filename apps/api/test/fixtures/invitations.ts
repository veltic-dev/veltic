import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const publicInvitationFixtures = {
  "invitations.preview": { token: "invalid-invitation-token-with-32-characters" },
  "invitations.accept": { token: "invalid-invitation-token-with-32-characters" },
};
export const sessionInvitationFixtures = {
  "invitations.selectAccount": { accountId: "00000000-0000-4000-8000-000000000000" },
};

export const invitationFixtures: Fixtures = async ({ app, db, pawel, ids }) => {
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, ids.ferryman));
  const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, project!.accountId));
  const input = {
    email: "invitation-fixture@example.com",
    role: "member",
    projects: [],
    expectedRevision: account!.revision,
    idempotencyKey: key(),
  };
  const created = await trpc(app, pawel, "mutation", "invitations.create", input);
  return {
    "invitations.list": {},
    "invitations.create": { ...input, email: "invitation-second@example.com", expectedRevision: account!.revision + 1 },
    "invitations.resend": { invitationId: created.data.id, expectedRevision: 0, idempotencyKey: key() },
    "invitations.revoke": { invitationId: created.data.id, expectedRevision: 0, idempotencyKey: key() },
  };
};
