import { schema } from "@veltic/db";
import type { MeteredUsage } from "@veltic/gateway";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deskModelScope, deskSpendScope } from "../src/domains/desks/spend.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, accountId: string, ownerId: string, projectId: string;
beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerId = account!.ownerUserId;
  const projects = await ctx.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId));
  projectId = projects.find((project) => project.key === "LUM")!.id;
});
afterAll(() => ctx?.stop());

const usage = (costUsd: number): MeteredUsage => ({ input: 100, output: 20, cacheRead: 0, cacheWrite: 0, costUsd });
async function setup(scope: "personal" | "project" = "personal", reservedUsd = 0.1) {
  const created = await trpc(ctx.app, pawel, "mutation", "desks.create", {
    scope,
    ...(scope === "project" ? { projectId } : {}),
    name: "Spend fixture",
    templateId: scope === "personal" ? "overnight" : "market",
    idempotencyKey: key(),
  });
  expect(created.status, created.message).toBe(200);
  const [desk] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, created.data.id));
  const [run] = await ctx.db
    .insert(schema.productAgentRuns)
    .values({
      accountId,
      agentId: desk!.id,
      projectId: desk!.projectId,
      versionId: desk!.activeVersionId,
      scheduledFor: new Date(),
      settings: desk!.settings,
      status: "running",
      reservedUsd,
    })
    .returning();
  const onRecorded = vi.fn<(total: number) => void>();
  return { desk: desk!, run: run!, scope: deskSpendScope(ctx.db, desk!, run!, onRecorded), onRecorded };
}
async function totals(runId: string) {
  const [run] = await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, runId));
  const ledger = await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.productRunId, runId));
  return { run: run!, ledger, amount: ledger.reduce((sum, row) => sum + row.amount, 0) };
}

