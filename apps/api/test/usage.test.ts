import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Organization usage for billing administrators, and your own usage, from real metered
   data in live mode: gateway spend from the ledger, official CLI tokens without dollars,
   sandboxes by placement. Scripted workspaces are simulated and never counted as real. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;

// oxlint-disable-next-line typescript/no-explicit-any -- response payloads are checked by expect, not by type
type Json = Record<string, any>;
const q = async (s: Session, name: string, input: object = {}) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  return { ...res, data: res.data as Json };
};
const setSarahRole = (role: "member" | "billing") =>
  ctx.db
    .update(schema.accountMembers)
    .set({ role })
    .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await q(pawel, "account.me")).data.accountId;
});
afterAll(() => ctx?.stop());
const mode = process.env.MODEL_MODE;
afterEach(() => {
  if (mode === undefined) delete process.env.MODEL_MODE;
  else process.env.MODEL_MODE = mode;
});

/* Makes Pawel's Lumen agent a live official-CLI agent on a running Fly sandbox, with one
   gateway call on his own key and one on the instance key. */
async function makeLive() {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const body = row!.body as Json;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...body,
        engine: "live",
        usage: { ...body.usage, model: 0, compute: 0 },
        live: { turn: "idle", steps: 0, cli: { tokens: { input: 1200, output: 300, cacheRead: 50 } } },
      },
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db.delete(schema.memberSpend).where(eq(schema.memberSpend.workspaceId, ids.pawelLumen));
  await ctx.db.insert(schema.memberSpend).values([
    { accountId, ownerUserId: "user_pawel", projectId: ids.lumen, workspaceId: ids.pawelLumen, amount: 0.75 },
    { accountId, ownerUserId: "user_pawel", projectId: ids.lumen, amount: 0.25 },
  ]);
  await ctx.db.insert(schema.agentEvents).values({
    accountId,
    workspaceId: ids.pawelLumen,
    ownerUserId: "user_pawel",
    seq: 100_000,
    kind: "model_usage",
    text: "Model usage · your key",
    data: { billing: "your key", costUsd: 0.5 },
  });
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: ids.pawelLumen,
    accountId,
    ownerUserId: "user_pawel",
    driver: "fly",
    externalId: "machine-1",
    url: "http://sandbox.internal",
    state: "running",
  });
}

describe("organization usage", () => {
  it("is for the Owner and Billing role only, and simulated in mock mode", async () => {
    const owner = await q(pawel, "usage.organization");
    expect(owner.status, owner.message).toBe(200);
    expect(owner.data).toMatchObject({ mode: "mock", metered: { total: 0, agents: 0 }, compute: [] });
    expect(owner.data.simulated).toBeGreaterThan(0);
    expect((await q(sarah, "usage.organization")).code).toBe("NOT_FOUND");
    await setSarahRole("billing");
    try {
      expect((await q(sarah, "usage.organization")).status).toBe(200);
    } finally {
      await setSarahRole("member");
    }
    const other = await q(olga, "usage.organization");
    expect(other.data.simulated).not.toBe(owner.data.simulated);
  });

  it("reports metered spend, CLI tokens without dollars and compute by placement in live mode", async () => {
    await makeLive();
    process.env.MODEL_MODE = "live";
    const usage = (await q(pawel, "usage.organization")).data;
    expect(usage.mode).toBe("live");
    expect(usage.metered).toMatchObject({ agents: 0.75, agentsOwnKeys: 0.5, other: 0.25 });
    expect(usage.metered.total).toBeCloseTo(usage.metered.agents + usage.metered.desks + usage.metered.other, 6);
    // Every other seeded workspace is scripted: its ledger amounts are simulated, not metered.
    expect(usage.simulated).toBeGreaterThan(0);
    expect(usage.harness).toEqual({ agents: 1, unmetered: 0, tokens: { input: 1200, output: 300, cacheRead: 50 } });
    expect(usage.compute).toEqual([{ driver: "fly", running: 1, stopped: 0, hourly: expect.any(Number) }]);
    expect(usage.compute[0].hourly).toBeGreaterThan(0);
    expect(JSON.stringify(usage)).not.toContain("Email sign-in");
    // Member spend counts the same metered rows: scripted agents' figures stay out of it.
    const spend = (await q(pawel, "teams.spend")).data;
    expect(spend.total).toBeCloseTo(usage.metered.total, 4);
    expect(spend.members.find((m: Json) => m.id === "user_pawel").total).toBeCloseTo(1, 4);

    const kept = await trpc(ctx.app, pawel, "mutation", "agents.shareApp", {
      workspaceId: ids.pawelLumen,
      audience: "project",
      hours: 24,
      mode: "pinned",
      idempotencyKey: key(),
    });
    expect(kept.code).toBe("BAD_REQUEST");
    expect(kept.message).toContain("Kept tester versions");

    const mine = (await q(pawel, "repos.usage")).data;
    expect(mine.mode).toBe("live");
    expect(mine.total).toBe(0);
    expect(mine.simulated).toBeGreaterThan(0);
    expect(mine.harness).toEqual({ input: 1200, output: 300, cacheRead: 50 });
    const lumen = mine.workspaces.find((w: Json) => w.workspaceId === ids.pawelLumen);
    expect(lumen).toMatchObject({ simulated: false, placement: "fly", harness: { input: 1200 } });
    expect(lumen.hourly).toBeGreaterThan(0);
    expect(mine.hourly).toBeCloseTo(lumen.hourly, 6);
    expect(mine.workspaces.filter((w: Json) => w.workspaceId !== ids.pawelLumen).every((w: Json) => w.simulated)).toBe(
      true,
    );
  });
});
