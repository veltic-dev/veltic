import { liveMode } from "@veltic/agents";
import { schema } from "@veltic/db";
import { contracts, sandboxRates, type ComputePlacement, type OrganizationUsage } from "@veltic/shared";
import { and, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import { op, type OpCtx } from "../op.ts";
import { asQuery, t } from "../procedures.ts";

/* Organization usage for billing administrators (organization.spend). Totals only: no agent
   names, prompts or activity. Dollars come from the spend ledger the gateway meters; official
   CLIs report tokens their own plans pay for; compute is the sandboxes' current state, because
   past run time is not recorded. */
const { memberSpend, agentWorkspaces, agentEvents, sandboxes, accountMembers, teams } = schema;
const round = (n: number) => Math.round(n * 10_000) / 10_000;
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

export const monthRange = (now = new Date()) => ({
  start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
});

async function ledger(ctx: OpCtx, start: Date, end: Date, live: boolean) {
  const rows = await ctx.db
    .select({
      amount: memberSpend.amount,
      source: memberSpend.source,
      workspaceId: memberSpend.workspaceId,
      productRunId: memberSpend.productRunId,
      engine: sql<string | null>`${agentWorkspaces.body}->>'engine'`,
    })
    .from(memberSpend)
    .leftJoin(
      agentWorkspaces,
      and(eq(agentWorkspaces.id, memberSpend.workspaceId), eq(agentWorkspaces.accountId, memberSpend.accountId)),
    )
    .where(
      and(eq(memberSpend.accountId, ctx.accountId), gte(memberSpend.createdAt, start), lt(memberSpend.createdAt, end)),
    );
  const totals = { agents: 0, desks: 0, other: 0, simulated: 0, historical: false };
  for (const row of rows) {
    const amount = num(row.amount);
    if (!live || (row.workspaceId && row.engine !== "live")) totals.simulated += amount;
    else if (row.workspaceId) totals.agents += amount;
    else if (row.productRunId) totals.desks += amount;
    else totals.other += amount;
    if (row.source === "baseline" && live && (!row.workspaceId || row.engine === "live")) totals.historical = true;
  }
  return totals;
}

/* Gateway calls made with a member's own provider key: recorded as model_usage events. */
async function ownKeySpend(ctx: OpCtx, start: Date, end: Date) {
  const [row] = await ctx.db
    .select({ total: sql<number>`coalesce(sum((${agentEvents.data}->>'costUsd')::double precision), 0)` })
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.accountId, ctx.accountId),
        eq(agentEvents.kind, "model_usage"),
        sql`${agentEvents.data}->>'billing' = 'your key'`,
        gte(agentEvents.createdAt, start),
        lt(agentEvents.createdAt, end),
      ),
    );
  return num(Number(row?.total));
}

async function harness(ctx: OpCtx) {
  const rows = await ctx.db
    .select({
      tokens: sql<unknown>`${agentWorkspaces.body}->'live'->'cli'->'tokens'`,
      telemetry: sql<string | null>`${agentWorkspaces.body}->'live'->'cli'->'telemetry'->>'status'`,
    })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        sql`${agentWorkspaces.body}->>'engine' = 'live'`,
        sql`${agentWorkspaces.body}->'live'->'cli' is not null`,
      ),
    );
  const tokens = { input: 0, output: 0, cacheRead: 0 };
  for (const row of rows) {
    const reported = (row.tokens ?? {}) as Record<string, unknown>;
    tokens.input += num(reported.input);
    tokens.output += num(reported.output);
    tokens.cacheRead += num(reported.cacheRead);
  }
  return { agents: rows.length, unmetered: rows.filter((r) => r.telemetry === "unmetered").length, tokens };
}

export async function computeByPlacement(ctx: OpCtx, env = process.env): Promise<ComputePlacement[]> {
  const rows = await ctx.db
    .select({ driver: sandboxes.driver, state: sandboxes.state, count: sql<number>`count(*)::int` })
    .from(sandboxes)
    .where(eq(sandboxes.accountId, ctx.accountId))
    .groupBy(sandboxes.driver, sandboxes.state);
  const byDriver = new Map<string, ComputePlacement>();
  for (const row of rows) {
    const entry = byDriver.get(row.driver) ?? { driver: row.driver, running: 0, stopped: 0, hourly: null };
    if (row.state === "running") entry.running += Number(row.count);
    else entry.stopped += Number(row.count);
    byDriver.set(row.driver, entry);
  }
  return [...byDriver.values()]
    .map((entry) => {
      if (entry.driver !== "fly") return entry;
      const rate = sandboxRates({
        driver: "fly",
        region: env.FLY_REGION,
        memoryMb: Number(env.FLY_SANDBOX_MEMORY_MB) || undefined,
      });
      return { ...entry, hourly: round(rate.hourly * entry.running) };
    })
    .sort((a, b) => a.driver.localeCompare(b.driver));
}

async function limits(ctx: OpCtx) {
  const [members] = await ctx.db
    .select({ count: sql<number>`count(*)::int` })
    .from(accountMembers)
    .where(and(eq(accountMembers.accountId, ctx.accountId), isNotNull(accountMembers.monthlyLimit)));
  const teamRows = await ctx.db.select({ settings: teams.settings }).from(teams).where(eq(teams.accountId, ctx.accountId));
  return {
    members: Number(members?.count ?? 0),
    teams: teamRows.filter((row) => row.settings.monthlyBudget != null).length,
  };
}

export async function organizationUsage(ctx: OpCtx, now = new Date()): Promise<OrganizationUsage> {
  const live = liveMode();
  const { start, end } = monthRange(now);
  const spend = await ledger(ctx, start, end, live);
  const agentsOwnKeys = live ? Math.min(spend.agents, await ownKeySpend(ctx, start, end)) : 0;
  return {
    month: start.toISOString().slice(0, 7),
    mode: live ? "live" : "mock",
    selfHost: Boolean(process.env.VELTIC_DOMAIN),
    metered: {
      total: round(spend.agents + spend.desks + spend.other),
      agents: round(spend.agents),
      agentsOwnKeys: round(agentsOwnKeys),
      desks: round(spend.desks),
      other: round(spend.other),
      includesHistoricalEstimate: spend.historical,
    },
    simulated: round(spend.simulated),
    harness: live ? await harness(ctx) : { agents: 0, unmetered: 0, tokens: { input: 0, output: 0, cacheRead: 0 } },
    compute: live ? await computeByPlacement(ctx) : [],
    limits: await limits(ctx),
  };
}

export const usageOps = {
  organizationUsage: op(contracts.organizationUsage, (ctx) => organizationUsage(ctx)),
};

export const usageRouter = t.router({
  organization: asQuery(usageOps.organizationUsage),
});
