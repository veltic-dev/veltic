// Realtime
import type { StreamContext } from "./realtime.ts";
import { initTRPC, TRPCError, type TRPCMutationProcedure, type TRPCQueryProcedure } from "@trpc/server";
import type { CreateFastifyContextOptions } from "@trpc/server/adapters/fastify";
import type { Db } from "@veltic/db";
import { isVelticError, type OperationContract } from "@veltic/shared";
import type { z } from "zod";
import { resolveAuth, type Auth } from "./auth.ts";
import { authorizeClientOperation } from "./authorization.ts";
import { toTRPCError } from "./errors.ts";
import { runMutation } from "./ledger.ts";
import type { Op, OpInput } from "./op.ts";
import type { Setup } from "./setup.ts";

/* tRPC is the web app's internal contract. Procedures are thin adapters over the
   registry, so every rule lives in the owning package. */
export interface TrpcContext extends StreamContext {
  setup?: Setup;
  ip?: string;
}
export const createTrpcContext =
  (db: Db, auth: Auth, setup?: Setup) =>
  async ({ req }: CreateFastifyContextOptions): Promise<TrpcContext> => ({
    db,
    auth: await resolveAuth(auth, db, req.headers),
    setup,
    ip: req.ip,
  });

export const t = initTRPC.context<TrpcContext>().create({
  errorFormatter({ shape, error }) {
    if (error.code !== "INTERNAL_SERVER_ERROR" || isVelticError(error.cause)) return shape;
    return { ...shape, message: "Something went wrong.", data: { ...shape.data, stack: undefined } };
  },
});
const authed = t.procedure.use(({ ctx, next }) => {
  if (!ctx.auth) throw new TRPCError({ code: "UNAUTHORIZED", message: "Sign in to continue." });
  return next({ ctx: { db: ctx.db, auth: ctx.auth } });
});
const guard = async <T>(fn: () => Promise<T>) => {
  try {
    return await fn();
  } catch (error) {
    throw toTRPCError(error);
  }
};

/* tRPC can't carry the contract's types through a generic builder, so the helpers state
   the procedure types the contract implies; outputs are validated against the contract at
   runtime. They take the whole op as their type parameter: inferring C from Op<C> widens it,
   because C also appears in the run function's parameters. */
type AnyOp = { contract: OperationContract; run: (ctx: never, input: never) => Promise<unknown> };
type Def<O extends AnyOp> = {
  input: z.input<O["contract"]["input"]>;
  output: z.infer<O["contract"]["output"]>;
  meta: object;
};
type Input = OpInput<OperationContract> & { idempotencyKey: string };

export const asQuery = <O extends AnyOp>(typed: O) => {
  const op = typed as unknown as Op;
  return authed.input(op.contract.input).query(({ ctx, input }) =>
    guard(async () => {
      await authorizeClientOperation({ ...ctx.auth, db: ctx.db }, op.contract.name, input);
      return op.contract.output.parse(await op.run({ ...ctx.auth, db: ctx.db }, input));
    }),
  ) as unknown as TRPCQueryProcedure<Def<O>>;
};
export const asMutation = <O extends AnyOp>(typed: O) => {
  const op = typed as unknown as Op;
  return authed.input(op.contract.input).mutation(({ ctx, input }) =>
    guard(async () => {
      await authorizeClientOperation({ ...ctx.auth, db: ctx.db }, op.contract.name, input);
      return op.contract.output.parse(await runMutation(ctx.db, ctx.auth, op, input as Input));
    }),
  ) as unknown as TRPCMutationProcedure<Def<O>>;
};
