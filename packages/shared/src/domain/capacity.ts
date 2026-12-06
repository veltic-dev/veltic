import { z } from "zod";
import { id, timestamp } from "./common.ts";

/* Instance runner memory admission (IMPLEMENTATION_PLAN §7.3, SELF_HOST.md "Resource defaults").

   Every workspace keeps a hard memory limit (SANDBOX_MEMORY_MB, swap off) so a runaway process
   is killed inside its own cgroup. Admission does not reserve that whole limit: a light agent
   uses a fraction of it. Each running workspace counts as the larger of what it uses now and
   `reserveMb`, and a new one needs `reserveMb` more. Two ceilings apply:

   - room: memory the workspaces can actually have now, which is the host's MemAvailable plus
     what running workspaces already use (it is already subtracted from MemAvailable), minus
     `headroomMb` kept free for Veltic, Postgres and the kernel;
   - budget: the operator's static cap on the same commitments (RUNNER_MEMORY_MB).

   Workspaces may later grow past their reservation up to their hard limit. If the host then
   runs out, the kernel's OOM killer picks workspace processes first (they run with
   oom_score_adj 1000, Veltic's services below zero), so Veltic and Postgres keep running. */
const mb = z.number().int().nonnegative();
export const capacityReason = z.enum(["count", "budget", "memory"]);
export type CapacityReason = z.infer<typeof capacityReason>;

export const runnerMemory = z.object({
  at: timestamp,
  totalMb: mb,
  availableMb: mb,
  headroomMb: mb,
  budgetMb: mb,
  reserveMb: mb,
  limitMb: mb,
  sidecarLimitMb: mb,
  maxWorkspaces: mb,
  /* Veltic's own containers (API, Postgres, proxy, runner); null when not measurable. */
  servicesMb: mb.nullable(),
  /* Running workspaces with what each uses now, its egress proxy included. */
  workspaces: z.array(z.object({ workspaceId: id, usedMb: mb.nullable() })).max(500),
  /* The latest refused start, content-free, for the operator. */
  lastRefusal: z
    .object({
      at: timestamp,
      reason: capacityReason,
      running: mb,
      needMb: mb,
      shortMb: mb,
      availableMb: mb,
    })
    .nullable(),
});
export type RunnerMemory = z.infer<typeof runnerMemory>;

export interface Admission {
  admit: boolean;
  reason: CapacityReason | null;
  running: number;
  /* What a new workspace is counted at. */
  needMb: number;
  committedMb: number;
  roomMb: number;
  /* How much running workspaces must release before a new one fits (0 when it fits now). */
  shortMb: number;
}

/* What stopping a running workspace releases from the commitments. */
export const releasedBy = (memory: Pick<RunnerMemory, "reserveMb">, usedMb: number | null) =>
  Math.max(usedMb ?? memory.reserveMb, memory.reserveMb);

export function runnerAdmission(memory: RunnerMemory): Admission {
  const running = memory.workspaces.length;
  const committedMb = memory.workspaces.reduce((sum, w) => sum + releasedBy(memory, w.usedMb), 0);
  const usedMb = memory.workspaces.reduce((sum, w) => sum + (w.usedMb ?? 0), 0);
  const roomMb = Math.max(0, memory.availableMb + usedMb - memory.headroomMb);
  const needMb = memory.reserveMb;
  const ceiling = Math.min(roomMb, memory.budgetMb);
  const shortMb = Math.max(0, committedMb + needMb - ceiling);
  const reason: CapacityReason | null =
    running >= memory.maxWorkspaces
      ? "count"
      : committedMb + needMb > memory.budgetMb && memory.budgetMb <= roomMb
        ? "budget"
        : shortMb > 0
          ? "memory"
          : null;
  return { admit: reason === null, reason, running, needMb, committedMb, roomMb, shortMb };
}

/* The defaults the runner applies, so the API and docs describe the same numbers. Measured on a
   4 GB server (2026-11-13): a light workspace with its app uses 50 to 150 MB idle and 250 to
   350 MB while working, peaking near 600 MB with a browser on a heavy page; its egress proxy
   about 25 MB. */
