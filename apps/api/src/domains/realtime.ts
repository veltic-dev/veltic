import { tracked, TRPCError } from "@trpc/server";
import { realtimeContracts } from "@veltic/shared";
import { toTRPCError } from "../errors.ts";
import { t } from "../procedures.ts";
import { scopeEvents } from "../realtime.ts";

export const realtimeSubscriptions = [realtimeContracts.events];
export const realtimeRouter = t.router({
  events: t.procedure.input(realtimeContracts.events.input).subscription(async function* ({ ctx, input, signal }) {
    if (!ctx.auth) throw new TRPCError({ code: "UNAUTHORIZED" });
    try {
      for await (const event of scopeEvents(ctx, input, signal)) yield tracked(event.cursor, event);
    } catch (error) {
      throw toTRPCError(error);
    }
  }),
});
