import { canSpend, pause, recordSpend, remove } from "@veltic/agents";
import { monthlyBudgetRoom, schema } from "@veltic/db";
import { productAgentSettings, type WorkspaceBody } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forEngine } from "../../../packages/agents/src/store.ts";
import { installBudgetData } from "../../../packages/db/src/budget-install.ts";
import { executeProductRun, reserveRun } from "../src/domains/product/jobs.ts";
import * as productRunners from "../src/domains/product/runners.ts";
import { scorecard } from "../src/domains/product/store.ts";
import { settingsJobs } from "../src/domains/settings.ts";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let workspaceBody: WorkspaceBody;
beforeAll(async () => {
  ctx = await startApp();
  const [baseWorkspace] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  workspaceBody = baseWorkspace!.body as WorkspaceBody;
});
afterAll(() => ctx?.stop());

interface Scope {
  accountId: string;
  projectId: string;
  ownerUserId: string;
}
async function person() {
  const id = randomUUID();
  await ctx.db.insert(schema.user).values({ id, name: "Budget test", email: `${id}@budget.test` });
  return id;
}
async function project(accountId: string, ownerUserId: string) {
  const slug = randomUUID();
  const [row] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug, key: slug, name: "Budget test" })
    .returning();
  await ctx.db
    .insert(schema.projectMembers)
    .values({ accountId, projectId: row!.id, userId: ownerUserId, role: "admin" });
  return { accountId, projectId: row!.id, ownerUserId };
}
async function scope(ownerUserId?: string): Promise<Scope> {
  const owner = ownerUserId ?? (await person());
  const [account] = await ctx.db
    .insert(schema.accounts)
    .values({ name: "Budget test", slug: randomUUID(), ownerUserId: owner })
    .returning();
  await ctx.db.insert(schema.accountMembers).values({ accountId: account!.id, userId: owner, role: "owner" });
  return project(account!.id, owner);
}
async function teammate(s: Scope): Promise<Scope> {
  const ownerUserId = await person();
  await ctx.db.insert(schema.accountMembers).values({ accountId: s.accountId, userId: ownerUserId, role: "member" });
  await ctx.db
    .insert(schema.projectMembers)
    .values({ accountId: s.accountId, projectId: s.projectId, userId: ownerUserId, role: "member" });
  return { ...s, ownerUserId };
}
async function memberLimit(s: Scope, monthlyLimit: number | null) {
  await ctx.db
    .update(schema.accountMembers)
    .set({ monthlyLimit })
    .where(and(eq(schema.accountMembers.accountId, s.accountId), eq(schema.accountMembers.userId, s.ownerUserId)));
}
async function team(s: Scope, monthlyBudget: number, projectIds = [s.projectId]) {
  const [row] = await ctx.db
    .insert(schema.teams)
    .values({ accountId: s.accountId, name: "Budget team", settings: { monthlyBudget } })
    .returning();
  await ctx.db.insert(schema.teamProjects).values(
    projectIds.map((projectId) => ({
      accountId: s.accountId,
      teamId: row!.id,
      projectId,
    })),
  );
  return row!;
}
async function spend(s: Scope, amount: number, createdAt = new Date()) {
  await ctx.db.insert(schema.memberSpend).values({ ...s, amount, createdAt });
}
async function workspace(s: Scope, body: Partial<WorkspaceBody> = {}, status = "running") {
  const base = structuredClone(workspaceBody);
  delete base.product;
  delete base.question;
  delete base.automationBudget;
  delete base.modelReservation;
  delete base.hostId;
  const [row] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      ...s,
      name: "Budget test",
      slug: randomUUID(),
      model: "DeepSeek V4.1 Flash",
      status,
      body: {
        ...base,
        engine: "live",
        live: { turn: "pending", steps: 0 },
        usage: { model: 0, compute: 0, limit: 10 },
        generation: 0,
        aiAccess: { source: "veltic", session: 1 },
        computeTarget: { kind: "managed", id: "managed" },
        files: {},
        repos: [],
        collaborators: [],
        ...body,
      },
    })
    .returning();
  return row!;
}
async function storedWorkspace(id: string) {
  return (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
}
async function productAgent(s: Scope, monthlyCap = 10, perRun = 1) {
  const serviceUserId = await person();
  const [row] = await ctx.db
    .insert(schema.productAgents)
    .values({
      accountId: s.accountId,
      projectId: s.projectId,
      serviceUserId,
      kind: "competitors",
      name: "Budget checker",
      settings: productAgentSettings.parse({ monthlyCap, perRun }),
    })
    .returning();
  return row!;
}
const charge = (workspaceId: string, costUsd: number) =>
  recordSpend(ctx.db, workspaceId, {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd,
  });
const room = (s: Scope, now?: Date) => ctx.db.transaction((db) => monthlyBudgetRoom(db, s, now));

describe("monthly spend and reservations", () => {
  it("uses current UTC month deltas across projects and keeps another account's spend and holds separate", async () => {
    const s = await scope();
    const second = await project(s.accountId, s.ownerUserId);
    await memberLimit(s, 1);
    const now = new Date();
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    await spend(s, 100, new Date(first.getTime() - 1));
    await spend(s, 0.2, first);
    await spend(second, 0.3);
    await spend(s, 100, next);
    const colleague = await teammate(s);
    await spend(colleague, 100);
    await workspace(colleague, { modelReservation: 100 });
    const other = await scope(s.ownerUserId);
    await memberLimit(other, 0);
    await spend(other, 200);
    await workspace(other, { modelReservation: 200 });
    expect(await room(s)).toEqual({ remaining: 0.5, reason: "Member monthly budget reached." });
    expect(await room(s, new Date(first.getTime() - 1))).toEqual({
      remaining: 0,
      reason: "Member monthly budget reached.",
    });
    const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
    expect(await room(s, reset)).toEqual({ remaining: 1, reason: "Member monthly budget reached." });
    expect(await room(other)).toEqual({ remaining: 0, reason: "Member monthly budget reached." });
  });

  it("counts overlapping teams' projects and project-agent spend and holds against each applicable team", async () => {
    const s = await scope();
    const second = await project(s.accountId, s.ownerUserId);
    const third = await project(s.accountId, s.ownerUserId);
    await team(s, 2, [s.projectId, second.projectId]);
    const narrow = await team(s, 0.7, [s.projectId, third.projectId]);
    const colleague = await teammate(second);
    await spend(colleague, 1.3);
    await spend(third, 0.6);
    const agent = await productAgent(second);
    await ctx.db.insert(schema.productAgentRuns).values({
      accountId: s.accountId,
      projectId: second.projectId,
      agentId: agent.id,
      scheduledFor: new Date(),
      settings: agent.settings,
      status: "running",
      reservedUsd: 0.4,
      costUsd: 0.1,
    });
    expect((await room(s)).remaining).toBe(0.1);
    await ctx.db
      .update(schema.teams)
      .set({ settings: { monthlyBudget: 10 } })
      .where(eq(schema.teams.id, narrow.id));
    expect((await room(s)).remaining).toBe(0.3);
    expect((await room(third)).remaining).toBe(9.4);
  });

  it.each(["member", "team"] as const)(
    "refuses to start mock work after the %s monthly cap is exhausted",
    async (layer) => {
      const s = await scope();
      if (layer === "member") await memberLimit(s, 0);
      else await team(s, 0);
      const w = await workspace(s, { engine: "scripted" }, "done");
      await ctx.db.transaction(async (db) => {
        const draft = await forEngine(db, s.accountId, w.id);
        draft!.status = "starting";
        draft!.schedule("plan", 0);
        await draft!.commit(db);
      });
      const stopped = await storedWorkspace(w.id);
      expect(stopped.status).toBe("paused");
      expect(stopped.body).toMatchObject({ pauseReason: "limit", progress: "Stopped at limit" });
      const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, w.id));
      expect(
        events.some((e) => e.text.includes(`${layer === "member" ? "Member" : "Team"} monthly budget reached.`)),
      ).toBe(true);
      expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.accountId, s.accountId))).toEqual([]);
    },
  );

  it("bounds persisted mock spend and removes scheduled work at the monthly limit", async () => {
    const s = await scope();
    await memberLimit(s, 0.03);
    await workspace(s, { modelReservation: 0.01 });
    const w = await workspace(s, { engine: "scripted" });
    await ctx.db.transaction(async (db) => {
      const draft = await forEngine(db, s.accountId, w.id);
      draft!.body.usage.model += 0.5;
      draft!.body.usage.compute += 0.5;
      draft!.schedule("plan", 0);
      await draft!.commit(db);
    });
    const saved = await storedWorkspace(w.id);
    expect(saved.status).toBe("paused");
    expect((saved.body as WorkspaceBody).usage).toEqual({ model: 0.02, compute: 0, limit: 10 });
    expect((await room(s)).remaining).toBe(0);
    expect(await ctx.db.select().from(schema.jobs).where(eq(schema.jobs.accountId, s.accountId))).toEqual([]);
  });
});

