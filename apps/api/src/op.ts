import { authorizeOperation, guardProjectMutation } from "./authorization.ts";
import type { Executor } from "@veltic/db";
import type { AuthContext, OperationContract } from "@veltic/shared";
import type { z } from "zod";

/* A contract paired with its implementation. Kept apart from registry.ts so area files
   can import it without a cycle. */
export type OpCtx = AuthContext & { db: Executor; mutationId?: string };
export type OpInput<C extends OperationContract> = Omit<z.infer<C["input"]>, "idempotencyKey">;
export interface Op<C extends OperationContract = OperationContract> {
  contract: C;
  run: (ctx: OpCtx, input: OpInput<C>) => Promise<z.infer<C["output"]>>;
  ledgerResult?: (result: z.infer<C["output"]>) => z.infer<C["output"]>;
  afterCommit?: (ctx: OpCtx, result: z.infer<C["output"]>) => void | Promise<void>;
}

/* Work that must persist although its operation fails, such as recording that a provider
   rejected a credential. The mutation transaction rolls back, so runMutation runs this on
   the root database afterwards. Queries run outside a transaction and write directly. */
const rollbackWork = new WeakMap<object, (db: Executor) => Promise<unknown>>();
export function afterRollback<E extends Error>(error: E, work: (db: Executor) => Promise<unknown>): E {
  rollbackWork.set(error, work);
  return error;
}
export async function runAfterRollback(error: unknown, db: Executor) {
  const work = typeof error === "object" && error ? rollbackWork.get(error) : undefined;
  if (!work) return;
  try {
    await work(db);
  } catch {
    // The operation's own error is the one to report.
  }
}

export const op = <C extends OperationContract>(contract: C, run: Op<C>["run"]): Op<C> => ({
  contract,
  run: async (ctx, input) => {
    await authorizeOperation(ctx, contract.name, input);
    await guardProjectMutation(ctx, contract, input);
    return run(ctx, input);
  },
});
