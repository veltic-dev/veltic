import type { WorkspaceBody } from "@veltic/shared";
import { createHash } from "node:crypto";

const ACTIVE_MS = 3_000;
const IDLE_MS = 30_000;
const QUIET_MS = 120_000;

export function workspaceGitVersion(status: string, body: WorkspaceBody, sandboxId?: string) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        status,
        body.repos,
        body.branch,
        body.generation,
        body.files,
        body.fileManifest,
        body.deletedFiles,
        body.baseSha,
        body.gitBaseSha,
        body.live?.resync,
        body.live?.queue?.map((command) => command.id),
        sandboxId,
      ]),
    )
    .digest("hex");
}

interface PollState {
  version: string;
  working: boolean;
  nextAt: number;
  idlePolls: number;
}

/* Refs can change outside an agent turn, so idle workspaces still get occasional polls. */
export class WorkspaceGitPolls {
  private states = new Map<string, PollState>();

  due(workspaceId: string, version: string, working: boolean, now = Date.now()) {
    let state = this.states.get(workspaceId);
    if (!state) {
      state = { version, working, nextAt: now, idlePolls: 0 };
      this.states.set(workspaceId, state);
    } else if (state.version !== version || state.working !== working) {
      state.version = version;
      state.working = working;
      state.nextAt = now;
      state.idlePolls = 0;
    }
    return now >= state.nextAt;
  }

  completed(workspaceId: string, succeeded: boolean, now = Date.now()) {
    const state = this.states.get(workspaceId);
    if (!state) return;
    const delay = !succeeded || state.working ? ACTIVE_MS : state.idlePolls++ ? QUIET_MS : IDLE_MS;
    state.nextAt = now + delay;
  }

  retain(workspaceIds: Set<string>) {
    for (const id of this.states.keys()) if (!workspaceIds.has(id)) this.states.delete(id);
  }
}