describe("gateway budget reservations", () => {
  it.each([false, true])(
    "settles a project model failure without retaining an unsent allocation: %s",
    async (uncertain) => {
      const s = await scope();
      await team(s, 1);
      const agent = await productAgent(s);
      const run = await ctx.db.transaction((db) => reserveRun(db, agent, new Date()));
      const runner = vi
        .spyOn(productRunners, "runProductAgent")
        .mockRejectedValue(new productRunners.ChargedRunError("Model failed", uncertain ? 1 : 0, undefined, uncertain));
      vi.stubEnv("MODEL_MODE", "live");
      try {
        await ctx.db.transaction((db) => executeProductRun(db, { accountId: s.accountId, payload: { runId: run.id } }));
        const [finished] = await ctx.db
          .select()
          .from(schema.productAgentRuns)
          .where(eq(schema.productAgentRuns.id, run.id));
        expect(finished).toMatchObject({ status: uncertain ? "uncertain" : "failed", costUsd: uncertain ? 1 : 0 });
        expect((await room(s)).remaining).toBe(uncertain ? 0 : 1);
      } finally {
        runner.mockRestore();
        vi.unstubAllEnvs();
      }
    },
  );

  it.each(["workspace", "automation", "member", "team"] as const)(
    "uses the tightest %s limit even when all four apply",
    async (layer) => {
      const s = await scope();
      await memberLimit(s, layer === "member" ? 0.1 : 0.4);
      await team(s, layer === "team" ? 0.1 : 0.5);
      const w = await workspace(s, {
        usage: { model: 0, compute: 0, limit: layer === "workspace" ? 0.1 : 0.6 },
        automationBudget: {
          automationId: randomUUID(),
          runId: randomUUID(),
          spent: 0,
          limit: layer === "automation" ? 0.1 : 0.7,
        },
      });
      const limitReason = {
        workspace: "Workspace spending limit reached.",
        automation: "Automation run budget reached.",
        member: "Member monthly budget reached.",
        team: "Team monthly budget reached.",
      }[layer];
      expect(await canSpend(ctx.db, w.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.1, limitReason });
      await charge(w.id, 0.1);
      const saved = await storedWorkspace(w.id);
      expect(["paused", "done"]).toContain(saved.status);
      expect((saved.body as WorkspaceBody).usage.model).toBe(0.1);
      const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, w.id));
      const reason = {
        member: /Member monthly budget reached/,
        team: /Team monthly budget reached/,
        workspace: /Spending limit of/,
        automation: /Automation stopped/,
      }[layer];
      expect(events.some((e) => reason.test(e.text))).toBe(true);
    },
  );

  it.each(["member", "team"] as const)(
    "serializes concurrent %s allocations and releases unused budget after recorded usage",
    async (layer) => {
      const s = await scope();
      if (layer === "member") await memberLimit(s, 1);
      else await team(s, 1);
      const first = await workspace(s);
      const other = layer === "team" ? await teammate(s) : await project(s.accountId, s.ownerUserId);
      const second = await workspace(other);
      const results = await Promise.all([canSpend(ctx.db, first.id, true), canSpend(ctx.db, second.id, true)]);
      const granted = results.findIndex((r) => r.ok);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results[granted]).toMatchObject({ ok: true, maxCostUsd: 1 });
      expect(results[1 - granted]).toMatchObject({ ok: false, status: 402 });
      const ids = [first.id, second.id];
      expect(await canSpend(ctx.db, ids[granted]!, true)).toMatchObject({ ok: false, status: 409 });
      await charge(ids[granted]!, 0.2);
      expect((await storedWorkspace(ids[granted]!)).body).not.toHaveProperty("modelReservation");
      await ctx.db
        .update(schema.agentWorkspaces)
        .set({ status: "running" })
        .where(eq(schema.agentWorkspaces.id, ids[1 - granted]!));
      expect(await canSpend(ctx.db, ids[1 - granted]!, true)).toMatchObject({ ok: true, maxCostUsd: 0.8 });
      const ledger = await ctx.db
        .select()
        .from(schema.memberSpend)
        .where(eq(schema.memberSpend.accountId, s.accountId));
      expect(ledger.map((r) => r.amount)).toEqual([0.2]);
    },
  );

  it.each(["member", "team"] as const)(
    "returns the exhausted %s reason and stops live work without changing its AI source",
    async (layer) => {
      const s = await scope();
      if (layer === "member") await memberLimit(s, 0);
      else await team(s, 0);
      const w = await workspace(s);
      expect(await canSpend(ctx.db, w.id, true)).toMatchObject({
        ok: false,
        status: 402,
        message: `Stopped at limit. ${layer === "member" ? "Member" : "Team"} monthly budget reached.`,
      });
      const stopped = await storedWorkspace(w.id);
      expect(stopped.status).toBe("paused");
      expect(stopped.body).toMatchObject({ progress: "Stopped at limit", aiAccess: { source: "veltic", session: 1 } });
      expect((stopped.body as WorkspaceBody).usage.model).toBe(0);
    },
  );

  it("stops a request that cannot fit its allocation without charging or retaining unused budget", async () => {
    const s = await scope();
    await memberLimit(s, 0.01);
    const w = await workspace(s);
    const allocation = await canSpend(ctx.db, w.id, true);
    expect(allocation).toMatchObject({ ok: true, maxCostUsd: 0.01, limitReason: "Member monthly budget reached." });
    if (!allocation.ok) throw new Error("Expected a budget allocation");
    await recordSpend(
      ctx.db,
      w.id,
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 },
      allocation.limitReason,
    );
    const stopped = await storedWorkspace(w.id);
    expect(stopped.status).toBe("paused");
    expect(stopped.body).toMatchObject({
      pauseReason: "limit",
      progress: "Stopped at limit",
      usage: { model: 0 },
      live: { turn: "idle" },
    });
    expect(stopped.body).not.toHaveProperty("modelReservation");
    const events = await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, w.id));
    expect(events.some((e) => e.text === "Stopped at limit. Member monthly budget reached.")).toBe(true);
    expect(await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.accountId, s.accountId))).toEqual(
      [],
    );
    const other = await workspace(s);
    expect(await canSpend(ctx.db, other.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.01 });
  });

  it.each(["modelReservation", "inFlight"] as const)(
    "retains a workspace with an outstanding %s until its charge is settled, then preserves spend after deletion",
    async (allocation) => {
      const s = await scope();
      await memberLimit(s, 1);
      const body: Partial<WorkspaceBody> =
        allocation === "modelReservation"
          ? { modelReservation: 0.5 }
          : {
              automationBudget: {
                automationId: randomUUID(),
                runId: randomUUID(),
                limit: 0.5,
                spent: 0,
                inFlight: 0.5,
                inFlightUntil: Date.now() + 300_000,
              },
            };
      const w = await workspace(s, body);
      const deletion = () =>
        ctx.db.transaction((db) =>
          remove(
            { db, accountId: s.accountId, userId: s.ownerUserId },
            { workspaceId: w.id, expectedRevision: w.revision },
          ),
        );
      await expect(deletion()).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("unresolved model allocation"),
      });
      expect((await storedWorkspace(w.id)).body).toMatchObject(body);
      await charge(w.id, 0.2);
      expect(await deletion()).toMatchObject({ id: w.id, projectId: s.projectId });
      expect(await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, w.id))).toEqual([]);
      const ledger = await ctx.db
        .select()
        .from(schema.memberSpend)
        .where(eq(schema.memberSpend.accountId, s.accountId));
      expect(ledger).toEqual([expect.objectContaining({ ownerUserId: s.ownerUserId, workspaceId: null, amount: 0.2 })]);
      expect((await room(s)).remaining).toBe(0.8);
    },
  );
});

