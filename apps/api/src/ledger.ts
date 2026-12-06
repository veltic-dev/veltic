import { schema, type Db } from "@veltic/db";
import { notFound, VelticError, type AuthContext, type OperationContract } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { authorizeOperation } from "./authorization.ts";
import { auditScope } from "./audit.ts";
import { runAfterRollback, type Op, type OpInput } from "./op.ts";

/* Every mutation runs once per idempotency key, inside one transaction with its ledger
   row. A retry with the same key and payload gets the stored result; a different payload
   is refused. If the operation fails, the ledger row rolls back with it. */
export async function runMutation<C extends OperationContract>(
  db: Db,
  auth: AuthContext,
  op: Op<C>,
  input: OpInput<C> & { idempotencyKey: string },
) {
  const { idempotencyKey, ...payload } = input;
  const requestHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const mutationId = createHash("sha256")
    .update(JSON.stringify([auth.accountId, auth.userId, op.contract.name, idempotencyKey]))
    .digest("hex");
  const { operations } = schema;
  let applied = false;
  const outcome = await db
    .transaction(async (tx) => {
      const [created] = await tx
        .insert(operations)
        .values({
          accountId: auth.accountId,
          userId: auth.userId,
          name: op.contract.name,
          idempotencyKey,
          requestHash,
          status: "pending",
          ...(await auditScope(tx, auth.accountId, op.contract, payload)),
        })
        .onConflictDoNothing()
        .returning({ id: operations.id });
      if (!created) {
        const [existing] = await tx
          .select()
          .from(operations)
          .where(
            and(
              eq(operations.accountId, auth.accountId),
              eq(operations.userId, auth.userId),
              eq(operations.name, op.contract.name),
              eq(operations.idempotencyKey, idempotencyKey),
            ),
          );
        if (!existing || existing.requestHash !== requestHash)
          throw new VelticError(
            "IDEMPOTENCY_MISMATCH",
            "This idempotency key was already used for a different request.",
          );
        if (existing.status !== "done") throw new VelticError("IN_PROGRESS", "This request is still being processed.");
        await authorizeOperation({ ...auth, db: tx }, op.contract.name, payload, existing);
        // Project deletion removes cached private results while retaining idempotency identities.
        if ((existing.result as { projectDeleted?: boolean } | null)?.projectDeleted) throw notFound("Project");
        return existing.result as Awaited<ReturnType<Op<C>["run"]>>;
      }
      const result = await op.run({ ...auth, db: tx, mutationId }, payload as OpInput<C>);
      await tx
        .update(operations)
        .set({ status: "done", result: op.ledgerResult ? op.ledgerResult(result) : result })
        .where(eq(operations.id, created.id));
      applied = true;
      return result;
    })
    .catch(async (error: unknown) => {
      await runAfterRollback(error, db);
      throw error;
    });
  if (applied) {
    try {
      await op.afterCommit?.({ ...auth, db }, outcome);
    } catch {
      // A failed optional notification cannot make committed work appear unsuccessful.
    }
  }
  return outcome;
}
