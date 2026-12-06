import { encryptSecret, schema } from "@veltic/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { internalModelKey } from "../src/internal-model-key.ts";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let accountId: string, pawel: string, sarah: string, olga: string;
beforeAll(async () => {
  ctx = await startApp();
  const people = await ctx.db.select().from(schema.user);
  pawel = people.find((person) => person.email === "pawel@example.com")!.id;
  sarah = people.find((person) => person.email === "sarah@example.com")!.id;
  olga = people.find((person) => person.email === "olga@example.com")!.id;
  const memberships = await ctx.db.select().from(schema.accountMembers);
  accountId = memberships.find((member) => member.userId === pawel)!.accountId;
});
afterAll(() => ctx?.stop());
async function save(ownerUserId: string | null, key: string, provider: "fireworks" | "anthropic" | "openai" = "fireworks") {
  const id = randomUUID();
  await ctx.db
    .insert(schema.providerKeys)
    .values({
      id,
      accountId,
      ownerUserId,
      scope: ownerUserId ? "personal" : "organization",
      provider,
      enabled: true,
      last4: key.slice(-4),
      ...encryptSecret(key, { id, accountId }),
    });
}
const fireworks = (key: string) => ({ provider: "fireworks", key });
const noOperatorKey = {} as NodeJS.ProcessEnv;
describe("internal model credential scope", () => {
  it("uses only enabled organization keys for shared helpers and preserves personal precedence", async () => {
    await save(pawel, "private-pawel-key");
    expect(await internalModelKey(ctx.db, { accountId }, noOperatorKey)).toBeUndefined();
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: pawel }, noOperatorKey)).toEqual(fireworks("private-pawel-key"));
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: sarah }, noOperatorKey)).toBeUndefined();
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: olga }, noOperatorKey)).toBeUndefined();
    await save(null, "shared-organization-key");
    expect(await internalModelKey(ctx.db, { accountId }, noOperatorKey)).toEqual(fireworks("shared-organization-key"));
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: pawel }, noOperatorKey)).toEqual(fireworks("private-pawel-key"));
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: sarah }, noOperatorKey)).toEqual(fireworks("shared-organization-key"));
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: olga }, noOperatorKey)).toBeUndefined();
  });

  it("uses another configured provider when no Fireworks key exists, and never ahead of the operator key", async () => {
    await ctx.db.delete(schema.providerKeys);
    await save(null, "organization-anthropic-key", "anthropic");
    await save(sarah, "sarah-openai-key", "openai");
    expect(await internalModelKey(ctx.db, { accountId }, noOperatorKey)).toEqual({
      provider: "anthropic",
      key: "organization-anthropic-key",
    });
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: sarah }, noOperatorKey)).toEqual({
      provider: "anthropic",
      key: "organization-anthropic-key",
    });
    await ctx.db.delete(schema.providerKeys);
    await save(sarah, "sarah-openai-key", "openai");
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: sarah }, noOperatorKey)).toEqual({
      provider: "openai",
      key: "sarah-openai-key",
    });
    expect(await internalModelKey(ctx.db, { accountId }, noOperatorKey)).toBeUndefined();
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: sarah }, { FIREWORKS_API_KEY: "operator" })).toBeUndefined();
    expect(await internalModelKey(ctx.db, { accountId, ownerUserId: olga }, noOperatorKey)).toBeUndefined();
  });
});
