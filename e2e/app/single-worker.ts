import type { FullConfig } from "@playwright/test";

/* Every spec shares one seeded database and API. Specs restore what they change only by the
   time their file ends, so parallel workers interleave one file's fixtures with another's
   assertions (an extra Kava repository, a renamed device, a signed-out session). Split long
   runs with --shard on separate checkouts or machines instead. */
export default function singleWorker(config: FullConfig) {
  if (config.workers > 1)
    throw new Error(
      `The app browser tests share one database and run on one worker; got ${config.workers}. Drop --workers, or split the run with --shard.`,
    );
}
