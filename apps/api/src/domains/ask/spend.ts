import { budgetDollars, monthlyBudgetRoom, schema } from "@veltic/db";
import type { MeteredUsage, SpendScope } from "@veltic/gateway";
import { and, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";

export const ASK_TURN_CAP_USD = 0.02;

/* A reservation is already visible to every monthly-budget reader. If the process dies,
   its conservative charge stays held; a completed call settles the same row to usage. */
export function askSpendScope(ctx: OpCtx, projectScope: string | null | (() => string | null)): SpendScope {
  let spent = 0;
  let held: { id: string; bound: number } | undefined;
  return {
    label: "ask",
    reserve: () =>
      ctx.db.transaction(async (tx) => {
        const projectId = typeof projectScope === "function" ? projectScope() : projectScope;
        const room = await monthlyBudgetRoom(tx, { accountId: ctx.accountId, ownerUserId: ctx.userId, projectId });
        if (held) return { ok: false, status: 409, message: "An Ask model call is already in progress." };
        const maxCostUsd = budgetDollars(Math.min(ASK_TURN_CAP_USD - spent, room.remaining));
        if (maxCostUsd <= 0)
          return { ok: false, status: 402, message: room.reason || "Ask turn spending limit reached." };
        const [row] = await tx
          .insert(schema.memberSpend)
          .values({
            accountId: ctx.accountId,
            ownerUserId: ctx.userId,
            projectId,
            amount: maxCostUsd,
          })
          .returning({ id: schema.memberSpend.id });
        held = { id: row!.id, bound: maxCostUsd };
        return { ok: true, maxCostUsd };
      }),
    record: async (usage: MeteredUsage) => {
      const reservation = held;
      if (!reservation) throw new Error("Ask usage has no reservation.");
      const amount = Math.max(0, Math.min(reservation.bound, usage.costUsd));
      await ctx.db
        .update(schema.memberSpend)
        .set({ amount })
        .where(
          and(
            eq(schema.memberSpend.id, reservation.id),
            eq(schema.memberSpend.accountId, ctx.accountId),
            eq(schema.memberSpend.ownerUserId, ctx.userId),
          ),
        );
      spent += amount;
      held = undefined;
    },
  };
}
