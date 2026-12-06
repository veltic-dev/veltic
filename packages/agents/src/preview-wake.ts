import { schema, type Db, type Executor } from "@veltic/db";
import { VelticError, type LiveState } from "@veltic/shared";
import { and, eq, gt, inArray, isNull } from "drizzle-orm";
import { isLive } from "./live/messages.ts";
import { forEngine } from "./store.ts";
import { startDraft, type WorkspaceStartContext } from "./workspace-start.ts";

/* Wake on visit: opening an active live app link whose owner allows it starts compute that the
   idle policy stopped, through the same start as the owner's Start (organization caps, hourly
   start budget, spending limits, then the runner's own admission). Only an idle stop qualifies:
   an owner's stop, a failed or refused start, a resource limit, a spending limit or a deletion
   never does. The start is durable (the workspace row moves to starting under its lock, and the
   live runner brings compute up from there, also after an API restart), and concurrent visitors
   reach one start because the row lock serializes them and only a stopped row moves. Attempts
   are at least WAKE_COOLDOWN_MS apart per workspace, longer after a refusal. The visitor learns
   only starting, can't start right now or offline. */
const { previewGrants } = schema;
export const WAKE_COOLDOWN_MS = 2 * 60_000;
export const WAKE_REFUSED_COOLDOWN_MS = 10 * 60_000;
/* How long after a wake the preview server shows the starting page while the app's port does
   not answer yet (a cold start restarts the apps). */
export const WAKE_WARMUP_MS = 5 * 60_000;

export type WakeOutcome = "starting" | "refused" | "offline";

/* What a visitor to an offline live link should see, from the workspace's stored state. A
   stopped workspace soon after a wake did not come up, so that never reads as starting. */
export function wakeState(
  status: string,
  live: Pick<LiveState, "idleStopped" | "stopPending" | "wake"> | null | undefined,
  now = Date.now(),
): WakeOutcome | "wakeable" {
  if (status === "starting") return "starting";
  if (status !== "stopped") return "offline";
  const wake = live?.wake;
  const cooldown = wake?.result ? WAKE_REFUSED_COOLDOWN_MS : WAKE_COOLDOWN_MS;
  if (wake && now - wake.at < cooldown) return wake.result === "offline" ? "offline" : "refused";
  if (live?.idleStopped && !live.stopPending) return "wakeable";
  return "offline";
}

export async function wakeForVisit(
  db: Db,
  input: { grantId: string },
  start: WorkspaceStartContext = {},
): Promise<WakeOutcome> {
  return db.transaction(async (tx) => {
    const [grant] = await tx.select().from(previewGrants).where(eq(previewGrants.id, input.grantId));
    if (!grant || grant.revokedAt || grant.expiresAt <= new Date() || grant.mode !== "live" || !grant.wakeOnVisit)
      return "offline";
    const d = await forEngine(tx, grant.accountId, grant.workspaceId);
    if (!d || !isLive(d) || d.ownerUserId !== grant.ownerUserId || d.row.projectId !== grant.projectId)
      return "offline";
    if (d.body.projectDeletion) return "offline";
    const live = d.body.live;
    const state = wakeState(d.status, live);
    if (state !== "wakeable") return state;
    /* A visit starts compute and apps, never the owner's model work. */
    if (!live || live.turn === "pending" || live.queue?.length || live.restoreId || live.error || d.body.pending)
      return "offline";
    const wake: NonNullable<LiveState["wake"]> = { at: Date.now(), grantId: grant.id, audience: grant.audience };
    let blocker: { reason: string; action?: "limit" | "compute" } | undefined;
    try {
      blocker = await tx.transaction((savepoint) => startDraft(savepoint, d, start));
    } catch (error) {
      if (!(error instanceof VelticError)) throw error;
      blocker = { reason: error.message };
    }
    const who = grant.audience === "public" ? "Someone with your public app link" : "A project member";
    if (blocker) {
      /* Compute this workspace can't reach from here (an offline or paused device, a simulated
         target) reads as offline to the visitor, as before; limits read as can't start. */
      const offline = blocker.action === "compute";
      d.body.live = { ...d.body.live!, wake: { ...wake, result: offline ? "offline" : "refused" } };
      if (!offline)
        d.event(
          `${who} opened your app while this workspace was stopped, but it couldn't start: ${blocker.reason.replace(/[.\s]+$/u, "")}. Nothing was started.`,
          "system",
          { wakeRefused: true, grantId: grant.id },
        );
      await d.commit(tx);
      return offline ? "offline" : "refused";
    }
    d.body.live = { ...d.body.live!, wake };
    d.body.progress = "Starting because someone opened your app link";
    d.event(
      `${who} opened your app, so this workspace is starting again. The agent stays idle, and compute stops again under the idle policy. You can turn this off in Share app.`,
      "system",
      { wokenByVisit: true, grantId: grant.id },
    );
    await d.commit(tx);
    return "starting";
  });
}

/* When each workspace's app was last opened through an active live link that keeps it running:
   its idle clock counts these visits like the owner's own page loads (the preview server
   records at most one a minute per link, page loads only). Revoked, expired or switched-off
   links never count, so they cannot extend the workspace's life. */
export async function lastVisits(db: Executor, workspaceIds: string[]) {
  const visits = new Map<string, number>();
  if (!workspaceIds.length) return visits;
  const rows = await db
    .select({ workspaceId: previewGrants.workspaceId, at: previewGrants.lastOpenedAt })
    .from(previewGrants)
    .where(
      and(
        inArray(previewGrants.workspaceId, workspaceIds),
        eq(previewGrants.mode, "live"),
        eq(previewGrants.keepAlive, true),
        isNull(previewGrants.revokedAt),
        gt(previewGrants.expiresAt, new Date()),
      ),
    );
  for (const row of rows ?? [])
    if (row.at) visits.set(row.workspaceId, Math.max(visits.get(row.workspaceId) ?? 0, row.at.getTime()));
  return visits;
}