export function runnerMemoryDefaults(totalMb: number, limitMb: number) {
  return {
    reserveMb: Math.min(640, limitMb + 192),
    headroomMb: Math.max(512, Math.round(totalMb * 0.1)),
    budgetMb: Math.floor(totalMb * 0.75),
  };
}

/* ---------- What the owner sees when a start does not fit ---------- */

export const capacityWorkspace = z.object({
  workspaceId: id,
  name: z.string(),
  projectName: z.string(),
  status: z.string(),
  /* The agent is working on a turn right now. */
  working: z.boolean(),
  idleSince: timestamp.nullable(),
  appsRunning: z.array(z.string()).max(20),
  activeLinks: z.number().int().nonnegative(),
  /* Your own last preview page load or terminal use, when recorded. */
  lastUsedAt: timestamp.nullable(),
  /* The latest share link opening, when recorded; null when never opened or not recorded. */
  linkOpenedAt: timestamp.nullable(),
  /* The saved idle policy ("keep" or minutes), its revision, the effective minutes after any
     instance maximum, and when compute stops on its own if nothing happens before then. */
  idlePolicy: z.string(),
  policyRevision: z.number().int().nonnegative(),
  idleMinutes: z.number().int().positive().nullable(),
  stopsAt: timestamp.nullable(),
  usedMb: mb.nullable(),
  releasesMb: mb,
  stopPending: z.boolean(),
  revision: z.number().int().nonnegative(),
});
export type CapacityWorkspace = z.infer<typeof capacityWorkspace>;

export const capacityView = z.object({
  /* The start that did not fit, as recorded on the workspace. */
  blocked: z.object({ at: timestamp, reason: capacityReason, needMb: mb, shortMb: mb }).nullable(),
  /* Live numbers from the runner; null when it is offline or the driver is not the runner. */
  server: z
    .object({
      totalMb: mb,
      availableMb: mb,
      servicesMb: mb.nullable(),
      headroomMb: mb,
      reserveMb: mb,
      limitMb: mb,
      sidecarLimitMb: mb,
      budgetMb: mb,
      maxWorkspaces: mb,
      admit: z.boolean(),
      reason: capacityReason.nullable(),
      shortMb: mb,
    })
    .nullable(),
  mine: z.array(capacityWorkspace),
  /* Other members' running workspaces: a count and total only (invariant 4). */
  others: z.object({ count: mb, usedMb: mb }),
  devices: z.array(z.object({ id, name: z.string(), status: z.enum(["online", "offline", "paused"]) })),
  hostsEnabled: z.boolean(),
  operator: z.boolean(),
});
export type CapacityView = z.infer<typeof capacityView>;

/* Organization → Instance: the runner's memory and its latest refusal, without workspace ids. */
export const operatorMemory = z.object({
  totalMb: mb,
  availableMb: mb,
  servicesMb: mb.nullable(),
  headroomMb: mb,
  reserveMb: mb,
  limitMb: mb,
  budgetMb: mb,
  maxWorkspaces: mb,
  running: mb,
  workspacesUsedMb: mb,
  committedMb: mb,
  roomMb: mb,
  admit: z.boolean(),
  reason: capacityReason.nullable(),
  shortMb: mb,
  lastRefusal: runnerMemory.shape.lastRefusal,
});
export type OperatorMemory = z.infer<typeof operatorMemory>;
export function operatorMemoryOf(memory: RunnerMemory): OperatorMemory {
  const admission = runnerAdmission(memory);
  return {
    totalMb: memory.totalMb,
    availableMb: memory.availableMb,
    servicesMb: memory.servicesMb,
    headroomMb: memory.headroomMb,
    reserveMb: memory.reserveMb,
    limitMb: memory.limitMb,
    budgetMb: memory.budgetMb,
    maxWorkspaces: memory.maxWorkspaces,
    running: admission.running,
    workspacesUsedMb: memory.workspaces.reduce((sum, w) => sum + (w.usedMb ?? 0), 0),
    committedMb: admission.committedMb,
    roomMb: admission.roomMb,
    admit: admission.admit,
    reason: admission.reason,
    shortMb: admission.shortMb,
    lastRefusal: memory.lastRefusal,
  };
}
