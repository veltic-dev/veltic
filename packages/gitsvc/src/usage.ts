import { projectAccessCondition, requireOwnWorkspace, schema, type Executor } from "@veltic/db";
import {
  builtInComputeName,
  computeTargetOf,
  idleMinutes,
  idleSpan,
  SANDBOX_SIZE,
  sandboxRates,
  staleRevision,
  type AuthContext,
  type IdlePolicy,
  type UsageSummary,
  type WorkspaceEstimate,
} from "@veltic/shared";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { Ctx } from "./common.ts";

/* Your usage, ongoing compute and storage estimates, and idle policies
   (mockups-mvp/environment.js envCost, envAccountDialog, envPolicyDialog). Only your own
   workspaces, in projects you still belong to. A live workspace reports what the gateway
   metered, the tokens an official CLI reported (its plan pays, so no dollar figure) and its
   sandbox's actual placement and state, priced only where the provider publishes a rate
   (Fly). Scripted workspaces use illustrative rates; in live mode they are marked simulated
   and left out of the totals. */
const { agentWorkspaces, agentEvents, projects, idlePolicies, targets, hosts, sandboxes } = schema;
const RATE = { base: 0.04, service: 0.02, storagePerGB: 0.15, defaultGB: 1.2 };

type WorkspaceRow = typeof agentWorkspaces.$inferSelect;
interface Terminal {
  status?: string;
  port?: number;
  service?: string;
  nativeTarget?: string;
  lines?: string[];
  [key: string]: unknown;
}
interface Body {
  engine?: string;
  idle?: string;
  usage?: { model?: number; compute?: number };
  live?: { cli?: { tokens?: { input?: number; output?: number; cacheRead?: number }; telemetry?: { status?: string } } };
  terminals?: Terminal[];
  envStorageGB?: number;
  /* cleanup area */
  computeTarget?: unknown;
  target?: unknown;
  infrastructureTarget?: unknown;
  hostId?: unknown;
  [key: string]: unknown;
}
const isService = (t: Terminal) => Boolean(t.service) || t.port === 3000 || t.port === 4000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function targetNames(db: Executor, ctx: AuthContext, rows: WorkspaceRow[]) {
  const ids = rows.map((w) => computeTargetOf(w.body as Body).id).filter((t) => UUID.test(t));
  if (!ids.length) return new Map<string, string>();
  const found = await db
    .select({ id: targets.id, name: targets.name })
    .from(targets)
    .where(
      and(
        inArray(targets.id, ids),
        eq(targets.accountId, ctx.accountId),
        or(isNull(targets.ownerUserId), eq(targets.ownerUserId, ctx.userId)),
      ),
    );
  const devices = await db
    .select({ id: hosts.id, name: hosts.name })
    .from(hosts)
    .where(and(inArray(hosts.id, ids), eq(hosts.accountId, ctx.accountId), eq(hosts.ownerUserId, ctx.userId)));
  return new Map([...found, ...devices].map((t) => [t.id, t.name]));
}

type SandboxRow = { driver: string; state: string };
const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0);
const instanceLive = (env = process.env) => env.MODEL_MODE === "live";

/* Tokens an official CLI reported, all runs together; null when the agent isn't one. */
function harnessTokens(body: Body) {
  const cli = body.live?.cli;
  if (!cli) return null;
  return { input: count(cli.tokens?.input), output: count(cli.tokens?.output), cacheRead: count(cli.tokens?.cacheRead) };
}

function estimate(
  w: WorkspaceRow,
  projectName: string,
  policy: { policy: string; result: string; revision: number } | undefined,
  names: Map<string, string>,
  sandbox?: SandboxRow,
): WorkspaceEstimate {
  const body = w.body as Body;
  /* cleanup area: external means the one reference is not Veltic Cloud. */
  const target = computeTargetOf(body).id;
  const external = target !== "managed";
  const running = (body.terminals ?? []).filter((t) => isService(t) && t.status === "running").length;
  const isLive = body.engine === "live";
  /* A live sandbox is priced from its own driver; without one there is no compute yet. */
  const live = isLive ? liveRates(sandbox?.driver) : null;
  const runningHourly = external ? 0 : (live?.hourly ?? RATE.base + running * RATE.service);
  const hourly = w.status === "stopped" || (isLive && sandbox?.state !== "running") ? 0 : runningHourly;
  const storageGB = Number(body.envStorageGB) || RATE.defaultGB;
  return {
    simulated: !isLive,
    placement: isLive ? (sandbox?.driver ?? "none") : "scripted",
    model: Number(body.usage?.model) || 0,
    harness: isLive ? harnessTokens(body) : null,
    unmetered: isLive && body.live?.cli?.telemetry?.status === "unmetered",
    workspaceId: w.id,
    projectId: w.projectId,
    projectName,
    name: w.name,
    status: w.status,
    source: external ? (names.get(target ?? "") ?? "External target unavailable") : builtInComputeName(process.env),
    external,
    recorded: (Number(body.usage?.model) || 0) + (Number(body.usage?.compute) || 0),
    hourly,
    daily: hourly * 24,
    runningHourly,
    storageGB: live ? SANDBOX_SIZE.volumeGB : storageGB,
    storage: external ? 0 : (live?.storageMonthly ?? storageGB * RATE.storagePerGB),
    policy: effectivePolicy(w, policy),
    idleResult: policy?.result ?? "",
    policyRevision: policy?.revision ?? 0,
  };
}

