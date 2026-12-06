import { automationSpend, pauseForLimit, usageOf } from "../engine.ts";
import type { Draft } from "../store.ts";

/* Live model spend, kept to a hundredth of a cent: one step costs a fraction of a cent. Every
   live model call runs on Veltic's gateway, including the owner's provider keys, so it
   always counts toward the spending limit, which pauses model work only. */
export function meterSpendExact(d: Draft, amount: number) {
  d.body.usage.model = Math.round((d.body.usage.model + automationSpend(d, amount)) * 1_000_000) / 1_000_000;
  if (["running", "waiting"].includes(d.status) && usageOf(d).total >= d.body.usage.limit) pauseForLimit(d);
}

/* Official CLI usage stays separate from gateway charges. Missing telemetry cannot
   establish either a zero provider bill or an enforceable dollar limit. */
export function meterCliUsage(
  d: Draft,
  tokens: { input: number; output: number; cacheRead: number },
  unmetered?: string,
) {
  const cli = d.body.live?.cli;
  if (!cli) return;
  if (unmetered) {
    cli.telemetry = { status: "unmetered", note: unmetered };
    d.event(`Veltic: ${unmetered}`, "system", { veltic: true, unmetered: true });
    return;
  }
  const before = cli.tokens ?? { input: 0, output: 0, cacheRead: 0 };
  cli.tokens = {
    input: before.input + tokens.input,
    output: before.output + tokens.output,
    cacheRead: before.cacheRead + tokens.cacheRead,
  };
}
