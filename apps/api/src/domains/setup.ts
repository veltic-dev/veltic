import { setupPublicContracts } from "@veltic/shared";
import { TRPCError } from "@trpc/server";
import { t } from "../procedures.ts";

const available = t.procedure.use(({ ctx, next }) => {
  if (!ctx.setup) throw new TRPCError({ code: "NOT_FOUND", message: "Setup is not available." });
  return next({ ctx: { ...ctx, setup: ctx.setup } });
});
export const setupRouter = t.router({
  status: available
    .input(setupPublicContracts.status.input)
    .output(setupPublicContracts.status.output)
    .query(({ ctx }) => ctx.setup.status()),
  verifyCode: available
    .input(setupPublicContracts.verifyCode.input)
    .output(setupPublicContracts.verifyCode.output)
    .mutation(({ ctx, input }) => ctx.setup.verifyCode(input, ctx.ip ?? "unknown")),
  claim: available
    .input(setupPublicContracts.claim.input)
    .output(setupPublicContracts.claim.output)
    .mutation(({ ctx, input }) => ctx.setup.claim(input, ctx.ip ?? "unknown")),
  complete: available
    .input(setupPublicContracts.complete.input)
    .output(setupPublicContracts.complete.output)
    .mutation(({ ctx, input }) => ctx.setup.complete(input, ctx.auth)),
});