/* The saved policy, else the one the workspace started with (live sandboxes stop after an
   idle hour by default), else keep running. */
export const effectivePolicy = (w: WorkspaceRow, saved: { policy: string } | undefined): IdlePolicy =>
  saved?.policy ?? (w.body as Body).idle ?? "keep";

/* A sandbox's list prices: its own driver, else the one this deployment creates. */
const liveRates = (driver?: string, env = process.env) =>
  sandboxRates({
    driver: driver ?? env.SANDBOX_DRIVER ?? "docker",
    region: env.FLY_REGION ?? "cdg",
    memoryMb: Number(env.FLY_SANDBOX_MEMORY_MB) || undefined,
  });

async function policiesFor(db: Executor, ctx: AuthContext, ids: string[]) {
  if (!ids.length) return new Map<string, typeof idlePolicies.$inferSelect>();
  const rows = await db
    .select()
    .from(idlePolicies)
    .where(and(inArray(idlePolicies.workspaceId, ids), eq(idlePolicies.ownerUserId, ctx.userId)));
  return new Map(rows.map((p) => [p.workspaceId, p]));
}

async function sandboxesFor(db: Executor, ctx: AuthContext, ids: string[]) {
  if (!ids.length) return new Map<string, SandboxRow>();
  const rows = await db
    .select({ workspaceId: sandboxes.workspaceId, driver: sandboxes.driver, state: sandboxes.state })
    .from(sandboxes)
    .where(
      and(
        inArray(sandboxes.workspaceId, ids),
        eq(sandboxes.accountId, ctx.accountId),
        eq(sandboxes.ownerUserId, ctx.userId),
      ),
    );
  return new Map(rows.map((r) => [r.workspaceId, r]));
}

async function estimateOne(db: Executor, ctx: AuthContext, w: WorkspaceRow) {
  const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, w.projectId));
  const policy = (await policiesFor(db, ctx, [w.id])).get(w.id);
  const sandbox = (await sandboxesFor(db, ctx, [w.id])).get(w.id);
  return estimate(w, project?.name ?? "", policy, await targetNames(db, ctx, [w]), sandbox);
}

export async function getUsage({ db, ...ctx }: Ctx): Promise<UsageSummary> {
  const memberships = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)));
  const names = new Map(memberships.map((p) => [p.id, p.name]));
  const rows = memberships.length
    ? await db
        .select()
        .from(agentWorkspaces)
        .where(
          and(
            eq(agentWorkspaces.accountId, ctx.accountId),
            eq(agentWorkspaces.ownerUserId, ctx.userId),
            inArray(agentWorkspaces.projectId, [...names.keys()]),
          ),
        )
        .orderBy(agentWorkspaces.id)
    : [];
  const policies = await policiesFor(
    db,
    ctx,
    rows.map((w) => w.id),
  );
  const targetsByName = await targetNames(db, ctx, rows);
  const sandboxRows = await sandboxesFor(
    db,
    ctx,
    rows.map((w) => w.id),
  );
  const workspaces = rows.map((w) =>
    estimate(w, names.get(w.projectId) ?? "", policies.get(w.id), targetsByName, sandboxRows.get(w.id)),
  );
  const live = instanceLive();
  /* In live mode, scripted workspaces are simulated: shown, never added to the totals. */
  const counted = live ? workspaces.filter((w) => !w.simulated) : workspaces;
  const sum = (pick: (w: WorkspaceEstimate) => number) => counted.reduce((total, w) => total + pick(w), 0);
  return {
    mode: live ? "live" : "mock",
    projectCount: memberships.length,
    total: sum((w) => w.recorded),
    hourly: sum((w) => w.hourly),
    storage: sum((w) => w.storage),
    external: counted.filter((w) => w.external).length,
    simulated: live ? workspaces.filter((w) => w.simulated).reduce((total, w) => total + w.recorded, 0) : 0,
    harness: counted.reduce(
      (total, w) => ({
        input: total.input + (w.harness?.input ?? 0),
        output: total.output + (w.harness?.output ?? 0),
        cacheRead: total.cacheRead + (w.harness?.cacheRead ?? 0),
      }),
      { input: 0, output: 0, cacheRead: 0 },
    ),
    workspaces,
  };
}

