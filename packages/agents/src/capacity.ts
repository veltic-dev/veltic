import { requireOwnWorkspace, schema, workspaceIdleMinutes } from "@veltic/db";
import {
  idleMinutes,
  releasedBy,
  runnerAdmission,
  type CapacityView,
  type CapacityWorkspace,
  type RunnerMemory,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, gt, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Ctx } from "./store.ts";

const { agentWorkspaces, agentEvents, sandboxes, previewGrants, idlePolicies, projects, hosts } = schema;

export interface CapacitySources {
  /* The instance runner's memory now; null when it is unavailable. */
  memory?: () => Promise<RunnerMemory | null>;
  hostState?: (hostId: string) => { online: boolean; paused: boolean } | undefined;
  hostsEnabled?: boolean;
  operator?: boolean;
}

/* What holds this server's memory, for the owner of a workspace whose start did not fit. Only the
   owner's own workspaces are named; other members' running workspaces are a count and a total
   (invariant 4). Nothing here stops anything. */
export async function capacityView(
  { db, ...ctx }: Ctx & CapacitySources,
  input: { workspaceId: string },
): Promise<CapacityView> {
  const target = await requireOwnWorkspace(db, ctx, input.workspaceId);
  const memory = (await ctx.memory?.().catch(() => null)) ?? null;
  const used = new Map(memory?.workspaces.map((w) => [w.workspaceId, w.usedMb]) ?? []);
  const running = await db
    .select({ row: agentWorkspaces, box: sandboxes, projectName: projects.name })
    .from(sandboxes)
    .innerJoin(agentWorkspaces, eq(agentWorkspaces.id, sandboxes.workspaceId))
    .innerJoin(projects, eq(projects.id, agentWorkspaces.projectId))
    .where(
      and(
        eq(sandboxes.accountId, ctx.accountId),
        eq(sandboxes.ownerUserId, ctx.userId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(sandboxes.state, "running"),
        ne(sandboxes.driver, "host"),
        ne(sandboxes.workspaceId, target.id),
      ),
    );
  const mineRows = memory ? running.filter((r) => used.has(r.row.id)) : running;
  const ids = mineRows.map((r) => r.row.id);
  const [events, links, policies] = ids.length
    ? await Promise.all([
        db
          .select({ workspaceId: agentEvents.workspaceId, at: sql<string>`max(${agentEvents.createdAt})` })
          .from(agentEvents)
          .where(inArray(agentEvents.workspaceId, ids))
          .groupBy(agentEvents.workspaceId),
        db
          .select({
            workspaceId: previewGrants.workspaceId,
            lastOpenedAt: previewGrants.lastOpenedAt,
            keepAlive: previewGrants.keepAlive,
          })
          .from(previewGrants)
          .where(
            and(
              inArray(previewGrants.workspaceId, ids),
              eq(previewGrants.ownerUserId, ctx.userId),
              eq(previewGrants.mode, "live"),
              isNull(previewGrants.revokedAt),
              gt(previewGrants.expiresAt, new Date()),
            ),
          ),
        db
          .select()
          .from(idlePolicies)
          .where(and(inArray(idlePolicies.workspaceId, ids), eq(idlePolicies.ownerUserId, ctx.userId))),
      ])
    : [[], [], []];
  const mine: CapacityWorkspace[] = [];
  for (const { row, box, projectName } of mineRows) {
    const body = row.body as WorkspaceBody;
    const live = body.live;
    const lastEvent = events.find((e) => e.workspaceId === row.id)?.at;
    const policy = policies.find((p) => p.workspaceId === row.id);
    const idlePolicy = policy?.policy ?? body.idle ?? "keep";
    const minutes = await workspaceIdleMinutes(db, row, idleMinutes(idlePolicy));
    const working =
      row.status === "starting" || (row.status === "running" && (live?.turn === "pending" || !!live?.queue?.length));
    const own = links.filter((l) => l.workspaceId === row.id);
    const latest = (rows: typeof own) => rows.reduce((at, l) => Math.max(at, l.lastOpenedAt?.getTime() ?? 0), 0);
    const opened = latest(own);
    /* Visits through links that keep the app running count as use, as in the idle stop. */
    const since = Math.max(
      lastEvent ? Date.parse(lastEvent) : row.updatedAt.getTime(),
      box.activeAt.getTime(),
      latest(own.filter((l) => l.keepAlive)),
    );
    const usedMb = used.get(row.id) ?? null;
    mine.push({
      workspaceId: row.id,
      name: row.name,
      projectName,
      status: row.status,
      working,
      idleSince: working ? null : new Date(since).toISOString(),
      appsRunning: (live?.processes ?? [])
        .filter((p) => p.status === "running")
        .map((p) => p.displayName ?? p.name)
        .slice(0, 20),
      activeLinks: links.filter((l) => l.workspaceId === row.id).length,
      lastUsedAt: box.activeAt.toISOString(),
      linkOpenedAt: opened ? new Date(opened).toISOString() : null,
      idlePolicy,
      policyRevision: policy?.revision ?? 0,
      idleMinutes: minutes && Number.isFinite(minutes) ? minutes : null,
      stopsAt:
        working || !minutes || !Number.isFinite(minutes) || !["done", "waiting", "paused"].includes(row.status)
          ? null
          : new Date(since + minutes * 60_000).toISOString(),
      usedMb,
      releasesMb: memory ? releasedBy(memory, usedMb) : 0,
      stopPending: Boolean(live?.stopPending),
      revision: row.revision,
    });
  }
  /* Safest to stop first: nothing working, no app, no active links, idle longest. */
  const risk = (w: CapacityWorkspace) =>
    (w.working ? 8 : 0) + (w.activeLinks ? 4 : 0) + (w.appsRunning.length ? 2 : 0) + (w.stopPending ? -16 : 0);
  mine.sort((a, b) => risk(a) - risk(b) || (a.idleSince ?? "9").localeCompare(b.idleSince ?? "9"));
  const others = (memory?.workspaces ?? []).filter(
    (w) => w.workspaceId !== target.id && !mine.some((m) => m.workspaceId === w.workspaceId),
  );
  const admission = memory ? runnerAdmission(memory) : null;
  const devices = await db
    .select({ id: hosts.id, name: hosts.name })
    .from(hosts)
    .where(and(eq(hosts.accountId, ctx.accountId), eq(hosts.ownerUserId, ctx.userId), isNull(hosts.revokedAt)));
  return {
    blocked: (target.body as WorkspaceBody).live?.capacity ?? null,
    server:
      memory && admission
        ? {
            totalMb: memory.totalMb,
            availableMb: memory.availableMb,
            servicesMb: memory.servicesMb,
            headroomMb: memory.headroomMb,
            reserveMb: memory.reserveMb,
            limitMb: memory.limitMb,
            sidecarLimitMb: memory.sidecarLimitMb,
            budgetMb: memory.budgetMb,
            maxWorkspaces: memory.maxWorkspaces,
            admit: admission.admit,
            reason: admission.reason,
            shortMb: admission.shortMb,
          }
        : null,
    mine,
    others: { count: others.length, usedMb: others.reduce((sum, w) => sum + (w.usedMb ?? 0), 0) },
    devices: devices.map((device) => {
      const state = ctx.hostState?.(device.id);
      return {
        id: device.id,
        name: device.name,
        status: !state?.online ? "offline" : state.paused ? "paused" : "online",
      };
    }),
    hostsEnabled: ctx.hostsEnabled ?? false,
    operator: ctx.operator ?? false,
  };
}
