import { admitWorkspaceStart, monthlyBudgetRoom, schema, type Executor } from "@veltic/db";
import { builtInComputeName, computeTargetOf, hostIdOf } from "@veltic/shared";
import { and, eq, isNull } from "drizzle-orm";
import { STEP_DELAY, usageOf } from "./engine.ts";
import { isLive } from "./live/messages.ts";
import type { Draft } from "./store.ts";

export type WorkspaceStartContext = {
  hostState?: (id: string) => { online: boolean; paused: boolean };
};

type Blocker = { reason: string; action?: "limit" | "compute" };

async function startBlocker(db: Executor, d: Draft, ctx: WorkspaceStartContext): Promise<Blocker | undefined> {
  const [project] = await db
    .select({ settings: schema.projects.settings })
    .from(schema.projects)
    .where(and(eq(schema.projects.accountId, d.accountId), eq(schema.projects.id, d.row.projectId)));
  if (!project || (project.settings as { deletion?: unknown }).deletion)
    return { reason: "This project is being deleted." };
  if (isLive(d) && !hostIdOf(d.body) && d.body.live?.stopPending)
    return { reason: "Compute stop is still pending. Wait for confirmation, then start the workspace." };
  if (usageOf(d).total >= d.body.usage.limit)
    return { reason: "The spending limit has been reached.", action: "limit" };
  const budget = await monthlyBudgetRoom(db, { ...d.row, workspaceId: d.id });
  if (budget.remaining <= 0) return { reason: budget.reason, action: "limit" };
  const hostId = hostIdOf(d.body);
  if (hostId) {
    const [host] = await db
      .select({ paused: schema.hosts.paused })
      .from(schema.hosts)
      .where(
        and(
          eq(schema.hosts.id, hostId),
          eq(schema.hosts.accountId, d.accountId),
          eq(schema.hosts.ownerUserId, d.ownerUserId),
          isNull(schema.hosts.revokedAt),
        ),
      );
    const state = ctx.hostState?.(hostId);
    if (!host) return { reason: "The workspace's device is no longer connected.", action: "compute" };
    if (host.paused || state?.paused)
      return { reason: "Hosting is paused on the workspace's device.", action: "compute" };
    if (!state?.online)
      return {
        reason: "The workspace's device is offline. Bring it online, then start the workspace.",
        action: "compute",
      };
  }
  /* Cloud and server targets are simulated connections: live work never runs there, and
     never silently on the built-in sandbox in their name. */
  const target = computeTargetOf(d.body);
  if (isLive(d) && (target.kind === "cloud" || target.kind === "machine"))
    return {
      reason: `This workspace is placed on a simulated compute target. Move it to ${builtInComputeName(process.env)} in its infrastructure settings, then start it.`,
      action: "compute",
    };
}

/* Called under the owner's workspace lock by explicit starts and queued owner work. */
export async function startDraft(db: Executor, d: Draft, ctx: WorkspaceStartContext) {
  if (d.status !== "stopped") return;
  const blocker = await startBlocker(db, d, ctx);
  if (blocker) return blocker;
  await admitWorkspaceStart(db, { accountId: d.accountId, ownerUserId: d.ownerUserId, workspaceId: d.id });
  const pending = d.body.pending;
  d.supersede();
  if (pending) d.body.pending = pending;
  d.status = "starting";
  d.body.restoring = true;
  if (d.body.live?.capacity) {
    const { capacity: _refused, ...live } = d.body.live;
    d.body.live = live;
  }
  delete d.body.pauseReason;
  d.body.progress = "Restoring your workspace";
  for (const terminal of d.body.terminals) {
    if (terminal.nativeTarget) continue;
    terminal.status = "starting";
    terminal.lines.push("Restoring workspace…");
  }
  if (!isLive(d)) d.schedule("boot", STEP_DELAY.boot);
}

export function queuedStartReason(d: Draft, blocker: Blocker | undefined) {
  if (!blocker) return;
  d.event(`Your message is queued. ${blocker.reason}`, "system", {
    workspaceStartBlocked: true,
    ...(blocker.action ? { action: blocker.action } : {}),
  });
}
