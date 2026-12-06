import type { WorkspaceBody } from "@veltic/shared";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import type { Executor } from "./client.ts";
import {
  accountMembers,
  agentWorkspaces,
  memberSpend,
  rubricGradeRuns,
  productAgentRuns,
  productAgents,
  teamProjects,
  teams,
} from "./schema/index.ts";

export interface BudgetScope {
  accountId: string;
  projectId: string | null;
  ownerUserId?: string | null;
  workspaceId?: string;
  productRunId?: string;
  rubricRunId?: string;
}

export const budgetDollars = (value: number) => Math.max(0, Math.floor(value * 1_000_000 + 0.000001) / 1_000_000);

/* Call inside the caller's transaction, after its resource lock. All dispatch paths use
   this account lock before reading and publishing reservations, including mock steps.
   Reads never lock another workspace, avoiding an inverse workspace/account lock order. */
export async function monthlyBudgetRoom(db: Executor, scope: BudgetScope, now = new Date()) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`budget:${scope.accountId}`}, 0))`);
  const [member] = scope.ownerUserId
    ? await db
        .select({ limit: accountMembers.monthlyLimit })
        .from(accountMembers)
        .where(and(eq(accountMembers.accountId, scope.accountId), eq(accountMembers.userId, scope.ownerUserId)))
    : [];
  const grants = await db
    .select({ teamId: teamProjects.teamId, projectId: teamProjects.projectId })
    .from(teamProjects)
    .where(eq(teamProjects.accountId, scope.accountId));
  const applicable = new Set(grants.filter((g) => g.projectId === scope.projectId).map((g) => g.teamId));
  const teamRows = (await db.select().from(teams).where(eq(teams.accountId, scope.accountId))).filter(
    (t) => applicable.has(t.id) && t.settings.monthlyBudget != null,
  );
  if (member?.limit == null && !teamRows.length) return { remaining: Infinity, reason: "" };

  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const spend = await db
    .select()
    .from(memberSpend)
    .where(
      and(
        eq(memberSpend.accountId, scope.accountId),
        gte(memberSpend.createdAt, start),
        lt(memberSpend.createdAt, end),
      ),
    );
  const workspaces = await db
    .select({
      id: agentWorkspaces.id,
      ownerUserId: agentWorkspaces.ownerUserId,
      projectId: agentWorkspaces.projectId,
      body: agentWorkspaces.body,
    })
    .from(agentWorkspaces)
    .where(eq(agentWorkspaces.accountId, scope.accountId));
  const productRuns = await db
    .select({ run: productAgentRuns, ownerUserId: productAgents.ownerUserId })
    .from(productAgentRuns)
    .innerJoin(productAgents, eq(productAgents.id, productAgentRuns.agentId))
    .where(eq(productAgentRuns.accountId, scope.accountId));
  const rubricRuns = await db.select().from(rubricGradeRuns).where(eq(rubricGradeRuns.accountId, scope.accountId));
  const rubric = rubricRuns
    .filter((run) => run.id !== scope.rubricRunId && run.status === "running")
    .map((run) => ({
      projectId: run.projectId,
      amount: Math.max(0, run.reservedUsd - run.costUsd),
    }));
  const held = workspaces
    .filter((w) => w.id !== scope.workspaceId)
    .map((w) => {
      const body = w.body as WorkspaceBody;
      const automation = body.automationBudget;
      // A call is inside its automation allocation, never a second reservation.
      const amount =
        automation && !automation.stopped
          ? Math.max(0, automation.limit - automation.spent)
          : (body.modelReservation ?? 0);
      return { ...w, amount };
    });
  const product = productRuns.map(({ run: r, ownerUserId }) => ({
    projectId: r.projectId,
    ownerUserId,
    amount:
      r.id !== scope.productRunId && ["queued", "running", "uncertain"].includes(r.status)
        ? Math.max(0, r.reservedUsd - r.costUsd)
        : 0,
  }));
  const sum = (rows: { amount: number }[]) => rows.reduce((total, r) => total + r.amount, 0);
  const candidates = [];
  if (member?.limit != null)
    candidates.push({
      remaining: budgetDollars(
        member.limit -
          sum(spend.filter((s) => s.ownerUserId === scope.ownerUserId || s.budgetUserId === scope.ownerUserId)) -
          sum(held.filter((s) => s.ownerUserId === scope.ownerUserId)) -
          sum(product.filter((s) => s.ownerUserId === scope.ownerUserId)) -
          rubricRuns
            .filter((run) => run.requestedByUserId === scope.ownerUserId)
            .reduce(
              (total, run) =>
                total +
                (run.id !== scope.rubricRunId && run.status === "running"
                  ? Math.max(0, run.reservedUsd - run.costUsd)
                  : 0),
              0,
            ),
      ),
      reason: "Member monthly budget reached.",
    });
  for (const team of teamRows) {
    const projects = new Set(grants.filter((g) => g.teamId === team.id).map((g) => g.projectId));
    candidates.push({
      remaining: budgetDollars(
        team.settings.monthlyBudget! -
          sum(spend.filter((s) => s.projectId !== null && projects.has(s.projectId))) -
          sum(held.filter((s) => s.projectId !== null && projects.has(s.projectId))) -
          sum(product.filter((s) => s.projectId !== null && projects.has(s.projectId))) -
          sum(rubric.filter((s) => projects.has(s.projectId))),
      ),
      reason: "Team monthly budget reached.",
    });
  }
  return candidates.reduce((tightest, candidate) => (candidate.remaining < tightest.remaining ? candidate : tightest));
}
