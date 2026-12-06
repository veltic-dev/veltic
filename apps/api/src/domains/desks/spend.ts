import { schema, type Executor } from "@veltic/db";
import type { SpendScope } from "@veltic/gateway";
import { and, eq } from "drizzle-orm";
import type { DeskRow } from "./access.ts";
import type { RunRow } from "./briefs.ts";

export function deskSpendScope(
  db: Executor,
  desk: DeskRow,
  run: RunRow,
  onRecorded: (total: number) => void = () => {},
): SpendScope & { readonly costUsd: number; settle(total: number): Promise<void> } {
  let costUsd = run.costUsd;
  let pending = Promise.resolve();
  let releaseCall: (() => void) | undefined;
  let failed = false;
  const acquire = async () => {
    const previous = pending;
    let release!: () => void;
    pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    return release;
  };
  const persist = async (amount: number, total = false) => {
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Runner exceeded its reservation.");
    await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(schema.productAgentRuns)
        .where(
          and(
            eq(schema.productAgentRuns.id, run.id),
            eq(schema.productAgentRuns.accountId, desk.accountId),
            eq(schema.productAgentRuns.agentId, desk.id),
          ),
        )
        .for("update");
      if (!current) throw new Error("Desk run is no longer available.");
      const next = total ? Math.max(current.costUsd, amount) : current.costUsd + amount;
      if (next > current.reservedUsd + 1e-9) throw new Error("Runner exceeded its reservation.");
      if (next > current.costUsd) {
        // The existing cost-delta trigger records the matching member_spend entry.
        await tx.update(schema.productAgentRuns).set({ costUsd: next }).where(eq(schema.productAgentRuns.id, run.id));
      }
      costUsd = next;
    });
    onRecorded(costUsd);
  };
  return {
    label: `desk:${desk.id}:run:${run.id}`,
    get costUsd() {
      return costUsd;
    },
    async reserve() {
      const release = await acquire();
      let current: RunRow | undefined;
      try {
        [current] = await db
          .select()
          .from(schema.productAgentRuns)
          .where(
            and(
              eq(schema.productAgentRuns.id, run.id),
              eq(schema.productAgentRuns.agentId, desk.id),
              eq(schema.productAgentRuns.accountId, desk.accountId),
            ),
          );
      } catch (error) {
        release();
        throw error;
      }
      if (
        !current ||
        !["queued", "running"].includes(current.status) ||
        failed ||
        current.costUsd >= current.reservedUsd - 1e-12
      ) {
        release();
        return { ok: false, status: 402, message: "Runner exceeded its reservation." };
      }
      costUsd = current.costUsd;
      onRecorded(costUsd);
      // A run holds one reservation. Serialize calls so none can spend another call's allowance.
      releaseCall = release;
      return { ok: true, maxCostUsd: Math.max(0, current.reservedUsd - costUsd) };
    },
    async record(usage) {
      const release = releaseCall;
      releaseCall = undefined;
      try {
        await persist(usage.costUsd);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        release?.();
      }
    },
    async settle(total) {
      const release = await acquire();
      try {
        await persist(total, true);
      } finally {
        release();
      }
    },
  };
}

export const DESK_MEMORY_ALLOWANCE_USD = 0.001;
export function deskModelScope(scope: SpendScope, allowance = DESK_MEMORY_ALLOWANCE_USD): SpendScope {
  return {
    label: scope.label,
    async reserve() {
      const reservation = await scope.reserve();
      if (!reservation.ok) return reservation;
      const remaining = (reservation.maxCostUsd ?? Infinity) - allowance;
      if (remaining > 1e-12) return { ok: true, maxCostUsd: remaining };
      await scope.record({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      return {
        ok: false,
        status: 402,
        message: "Stopped at limit. The remaining allowance is reserved for finding memory.",
      };
    },
    record: (usage) => scope.record(usage),
  };
}
