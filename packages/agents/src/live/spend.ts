import { budgetDollars, monthlyBudgetRoom, schema, type Db } from "@veltic/db";
import { GatewayBudgetError, reserveUsd } from "@veltic/gateway";
import type { WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { forEngine } from "../store.ts";
import { meterSpendExact } from "./meter.ts";
import { redactWorkspaceData } from "../redaction.ts";

/* What the gateway bills: each model call's cost lands on the workspace that made it, and
   crossing the spending limit pauses the agent (its app processes keep running). */
const { agentWorkspaces } = schema;

export interface Spend {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  served?: string;
  deployment?: string;
  billing?: "your key";
}

/* Whether a workspace may make another model call right now. */
export async function canSpend(db: Db, workspaceId: string, reserve = false) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId)).for("update");
    if (!row) return { ok: false as const, status: 404, message: "This workspace no longer exists." };
    const body = row.body as WorkspaceBody;
    if (body.engine !== "live" || row.status !== "running")
      return { ok: false as const, status: 403, message: `The agent is ${row.status}; resume it to continue.` };
    const u = body.usage;
    const budget = body.automationBudget;
    if (body.modelReservation || budget?.inFlight)
      return { ok: false as const, status: 409, message: "This agent already has a model call in progress." };
    const monthly = await monthlyBudgetRoom(tx, { ...row, workspaceId: row.id });
    const workspaceRoom = budgetDollars(u.limit - u.model - u.compute);
    const runRoom = budget ? budgetDollars(budget.limit - budget.spent) : Infinity;
    const remaining = Math.min(workspaceRoom, runRoom, monthly.remaining);
    const tightest =
      monthly.remaining <= Math.min(workspaceRoom, runRoom)
        ? "monthly"
        : runRoom <= workspaceRoom
          ? "run"
          : "workspace";
    const reason =
      tightest === "monthly"
        ? monthly.reason
        : tightest === "run"
          ? (budget?.reason ?? "Automation run budget reached.")
          : "Workspace spending limit reached.";
    const limitName =
      tightest === "monthly"
        ? monthly.reason.startsWith("Team")
          ? "The team's monthly budget"
          : "Your monthly budget"
        : tightest === "run"
          ? "This automation run's budget"
          : "This agent's spending limit";
    if (budget?.stopped || remaining <= 0) {
      const d = await forEngine(tx, row.accountId, row.id);
      if (d) {
        d.status = budget ? "done" : "paused";
        d.body.pauseReason = "limit";
        delete d.body.limitShortfall;
        d.body.progress = "Stopped at limit";
        if (d.body.automationBudget) {
          d.body.automationBudget.stopped = true;
          d.body.automationBudget.reason = reason;
        }
        if (d.body.live) d.body.live.turn = "idle";
        d.event(`Stopped at limit. ${reason}`, "system");
        await d.commit(tx, { bump: false });
      }
      return { ok: false as const, status: 402, message: `Stopped at limit. ${reason}` };
    }
    if (reserve) {
      body.modelReservation = remaining;
      if (budget) {
        budget.inFlight = remaining;
        budget.inFlightUntil = Date.now() + 300_000;
      }
      await tx
        .update(agentWorkspaces)
        .set({ body: await redactWorkspaceData(tx, row, body) })
        .where(eq(agentWorkspaces.id, row.id));
    }
    return { ok: true as const, accountId: row.accountId, maxCostUsd: remaining, limitReason: reason, limitName };
  });
}

/* Why a model call stops the agent. A shortfall is a refusal for the call's reservation: the
   limit is not spent, and the workspace records both amounts so every surface can say so. */
export interface BudgetStop {
  reason: string;
  shortfall?: { leftUsd: number; neededUsd: number };
}

/* Why a call the gateway refused stops the agent. A refusal for the call's reservation is not
   the limit being spent: it says what is left and what the call needed set aside. */