describe("Desk run SpendScope", () => {
  it("reads the authoritative remaining reservation before admitting a call", async () => {
    const fixture = await setup();
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ reservedUsd: 0.04, costUsd: 0.01 })
      .where(eq(schema.productAgentRuns.id, fixture.run.id));
    const allowed = await fixture.scope.reserve();
    expect(allowed).toMatchObject({ ok: true });
    if (!allowed.ok) throw new Error(allowed.message);
    expect(allowed.maxCostUsd).toBeCloseTo(0.03, 12);
    await fixture.scope.record(usage(0.03));
    expect((await totals(fixture.run.id)).amount).toBeCloseTo(0.04, 12);
    expect(await fixture.scope.reserve()).toMatchObject({ ok: false });
  });
  it("withholds embedding allowance from models and releases a refused call", async () => {
    const fixture = await setup("personal", 0.01);
    const models = deskModelScope(fixture.scope, 0.001);
    const allowed = await models.reserve();
    expect(allowed).toMatchObject({ ok: true });
    if (!allowed.ok) throw new Error(allowed.message);
    expect(allowed.maxCostUsd).toBeCloseTo(0.009, 12);
    await models.record(usage(0.009));
    expect(await models.reserve()).toMatchObject({ ok: false, status: 402 });
    const embedding = await fixture.scope.reserve();
    expect(embedding).toMatchObject({ ok: true });
    if (!embedding.ok) throw new Error(embedding.message);
    expect(embedding.maxCostUsd).toBeCloseTo(0.001, 12);
    await fixture.scope.record(usage(0.0001));
    expect((await totals(fixture.run.id)).amount).toBeCloseTo(0.0091, 12);
  });
  it("records model and embedding charges in the same run and the owner's dated spend", async () => {
    const fixture = await setup();
    expect(await fixture.scope.reserve()).toEqual({ ok: true, maxCostUsd: 0.1 });
    await fixture.scope.record(usage(0.03));
    const second = await fixture.scope.reserve();
    expect(second).toMatchObject({ ok: true });
    if (!second.ok) throw new Error(second.message);
    expect(second.maxCostUsd).toBeCloseTo(0.07, 12);
    const embeddingCost = (100 * 0.008) / 1_000_000;
    await fixture.scope.record({ input: 100, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: embeddingCost });
    await fixture.scope.settle(0.03 + embeddingCost);
    const stored = await totals(fixture.run.id);
    expect(stored.run.costUsd).toBeCloseTo(0.03 + embeddingCost, 12);
    expect(stored.amount).toBeCloseTo(stored.run.costUsd, 12);
    expect(stored.ledger).toHaveLength(2);
    expect(
      stored.ledger.every((row) => row.ownerUserId === ownerId && row.projectId === null && row.source === "metered"),
    ).toBe(true);
    expect(fixture.scope.costUsd).toBe(stored.run.costUsd);
    expect(fixture.onRecorded).toHaveBeenLastCalledWith(stored.run.costUsd);
  });

  it("attributes project Desk spend to its service identity and project", async () => {
    const fixture = await setup("project");
    await fixture.scope.reserve();
    await fixture.scope.record(usage(0.025));
    const stored = await totals(fixture.run.id);
    expect(stored.ledger).toEqual([
      expect.objectContaining({
        accountId,
        ownerUserId: fixture.desk.serviceUserId,
        projectId,
        amount: 0.025,
      }),
    ]);
  });

  it("serializes concurrent calls so each sees the remaining budget after the previous call", async () => {
    const fixture = await setup();
    expect(await fixture.scope.reserve()).toMatchObject({ ok: true, maxCostUsd: 0.1 });
    let nextStarted = false;
    const next = fixture.scope.reserve().then((reservation) => {
      nextStarted = true;
      return reservation;
    });
    await Promise.resolve();
    expect(nextStarted).toBe(false);
    await fixture.scope.record(usage(0.06));
    const allowed = await next;
    expect(allowed.ok).toBe(true);
    if (!allowed.ok) throw new Error(allowed.message);
    expect(allowed.maxCostUsd).toBeCloseTo(0.04, 12);
    await fixture.scope.record(usage(0.04));
    expect(await fixture.scope.reserve()).toMatchObject({ ok: false, status: 402 });
    const stored = await totals(fixture.run.id);
    expect(stored.run.costUsd).toBeCloseTo(0.1, 12);
    expect(stored.amount).toBeCloseTo(0.1, 12);
    expect(stored.ledger).toHaveLength(2);
  });

  it("fails overspending without persisting or admitting another model call", async () => {
    const fixture = await setup();
    await fixture.scope.reserve();
    await fixture.scope.record(usage(0.06));
    await fixture.scope.reserve();
    await expect(fixture.scope.record(usage(0.05))).rejects.toThrow("Runner exceeded its reservation.");
    expect(await fixture.scope.reserve()).toMatchObject({ ok: false, status: 402 });
    const stored = await totals(fixture.run.id);
    expect(stored.run.costUsd).toBe(0.06);
    expect(stored.amount).toBe(0.06);
    expect(stored.ledger).toHaveLength(1);
  });

  it("releases failed free calls and never bills cumulative settlement twice", async () => {
    const fixture = await setup();
    await fixture.scope.reserve();
    await fixture.scope.record(usage(0));
    expect(await fixture.scope.reserve()).toEqual({ ok: true, maxCostUsd: 0.1 });
    await fixture.scope.record(usage(0.04));
    await fixture.scope.settle(0.04);
    await fixture.scope.settle(0.02);
    const stored = await totals(fixture.run.id);
    expect(stored.run.costUsd).toBe(0.04);
    expect(stored.amount).toBe(0.04);
    expect(stored.ledger).toHaveLength(1);
  });

  it("cannot charge a run owned by another Desk", async () => {
    const fixture = await setup();
    const other = await setup();
    const mismatched = deskSpendScope(ctx.db, other.desk, fixture.run);
    expect(await mismatched.reserve()).toMatchObject({ ok: false });
    await expect(mismatched.record(usage(0.01))).rejects.toThrow("Desk run is no longer available.");
    expect((await totals(fixture.run.id)).amount).toBe(0);
    expect((await totals(other.run.id)).amount).toBe(0);
  });
});
