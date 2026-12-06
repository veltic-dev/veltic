import type { Db } from "@veltic/db";
import { startupProgress, type StartupProgress } from "@veltic/shared";
import type { Row } from "../store.ts";
import { liveOf, update } from "./common.ts";

const labels: Record<StartupProgress["stage"], string> = {
  machine_created: "Machine created",
  volume_attached: "Volume attached",
  repositories_cloned: "Repositories cloned",
  agent_ready: "Agent ready",
};

export async function recordStartupProgress(db: Db, row: Row, stage: StartupProgress["stage"]) {
  await update(db, row, (draft) => {
    const live = liveOf(draft.body);
    if (live.startup?.[stage]?.status === "completed") return;
    const startup = startupProgress.parse({ stage, at: new Date().toISOString(), status: "completed" });
    live.startup = { ...live.startup, [stage]: startup };
    draft.body.live = live;
    draft.event(labels[stage], "system", { startup });
  });
}