async function automation(s: Scope, perRun = 1) {
  const w = await workspace(s, {}, "done");
  const [row] = await ctx.db
    .insert(schema.automations)
    .values({
      ...s,
      workspaceId: w.id,
      body: {
        when: { kind: "trigger", event: "webhook", repo: "", label: "", hook: "budget" },
        prompt: "Check the app.",
        perRun,
        cap: 2,
        report: "attention",
        status: "active",
        nextRun: null,
        spent: {},
        runs: [],
      },
    })
    .returning();
  return { row: row!, workspace: w };
}
async function fire(s: Scope, automationId: string) {
  const sourceEventId = randomUUID();
  await ctx.db.transaction((db) =>
    settingsJobs["settings.automationEvent"]!(db, {
      accountId: s.accountId,
      payload: { automationId, kind: "webhook", sourceEventId },
    }),
  );
  return (
    await ctx.db
      .select()
      .from(schema.automationRuns)
      .where(
        and(
          eq(schema.automationRuns.automationId, automationId),
          eq(schema.automationRuns.sourceEventId, sourceEventId),
        ),
      )
  )[0]!;
}

describe("automation and project-agent allocations", () => {
  it.each(["member", "team"] as const)(
    "reserves the remaining %s budget for an automation and reports its limit reason",
    async (layer) => {
      const s = await scope();
      if (layer === "member") await memberLimit(s, 0.2);
      else await team(s, 0.2);
      const a = await automation(s);
      const run = await fire(s, a.row.id);
      expect(run).toMatchObject({ outcome: "running", reservedMicros: 200_000 });
      expect(await canSpend(ctx.db, a.workspace.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.2 });
      await charge(a.workspace.id, 0.2);
      await ctx.db.transaction((db) =>
        settingsJobs["settings.automationRun"]!(db, {
          accountId: s.accountId,
          payload: { automationId: a.row.id, runId: run.id },
        }),
      );
      const [finished] = await ctx.db.select().from(schema.automationRuns).where(eq(schema.automationRuns.id, run.id));
      expect(finished).toMatchObject({ outcome: "limit", reservedMicros: 0, costMicros: 200_000 });
      const [stored] = await ctx.db.select().from(schema.automations).where(eq(schema.automations.id, a.row.id));
      expect(stored!.body).toMatchObject({
        runs: [
          expect.objectContaining({
            summary: "Stopped at limit",
            reason: `${layer === "member" ? "Member" : "Team"} monthly budget reached.`,
          }),
        ],
      });
      const next = await automation(s);
      expect(await fire(s, next.row.id)).toMatchObject({ outcome: "limit", reservedMicros: 0, costMicros: 0 });
    },
  );

  it("shares a team allocation between private automations and project agents without double-counting model calls", async () => {
    const s = await scope();
    await team(s, 0.6);
    const a = await automation(s, 0.2);
    expect(await fire(s, a.row.id)).toMatchObject({ outcome: "running", reservedMicros: 200_000 });
    expect(await canSpend(ctx.db, a.workspace.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.2 });
    const agent = await productAgent(s);
    const run = await ctx.db.transaction((db) => reserveRun(db, agent, new Date()));
    expect(run).toMatchObject({ status: "queued", reservedUsd: 0.4 });
    const w = await workspace(s);
    expect(await canSpend(ctx.db, w.id, true)).toMatchObject({
      ok: false,
      status: 402,
      message: "Stopped at limit. Team monthly budget reached.",
    });
    const next = await productAgent(s);
    const blocked = await ctx.db.transaction((db) => reserveRun(db, next, new Date()));
    expect(blocked).toMatchObject({
      status: "stopped",
      reservedUsd: 0,
      summary: "Stopped at limit. Team monthly budget reached.",
    });
  });

  it("honors a project agent's own monthly cap, releases unused reservations and stops at the cap", async () => {
    const s = await scope();
    await team(s, 1);
    const agent = await productAgent(s, 0.05);
    const first = await ctx.db.transaction((db) => reserveRun(db, agent, new Date()));
    expect(first).toMatchObject({ status: "queued", reservedUsd: 0.05 });
    await ctx.db.transaction((db) => executeProductRun(db, { accountId: s.accountId, payload: { runId: first.id } }));
    const [finished] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, first.id));
    expect(finished).toMatchObject({ status: "succeeded", costUsd: 0.03 });
    expect((await room(s)).remaining).toBe(0.97);
    const second = await ctx.db.transaction((db) => reserveRun(db, agent, new Date(first.scheduledFor.getTime() + 1)));
    expect(second).toMatchObject({ status: "queued", reservedUsd: 0.02 });
    await ctx.db.transaction((db) => executeProductRun(db, { accountId: s.accountId, payload: { runId: second.id } }));
    const [updatedAgent] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.id, agent.id));
    const blocked = await ctx.db.transaction((db) =>
      reserveRun(db, updatedAgent!, new Date(first.scheduledFor.getTime() + 2)),
    );
    expect(blocked).toMatchObject({ status: "stopped", reservedUsd: 0, summary: "Stopped at limit" });
    expect((await room(s)).remaining).toBe(0.95);
  });

  it("rechecks a reduced team cap before dispatching a queued project run", async () => {
    const s = await scope();
    const t = await team(s, 1);
    const agent = await productAgent(s);
    const run = await ctx.db.transaction((db) => reserveRun(db, agent, new Date()));
    expect(run).toMatchObject({ status: "queued", reservedUsd: 1 });
    await ctx.db
      .update(schema.teams)
      .set({ settings: { monthlyBudget: 0 } })
      .where(eq(schema.teams.id, t.id));
    await ctx.db.transaction((db) => executeProductRun(db, { accountId: s.accountId, payload: { runId: run.id } }));
    const [stopped] = await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, run.id));
    expect(stopped).toMatchObject({
      status: "stopped",
      reservedUsd: 0,
      costUsd: 0,
      summary: "Stopped at limit. Team monthly budget reached.",
    });
    expect(
      await ctx.db.select().from(schema.productSuggestions).where(eq(schema.productSuggestions.agentId, agent.id)),
    ).toEqual([]);
  });

  it("dates new charges on an older project run in the current month and retains actual spend when it completes", async () => {
    const s = await scope();
    await team(s, 1);
    const agent = await productAgent(s, 0.8);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const priorMonth = new Date(monthStart.getTime() - 1);
    const [run] = await ctx.db
      .insert(schema.productAgentRuns)
      .values({
        accountId: s.accountId,
        projectId: s.projectId,
        agentId: agent.id,
        settings: agent.settings,
        createdAt: priorMonth,
        scheduledFor: priorMonth,
        status: "running",
        reservedUsd: 0.6,
      })
      .returning();
    expect((await room(s)).remaining).toBe(0.4);
    await ctx.db.update(schema.productAgentRuns).set({ costUsd: 0.2 }).where(eq(schema.productAgentRuns.id, run!.id));
    expect((await room(s)).remaining).toBe(0.4);
    await ctx.db.update(schema.productAgentRuns).set({ costUsd: 0.3 }).where(eq(schema.productAgentRuns.id, run!.id));
    await ctx.db.update(schema.productAgentRuns).set({ costUsd: 0.3 }).where(eq(schema.productAgentRuns.id, run!.id));
    expect((await room(s)).remaining).toBe(0.4);
    const ledger = await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.productRunId, run!.id));
    expect(ledger).toHaveLength(2);
    expect(
      ledger.every(
        (entry) =>
          entry.createdAt >= monthStart && entry.ownerUserId === agent.serviceUserId && entry.source === "metered",
      ),
    ).toBe(true);
    expect(ledger.reduce((total, entry) => total + entry.amount, 0)).toBeCloseTo(0.3, 6);
    const currentCard = await scorecard(ctx.db, agent);
    expect(currentCard.monthlySpentUsd).toBeCloseTo(0.3, 6);
    expect(currentCard.monthlyReservedUsd).toBeCloseTo(0.3, 6);
    expect(await scorecard(ctx.db, agent, priorMonth)).toMatchObject({ monthlySpentUsd: 0, monthlyReservedUsd: 0.3 });
    const overlap = await ctx.db.transaction((db) => reserveRun(db, agent, new Date(priorMonth.getTime() - 1)));
    expect(overlap).toMatchObject({ status: "queued", reservedUsd: 0.2 });
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ status: "stopped", reservedUsd: 0, completedAt: new Date() })
      .where(eq(schema.productAgentRuns.id, overlap.id));
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ status: "succeeded", completedAt: new Date() })
      .where(eq(schema.productAgentRuns.id, run!.id));
    expect((await room(s)).remaining).toBe(0.7);
    expect((await room(s, priorMonth)).remaining).toBe(1);
    const completedCard = await scorecard(ctx.db, agent);
    expect(completedCard.monthlySpentUsd).toBeCloseTo(0.3, 6);
    expect(completedCard.monthlyReservedUsd).toBe(0);
    const next = await ctx.db.transaction((db) => reserveRun(db, agent, new Date()));
    expect(next).toMatchObject({ status: "queued", reservedUsd: 0.5 });
    const w = await workspace(s);
    expect(await canSpend(ctx.db, w.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.2 });
  });

  it("retains a paused automation's in-flight allocation and attributes settlement to its original run", async () => {
    const s = await scope();
    await team(s, 1);
    const a = await automation(s, 0.2);
    const original = await fire(s, a.row.id);
    expect(await canSpend(ctx.db, a.workspace.id, true)).toMatchObject({ ok: true, maxCostUsd: 0.2 });
    const active = await storedWorkspace(a.workspace.id);
    await ctx.db.transaction((db) =>
      pause(
        { db, accountId: s.accountId, userId: s.ownerUserId },
        { workspaceId: active.id, expectedRevision: active.revision },
      ),
    );
    const complete = () =>
      ctx.db.transaction((db) =>
        settingsJobs["settings.automationRun"]!(db, {
          accountId: s.accountId,
          payload: { automationId: a.row.id, runId: original.id },
        }),
      );
    await complete();
    const [heldRun] = await ctx.db
      .select()
      .from(schema.automationRuns)
      .where(eq(schema.automationRuns.id, original.id));
    expect(heldRun).toMatchObject({ outcome: "running", reservedMicros: 200_000, costMicros: 0 });
    expect((await storedWorkspace(a.workspace.id)).body).toMatchObject({
      modelReservation: 0.2,
      automationBudget: { runId: original.id, inFlight: 0.2, spent: 0 },
    });
    const replacement = await fire(s, a.row.id);
    expect(replacement).toMatchObject({ outcome: "waiting", reservedMicros: 0, costMicros: 0 });
    expect((await storedWorkspace(a.workspace.id)).body).toMatchObject({ automationBudget: { runId: original.id } });
    expect((await room(s)).remaining).toBe(0.8);
    await charge(a.workspace.id, 0.07);
    await complete();
    const [finished] = await ctx.db
      .select()
      .from(schema.automationRuns)
      .where(eq(schema.automationRuns.id, original.id));
    expect(finished).toMatchObject({ outcome: "stopped", reservedMicros: 0, costMicros: 70_000 });
    const [waiting] = await ctx.db
      .select()
      .from(schema.automationRuns)
      .where(eq(schema.automationRuns.id, replacement.id));
    expect(waiting).toMatchObject({ outcome: "waiting", reservedMicros: 0, costMicros: 0 });
    const settled = await storedWorkspace(a.workspace.id);
    expect(settled.body).not.toHaveProperty("modelReservation");
    expect(settled.body).not.toHaveProperty("automationBudget");
    const ledger = await ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.accountId, s.accountId));
    expect(ledger).toEqual([expect.objectContaining({ workspaceId: a.workspace.id, amount: 0.07 })]);
    expect((await room(s)).remaining).toBe(0.93);
    const next = await fire(s, a.row.id);
    expect(next).toMatchObject({ outcome: "running", reservedMicros: 200_000, costMicros: 0 });
    expect((await storedWorkspace(a.workspace.id)).body).toMatchObject({
      automationBudget: { runId: next.id, spent: 0 },
    });
    expect((await room(s)).remaining).toBe(0.73);
  });

  it("backfills an older product cost once and dates only its later increase as current metered spend", async () => {
    const s = await scope();
    await team(s, 1);
    const agent = await productAgent(s);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const priorMonth = new Date(monthStart.getTime() - 1);
    await ctx.db.execute(sql`drop trigger record_product_agent_spend on product_agent_runs`);
    try {
      const [run] = await ctx.db
        .insert(schema.productAgentRuns)
        .values({
          accountId: s.accountId,
          projectId: s.projectId,
          agentId: agent.id,
          settings: agent.settings,
          createdAt: priorMonth,
          scheduledFor: priorMonth,
          status: "succeeded",
          costUsd: 0.4,
        })
        .returning();
      const entries = () =>
        ctx.db.select().from(schema.memberSpend).where(eq(schema.memberSpend.productRunId, run!.id));
      expect(await entries()).toEqual([]);
      await installBudgetData(ctx.db);
      await installBudgetData(ctx.db);
      expect(await entries()).toEqual([
        expect.objectContaining({
          source: "baseline",
          amount: 0.4,
          createdAt: priorMonth,
          ownerUserId: agent.serviceUserId,
        }),
      ]);
      expect((await room(s)).remaining).toBe(1);
      await ctx.db.update(schema.productAgentRuns).set({ costUsd: 0.6 }).where(eq(schema.productAgentRuns.id, run!.id));
      const ledger = await entries();
      expect(ledger).toHaveLength(2);
      const metered = ledger.filter((entry) => entry.source === "metered");
      expect(metered).toHaveLength(1);
      expect(metered[0]!.amount).toBeCloseTo(0.2, 6);
      expect(metered[0]!.createdAt >= monthStart).toBe(true);
      expect((await room(s)).remaining).toBe(0.8);
      expect((await scorecard(ctx.db, agent)).monthlySpentUsd).toBeCloseTo(0.2, 6);
    } finally {
      await installBudgetData(ctx.db);
    }
  });
});