export async function getIdlePolicy({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<WorkspaceEstimate> {
  return estimateOne(db, ctx, await requireOwnWorkspace(db, ctx, input.workspaceId));
}

async function savePolicy(
  db: Executor,
  ctx: AuthContext,
  workspaceId: string,
  set: { policy?: string; result?: string },
) {
  await db
    .insert(idlePolicies)
    .values({ workspaceId, accountId: ctx.accountId, ownerUserId: ctx.userId, ...set, revision: 1 })
    .onConflictDoUpdate({
      target: idlePolicies.workspaceId,
      set: { ...set, revision: sql`${idlePolicies.revision} + 1`, updatedAt: new Date() },
    });
}

export async function setIdlePolicy(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; policy: IdlePolicy; expectedRevision: number },
): Promise<WorkspaceEstimate> {
  const workspace = await requireOwnWorkspace(db, ctx, input.workspaceId, { lock: true });
  const [current] = await db.select().from(idlePolicies).where(eq(idlePolicies.workspaceId, workspace.id));
  if ((current?.revision ?? 0) !== input.expectedRevision) throw staleRevision("This idle policy");
  await savePolicy(db, ctx, workspace.id, { policy: input.policy });
  return estimateOne(db, ctx, workspace);
}

/* Applies the saved policy as though the workspace had gone idle. Stopping keeps files and
   app data; working or starting agents prevent it. */
export async function simulateIdle({ db, ...ctx }: Ctx, input: { workspaceId: string }): Promise<WorkspaceEstimate> {
  let workspace = await requireOwnWorkspace(db, ctx, input.workspaceId, { lock: true });
  const [current] = await db.select().from(idlePolicies).where(eq(idlePolicies.workspaceId, workspace.id));
  const policy = effectivePolicy(workspace, current);
  const minutes = idleMinutes(policy);
  const external = computeTargetOf(workspace.body as Body).kind !== "managed";
  let result: string;
  if (["running", "starting"].includes(workspace.status))
    result = "Agent is active. Idle shutdown skipped; app services keep running.";
  else if (workspace.status === "stopped") result = "Compute is already stopped. Files and app data remain retained.";
  else if (!minutes) result = "Always-on policy applied. App services and live previews remain available.";
  else {
    workspace = await stopWorkspace(db, ctx, workspace);
    result = `Simulated ${idleSpan(minutes)} idle. Compute stopped; files and app data retained. Live app previews are offline until restart.${external ? " Only workspace containers stopped; the host remains on and externally billed resources may keep costing." : ""}`;
  }
  await savePolicy(db, ctx, workspace.id, { result });
  return estimateOne(db, ctx, workspace);
}

/* Stop workspace (mockups-mvp/lifecycle.js stopWorkspace): no workspace compute; files,
   working changes and app data are retained. */
async function stopWorkspace(db: Executor, ctx: AuthContext, workspace: WorkspaceRow) {
  const body = workspace.body as Body;
  const terminals = (body.terminals ?? []).map((t) =>
    t.nativeTarget
      ? t
      : { ...t, status: "stopped", lines: [...(t.lines ?? []), "Workspace stopped. Files and app data retained."] },
  );
  const [stopped] = await db
    .update(agentWorkspaces)
    .set({
      status: "stopped",
      body: { ...body, terminals, progress: "Stopped · files and app data retained", pauseReason: null },
      revision: workspace.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(agentWorkspaces.id, workspace.id))
    .returning();
  const [last] = await db
    .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, workspace.id));
  await db.insert(agentEvents).values({
    accountId: ctx.accountId,
    workspaceId: workspace.id,
    ownerUserId: ctx.userId,
    seq: Number(last?.seq ?? 0) + 1,
    kind: "system",
    text: "Workspace stopped. No workspace compute is running; files, working changes and app data are retained.",
  });
  return stopped ?? workspace;
}
