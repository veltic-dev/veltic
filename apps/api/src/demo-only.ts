import { liveMode } from "@veltic/agents";
import { VelticError } from "@veltic/shared";

/* Demonstration controls fake an outside event (a GitHub push, an idle hour, a dropped
   connection) by writing state directly. In live mode that state would be real data, so the
   server refuses them whatever the client shows. */
export function refuseInLiveMode(what: string) {
  if (liveMode()) throw new VelticError("BAD_REQUEST", `${what} is a demonstration and isn't available in live mode.`);
}

export const demoOnly =
  <A extends unknown[], R>(what: string, run: (...args: A) => Promise<R>) =>
  async (...args: A): Promise<R> => {
    refuseInLiveMode(what);
    return run(...args);
  };
