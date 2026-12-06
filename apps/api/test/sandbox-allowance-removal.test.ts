import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { resolveWorkspaceEgress } from "../../../packages/agents/src/live/egress.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, teammate: Session, outsider: Session;
beforeAll(async () => {
  ctx = await startApp();
  [owner, teammate, outsider] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterAll(() => ctx?.stop());

it("removes only the owner's allowance, checks revisions and replays safely under organization policy", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.slug, "email-signin"));
  const allow = (session: Session, patch: object) =>
    trpc(ctx.app, session, "mutation", "sandboxes.allow", {
      workspaceId: workspace!.id,
      hostname: "api.stripe.com",
      idempotencyKey: key(),
      ...patch,
    });
  expect((await allow(owner, { expectedRevision: 0 })).data.allowances).toEqual(["api.stripe.com"]);
  for (const who of [teammate, outsider]) {
    expect((await allow(who, { expectedRevision: 1, allowed: false })).code).toBe("NOT_FOUND");
  }
  expect((await allow(owner, { expectedRevision: 0, allowed: false })).code).toBe("PRECONDITION_FAILED");
  await trpc(ctx.app, owner, "mutation", "sandboxes.setPolicy", {
    expectedRevision: 0,
    idempotencyKey: key(),
    policy: { allowedHosts: ["company.example.com"], allowWorkspaceExtensions: false },
  });
  const remove = { expectedRevision: 1, allowed: false, idempotencyKey: key() };
  const removed = await allow(owner, remove);
  expect(removed.data).toMatchObject({
    allowances: [],
    revision: 2,
    policy: { allowedHosts: ["company.example.com"] },
  });
  expect((await allow(owner, remove)).data).toEqual(removed.data);
  expect((await resolveWorkspaceEgress(ctx.db, workspace!, [])).allowedHosts).toEqual(["company.example.com"]);
  expect((await allow(owner, { expectedRevision: 2 })).code).toBe("BAD_REQUEST");
});
