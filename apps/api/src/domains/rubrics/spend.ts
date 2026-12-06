import { monthlyBudgetRoom, schema, type Executor } from "@veltic/db";
import type { SpendScope } from "@veltic/gateway";
import { RUBRIC_GRADE_CAP_USD, type RubricCheck, type RubricGrade } from "@veltic/shared";
import { and, eq } from "drizzle-orm";

export const rubricServiceUserId = (projectId: string) => `rubric-${projectId}`;
export interface RubricSpendIdentity {
  accountId: string;
  projectId: string;
  shareId: string;
  candidate: string;
  snapshotShas: Record<string, string>;
}

export function rubricSpendScope(
  db: Executor,
  scope: RubricSpendIdentity,
  rubric: RubricCheck,
  requestingUserId: string,
): SpendScope & {
  finish(result?: RubricGrade): Promise<void>;
  recover(): Promise<RubricGrade | null>;
} {
  let reserved = false;
  let initialized = false;
  let failed = false;
  let unsettled = false;
  let callAllowance = 0;
  const table = schema.rubricGradeRuns;
  const condition = and(eq(table.id, rubric.runId), eq(table.accountId, scope.accountId));
  const charge = async (tx: Executor, amount: number) => {
    if (amount <= 0) return;
    const ownerUserId = rubricServiceUserId(scope.projectId);
    await tx
      .insert(schema.user)
      .values({
        id: ownerUserId,
        name: "Project rubric checks",
        email: `${ownerUserId}@service.veltic.invalid`,
      })
      .onConflictDoNothing();
    await tx.insert(schema.memberSpend).values({
      accountId: scope.accountId,
      projectId: scope.projectId,
      ownerUserId,
      budgetUserId: requestingUserId,
      amount,
      source: "metered",
    });
  };
  const settleUnknown = async () => {
    const costUsd = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(table).where(condition).for("update");
      if (!current) return null;
      if (current.status !== "running") return current.costUsd;
      await charge(tx, Math.max(0, current.reservedUsd - current.costUsd));
      await tx.update(table).set({ costUsd: current.reservedUsd, status: "uncertain" }).where(condition);
      return current.reservedUsd;
    });
    if (costUsd !== null) rubric.costUsd = costUsd;
    return costUsd !== null;
  };
  return {
    label: `rubric:${scope.shareId}:run:${rubric.runId}`,
    async recover() {
      const [run] = await db.select().from(table).where(condition);
      if (!run) return null;
      rubric.costUsd = run.costUsd;
      if (run.status === "succeeded" && run.result) return run.result;
      if (run.status === "running") {
        // Dispatch may already have reached the provider. Charge the bound and never dispatch this run twice.
        await settleUnknown();
      }
      throw new Error("A previous grading attempt was interrupted. Re-grade to start a new capped run.");
    },
    async reserve() {
      const cap = Math.min(rubric.capUsd, RUBRIC_GRADE_CAP_USD);
      if (reserved || failed || rubric.costUsd >= cap - 1e-12)
        return { ok: false, status: 402, message: "The rubric grading limit was reached." };
      reserved = true;
      try {
        const allowance = await db.transaction(async (tx) => {
          const room = await monthlyBudgetRoom(tx, {
            ...scope,
            ownerUserId: requestingUserId,
            rubricRunId: rubric.runId,
          });
          let [current] = await tx.select().from(table).where(condition).for("update");
          if (current && !initialized) throw new Error("This grade was already dispatched.");
          if (!current) {
            const remaining = Math.min(cap, room.remaining);
            if (remaining <= 1e-12) throw new Error(room.reason || "The rubric grading limit was reached.");
            [current] = await tx
              .insert(table)
              .values({
                id: rubric.runId,
                ...scope,
                requestedByUserId: requestingUserId,
                reservedUsd: remaining,
              })
              .returning();
          }
          if (!current || current.status !== "running") throw new Error("The rubric grading allocation is closed.");
          initialized = true;
          rubric.costUsd = current.costUsd;
          return Math.max(0, Math.min(current.reservedUsd - current.costUsd, room.remaining));
        });
        if (allowance <= 1e-12) throw new Error("The rubric grading limit was reached.");
        callAllowance = allowance;
        return { ok: true, maxCostUsd: allowance };
      } catch {
        reserved = false;
        failed = true;
        return { ok: false, status: 402, message: "The project budget or rubric grading limit was reached." };
      }
    },
    async record(usage) {
      unsettled ||= reserved;
      try {
        if (!reserved || !Number.isFinite(usage.costUsd) || usage.costUsd < 0)
          throw new Error("Invalid rubric grading charge.");
        const costUsd = await db.transaction(async (tx) => {
          const [current] = await tx.select().from(table).where(condition).for("update");
          if (!current || current.status !== "running") throw new Error("The rubric grading allocation is closed.");
          const available = Math.max(0, Math.min(callAllowance, current.reservedUsd - current.costUsd));
          const charged = Math.min(available, usage.costUsd);
          await charge(tx, charged);
          const next = current.costUsd + charged;
          await tx.update(table).set({ costUsd: next }).where(condition);
          return next;
        });
        rubric.costUsd = costUsd;
        unsettled = false;
        if (usage.costUsd > callAllowance + 1e-9) throw new Error("The rubric grader exceeded its limit.");
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        reserved = false;
      }
    },
    async finish(result) {
      if (!initialized || unsettled || reserved) {
        const allocation = await settleUnknown();
        unsettled = false;
        reserved = false;
        if (result && allocation) throw new Error("The rubric grading charge could not be confirmed.");
        return;
      }
      await db
        .update(table)
        .set({ status: result ? "succeeded" : "failed", result: result ?? null })
        .where(and(condition, eq(table.status, "running")));
    },
  };
}
