import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

export const accessTokenFixtures: Fixtures = async ({ app, pawel }) => {
  const input = { name: "Fixture token", expiry: "30", scopes: ["read"], idempotencyKey: key() };
  const created = await trpc(app, pawel, "mutation", "accessTokens.create", input);
  return {
    "accessTokens.list": {},
    "accessTokens.create": input,
    "accessTokens.revoke": { tokenId: created.data.metadata.id, expectedRevision: 0, idempotencyKey: key() },
  };
};