export function budgetStopReason(
  permitted: { limitReason: string; limitName: string },
  error: unknown,
): BudgetStop | undefined {
  if (!(error instanceof GatewayBudgetError)) return undefined;
  if (error.remainingUsd === undefined || error.neededUsd === undefined) return { reason: permitted.limitReason };
  return {
    reason: `${permitted.limitName} has ${reserveUsd(error.remainingUsd, "down")} left, but the next model call needs ${reserveUsd(error.neededUsd, "up")} set aside before it is sent. Veltic sets aside the most a call could cost and charges only what it uses. Raise the limit to continue.`,
    shortfall: { leftUsd: error.remainingUsd, neededUsd: error.neededUsd },
  };
}

/* The progress line of an agent paused because its next call's reservation did not fit. */
export const SHORTFALL_PROGRESS = "Paused · not enough left for the next model call; raise the limit to continue";

export async function recordSpend(db: Db, workspaceId: string, spend: Spend, stopped?: string | BudgetStop) {
  const stop: BudgetStop | undefined = typeof stopped === "string" ? { reason: stopped } : stopped;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .select({ accountId: agentWorkspaces.accountId })
      .from(agentWorkspaces)
      .where(eq(agentWorkspaces.id, workspaceId));
    if (!row) return;
    const d = await forEngine(tx, row.accountId, workspaceId);
    if (!d) return;
    delete d.body.modelReservation;
    if (d.body.automationBudget) {
      delete d.body.automationBudget.inFlight;
      delete d.body.automationBudget.inFlightUntil;
    }
    meterSpendExact(d, spend.costUsd);
    if (stop) {
      d.supersede();
      d.status = d.body.automationBudget ? "done" : "paused";
      d.body.pauseReason = "limit";
      const shortfall = d.body.automationBudget ? undefined : stop.shortfall;
      if (shortfall) d.body.limitShortfall = shortfall;
      else delete d.body.limitShortfall;
      d.body.progress = shortfall ? SHORTFALL_PROGRESS : "Stopped at limit";
      if (d.body.automationBudget) {
        d.body.automationBudget.stopped = true;
        d.body.automationBudget.reason = stop.reason;
      }
      d.event(`Stopped at limit. ${stop.reason}`, "system");
    }
    const live = d.body.live ?? { turn: "idle", steps: 0 };
    const t = live.tokens ?? { input: 0, output: 0, cacheRead: 0 };
    live.tokens = {
      input: t.input + spend.input,
      output: t.output + spend.output,
      cacheRead: t.cacheRead + spend.cacheRead,
    };
    d.body.live = live;
    const billing = spend.billing ?? ((d.body.aiAccess?.source ?? "veltic") === "veltic" ? undefined : "your key");
    d.event(billing ? "Model usage · your key" : "Model usage", "model_usage", {
      ...(billing ? { billing, velticBilledUsd: 0 } : {}),
      served: spend.served ?? live.modelCall?.model ?? d.model,
      deployment: spend.deployment ?? live.modelCall?.deployment,
      input: spend.input,
      output: spend.output,
      cacheRead: spend.cacheRead,
      cacheWrite: spend.cacheWrite,
      costUsd: spend.costUsd,
    });
    if (live.modelCall?.phase !== "unavailable") delete live.modelCall;
    if (stop) live.turn = "idle";
    await d.commit(tx, { bump: false });
  });
}

/* A request owned by the previous API process can never release its reservation itself. */
export async function recoverModelReservation(db: Db, workspaceId: string) {
  const [row] = await db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId));
  const body = row?.body as WorkspaceBody | undefined;
  if (!body?.modelReservation && !body?.automationBudget?.inFlight) return;
  const call = body.live?.modelCall;
  await recordSpend(db, workspaceId, {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: call?.responseStarted ? Math.min(call.boundUsd ?? 0, body.modelReservation ?? Infinity) : 0,
    served: call?.model,
    deployment: call?.deployment,
  });
}
