import { requireWorkspaceCapacity, workspaceIdleMinutes } from "@veltic/db";
import {
  agentTelemetryModelCall,
  agentTelemetrySpan,
  withAgentTelemetryScope,
  telemetryToolName,
  telemetryStepId,
} from "../telemetry.ts";
import { redactSecrets, resolveRedactionSecrets, resolveSecrets, schema, type Db, type Executor } from "@veltic/db";
import {
  chat,
  GatewayUnavailableError,
  failedRequestCost,
  type ChatMessage,
  type ChatResult,
  type ToolCall,
} from "@veltic/gateway";
import {
  agentdFor,
  driverFor,
  isCapacityError,
  sandboxToken,
  type Agentd,
  type SandboxDriver,
  type SandboxRef,
} from "@veltic/sandbox";
import { hostIdOf, idleMinutes, idleSpan, isCodingCli, runnerAdmission, type WorkspaceBody } from "@veltic/shared";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  backupWorkspace,
  hasAppData,
  permanentBackupFailure,
  recordBackupFailure,
  restoreWorkspaceData,
  verifyWorkspaceBackup,
} from "./durability.ts";
import { resolveWorkspaceEgress, syncWorkspaceEgress } from "./egress.ts";
import { failureLogHint, failureText } from "./failure-text.ts";
import { ownerText } from "./messages.ts";
import { upsertKeysQuestion, waitForKeys } from "./secret-questions.ts";
import { syncWorkspaceSecrets } from "./secrets.ts";
import { appSetupInstructions, startConfiguredApps } from "./app-setup.ts";
import { redactWorkspaceData } from "../redaction.ts";
import { CliRun, pollSignIn, typeSignInCode } from "./cli/run.ts";
import { idleDue } from "./idle.ts";
import { workspaceGitVersion, WorkspaceGitPolls } from "./git-poll.ts";
import { withWorkspaceProvisioning } from "./provisioning.ts";
import { recordStartupProgress } from "./startup.ts";
import type { IntegrationBrokerFactory } from "./integrations.ts";
import { budgetStopReason, canSpend, recordSpend, recoverModelReservation } from "./spend.ts";
import { modelProgress, workspaceBackupModel } from "./model-status.ts";
import { PiRun } from "./pi-run.ts";
import { pendingRun } from "./pending.ts";
import { appendRunningNow } from "./running-now.ts";
import { activeStepId, isPlanTool, toolStarted, toolFinished, saveToolActivity } from "./tool-activity.ts";
import { systemPrompt } from "./prompt.ts";
import { sharedTaskContext } from "./task-context.ts";
import { runTool, toolsFor, type ToolEffect } from "./tools.ts";
import { addProposal } from "./task-proposals.ts";
import { forEngine, projectRepos, type Draft } from "../store.ts";
import { lastVisits, WAKE_WARMUP_MS } from "../preview-wake.ts";
import { workingFileContent } from "../file-store.ts";
import {
  agentTerminal,
  applyFiles,
  liveOf,
  pushLines,
  reason,
  registerApp,
  update,
  workingFiles,
  type Base,
  type WorkspaceEnvironment,
} from "./common.ts";

/* The live engine (MODEL_MODE=live). A runner in the API process reconciles every live
   workspace once a second: its sandbox follows the workspace (created, started, stopped,
   reseeded, destroyed), queued commands run, app logs flow into terminals, and pending model
   turns advance one step at a time. A step calls the model outside any transaction, runs
   its tools through agentd, then commits under the workspace lock; if the owner paused or
   stopped the agent meanwhile, the step's work is dropped. Everything durable is in the
   database, so a restarted API picks up where it left off. */
const { agentWorkspaces, sandboxes, agentTranscripts, agentEvents, projects, idlePolicies } = schema;
type Row = typeof agentWorkspaces.$inferSelect;
type SandboxRow = typeof sandboxes.$inferSelect;

const MAX_STEPS = 40;
const IDLE_CHECK_MS = 60_000;
const STEPS_PER_TICK = 4;
const LOG_EVERY_MS = 2000;
const BACKUP_INTERVAL_MS = 15 * 60_000;
const FINAL_BACKUP_ATTEMPTS = 3;
const FINAL_BACKUP_RETRY_MS = 30_000;

export interface LiveOptions {
  driver: SandboxDriver;
  secret: string;
  /* Where pi reaches the metered gateway, e.g. http://127.0.0.1:8787/gateway. */
  gatewayUrl: string;
  integrationBroker?: IntegrationBrokerFactory;
  egressOrigins?: string[];
  intervalMs?: number;
  log?: (message: string, error?: unknown) => void;
  hostedGit?: (
    workspaceId: string,
    repoId: string,
  ) => Promise<{
    publishedUrl: string;
    privateUrl: string;
    token: string;
    base: string;
    files: Record<string, string>;
  } | null>;
  hostState?: (hostId: string) => { online: boolean; paused: boolean };
  /* How long work waits for a disconnected instance runner (an update or restart of this
     server) before a workspace that was working stops with a plain note. */
  reconnectGraceMs?: number;
}

/* The runner in this process, for owner actions that reach a sandbox right away (a sign-in
   code typed into a CLI). */
let current: RunnerCtx | null = null;

export function startLiveRunner(db: Db, options: LiveOptions) {
  const busy = new Set<string>();
  const logged = new Map<string, number>();
  const idleChecked = new Map<string, number>();
  const log = options.log ?? ((m, e) => console.error(m, e ?? ""));
  const ctx: RunnerCtx = {
    db,
    ...options,
    log,
    runs: new Map(),
    reconciliations: new Map(),
    retired: new Set(),
    gitPolls: new WorkspaceGitPolls(),
    shutdown: { stopping: false },
    reconnect: { graceMs: options.reconnectGraceMs ?? RECONNECT_GRACE_MS, offlineSince: null },
  };
  current = ctx;

  const ready = (async () => {
    const rows = await db
      .select()
      .from(agentWorkspaces)
      .where(sql`${agentWorkspaces.body}->>'engine' = 'live'`);
    for (const row of rows) await recoverModelReservation(db, row.id);
  })();

  const tick = async () => {
    await ready;
    if (ctx.shutdown.stopping) return;
    const rows = await db
      .select()
      .from(agentWorkspaces)
      .where(sql`${agentWorkspaces.body}->>'engine' = 'live'`);
    const connected = ctx.driver.connected?.() ?? true;
    if (connected) ctx.reconnect.offlineSince = null;
    else ctx.reconnect.offlineSince ??= Date.now();
    for (const row of rows) {
      if (ctx.shutdown.stopping) break;
      if (ctx.retired.has(row.id) || (row.body as WorkspaceBody).projectDeletion) {
        const run = ctx.runs.get(row.id);
        if (run)
          void run
            .stop("project deletion")
            .catch((error: unknown) => logError(ctx, row, `Couldn't stop ${row.id} for project deletion`, error));
        continue;
      }
      if (!(await hostAvailable(ctx, row))) continue;
      if (ctx.retired.has(row.id)) continue;
      if (!(await runnerAvailable(ctx, row))) continue;
      /* A pi run in progress: follow pause and stop, and steer it with new messages. */
      const run = ctx.runs.get(row.id);
      if (run) {
        if (row.status !== "running") void run.stop(row.status);
      }
      if (busy.has(row.id)) continue;
      if (
        ["done", "waiting", "paused"].includes(row.status) &&
        Date.now() - (idleChecked.get(row.id) ?? 0) > IDLE_CHECK_MS
      ) {
        idleChecked.set(row.id, Date.now());
        busy.add(row.id);
        const reconciliation = stopIfIdle(ctx, row)
          .catch((error: unknown) => logError(ctx, row, `Idle check failed for ${row.id}`, error))
          .finally(() => {
            busy.delete(row.id);
            ctx.reconciliations.delete(row.id);
          });
        ctx.reconciliations.set(row.id, reconciliation);
        continue;
      }
      const logsDue = Date.now() - (logged.get(row.id) ?? 0) > LOG_EVERY_MS;
      busy.add(row.id);
      const reconciliation = work(ctx, row, logsDue)
        .then((synced) => synced && logged.set(row.id, Date.now()))
        .catch((error: unknown) => fail(ctx, row, error))
        .finally(() => {
          busy.delete(row.id);
          ctx.reconciliations.delete(row.id);
        });
      ctx.reconciliations.set(row.id, reconciliation);
    }
    const known = new Set(rows.map((r) => r.id));
    ctx.gitPolls.retain(known);
    for (const s of await db.select().from(sandboxes)) {
      if (known.has(s.workspaceId) || busy.has(`gone:${s.workspaceId}`)) continue;
      if (driverForRef(ctx, s.driver).connected?.() === false) continue;
      busy.add(`gone:${s.workspaceId}`);
      void driverForRef(ctx, s.driver)
        .destroy(refOf(s))
        .then(() => db.delete(sandboxes).where(eq(sandboxes.workspaceId, s.workspaceId)))
        .catch((error: unknown) => log(`Couldn't destroy the sandbox of deleted workspace ${s.workspaceId}`, error))
        .finally(() => busy.delete(`gone:${s.workspaceId}`));
    }
  };
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    tick()
      .catch((error: unknown) => log("Live runner tick failed", error))
      .finally(() => (running = false));
  }, options.intervalMs ?? 1000);
  return {
    ready,
    stop: async () => {
      clearInterval(timer);
      ctx.shutdown.stopping = true;
      if (current === ctx) current = null;
      const runs = [...ctx.runs.values()].filter((run) => run instanceof PiRun);
      await Promise.all(runs.map((run) => run.stop("restart")));
      await Promise.all(runs.map((run) => run.done));
    },
  };
}

/* A model run in progress: Veltic's own agent (pi) or an official coding CLI. */
interface LiveRun {
  done: Promise<void>;
  stop(why: string): Promise<void>;
  steerNew(): Promise<void>;
}
interface RunnerCtx extends Required<Pick<LiveOptions, "driver" | "secret" | "gatewayUrl">> {
  integrationBroker?: IntegrationBrokerFactory;
  egressOrigins?: string[];
  hostState?: LiveOptions["hostState"];
  hostedGit?: LiveOptions["hostedGit"];
  db: Db;
  runs: Map<string, LiveRun>;
  reconciliations: Map<string, Promise<unknown>>;
  retired: Set<string>;
  gitPolls: WorkspaceGitPolls;
  shutdown: { stopping: boolean };
  reconnect: { graceMs: number; offlineSince: number | null };
  log: (message: string, error?: unknown) => void;
}

async function logError(ctx: RunnerCtx, row: Row, message: string, error: unknown) {
  ctx.log(message, await redactWorkspaceData(ctx.db, row, error instanceof Error ? error.message : String(error)));
}

/* Project deletion waits for private execution and any provisioning already in flight. */
export async function stopLiveWorkspace(workspaceId: string) {
  const ctx = current;
  if (!ctx) return;
  ctx.retired.add(workspaceId);
  const stopRun = async () => {
    const run = ctx.runs.get(workspaceId);
    if (!run) return;
    await run.stop("project deletion");
    await run.done;
  };
  await stopRun();
  await ctx.reconciliations.get(workspaceId);
  await stopRun();
}

/* The code Anthropic's sign-in page gave the owner, typed into Claude Code's sign-in in the
   workspace's sandbox. The caller has checked the owner. */
export async function signInCode(db: Db, workspaceId: string, code: string) {
  const [box] = await db.select().from(sandboxes).where(eq(sandboxes.workspaceId, workspaceId));
  if (!current || box?.state !== "running") return false;
  return typeSignInCode(agentdFor(refOf(box), workspaceId, current.secret), code);
}

const refOf = (s: SandboxRow): SandboxRef => ({
  workspaceId: s.workspaceId,
  driver: s.driver,
  externalId: s.externalId,
  volumeId: s.volumeId,
  url: s.url,
  headers: s.headers as Record<string, string>,
});
const ACTIVE = ["starting", "running", "waiting", "paused", "done"];

const driverForRef = (ctx: RunnerCtx, name: string) => (name === ctx.driver.name ? ctx.driver : driverFor(name));
/* cleanup area: runner selection reads the one compute-target reference. */
const workspaceDriver = (ctx: RunnerCtx, row: Row) =>
  hostIdOf(row.body as WorkspaceBody) ? driverForRef(ctx, "host") : ctx.driver;

async function hostAvailable(ctx: RunnerCtx, row: Row) {
  const body = row.body as WorkspaceBody;
  const hostId = hostIdOf(body);
  if (!hostId) return true;
  const [host] = await ctx.db
    .select()
    .from(schema.hosts)
    .where(
      and(
        eq(schema.hosts.id, hostId),
        eq(schema.hosts.accountId, row.accountId),
        eq(schema.hosts.ownerUserId, row.ownerUserId),
      ),
    );
  const state = ctx.hostState?.(hostId);
  const name = host?.name ?? body.hostName ?? "Your device";
  const notice =
    !host || host.revokedAt
      ? `${name} was removed. This workspace's files stay on that device.`
      : !state?.online
        ? `${name} is offline. Open Veltic Host on it to continue.`
        : state.paused && row.status !== "stopped"
          ? `Hosting on ${name} is paused. Resume hosting in Veltic Host or Settings → Compute to continue.`
          : null;
  const live = liveOf(body);
  if (notice) {
    const run = ctx.runs.get(row.id);
    if (row.status !== "stopped" && live.hostWait !== notice)
      await update(ctx.db, row, (d) => {
        const l = liveOf(d.body);
        l.hostWait = notice;
        l.hostResume = l.hostResume || (d.status === "running" && l.turn === "pending") || Boolean(run);
        d.body.live = l;
        d.body.progress = notice;
        d.event(notice, "system");
      });
    if (run) void run.stop("device");
    return false;
  }
  if (live.hostWait && ctx.runs.has(row.id)) return false;
  if (live.hostWait)
    await update(ctx.db, row, (d) => {
      const l = liveOf(d.body);
      if (l.hostResume && ["running", "done"].includes(d.status)) {
        l.turn = "pending";
        d.status = "running";
      }
      delete l.hostWait;
      delete l.hostResume;
      delete l.error;
      d.body.live = l;
      d.body.progress = "Device connected. Continuing your workspace";
      d.event(`${name} is connected. Continuing your workspace.`, "system");
    });
  return true;
}

/* An update or restart of this server restarts the API and its instance runner, and the
   runner stops its workspaces whenever it loses the API. Until it reconnects every runner
   operation fails, which is not the workspace failing: work waits, a pi run in progress is
   stopped as for a restart (it continues once the sandbox is back), and only a workspace that
   was working gets a plain note if the runner stays away longer than the grace period. */
export const RECONNECT_GRACE_MS = 3 * 60_000;
const RUNNER_WAIT_PROGRESS = "Waiting for this server to finish restarting";
const RUNNER_GONE_ERROR = "This server's runner isn't connected.";

/* Whether the workspace's compute can be reached: false while its runner is disconnected. */
const computeConnected = (ctx: RunnerCtx, row: Row) =>
  hostIdOf(row.body as WorkspaceBody) ? true : (ctx.driver.connected?.() ?? true);

async function runnerAvailable(ctx: RunnerCtx, row: Row) {
  const live = liveOf(row.body as WorkspaceBody);
  if (computeConnected(ctx, row)) {
    if (live.runnerWait)
      await update(ctx.db, row, (d) => {
        const l = liveOf(d.body);
        delete l.runnerWait;
        d.body.live = l;
        if (d.body.progress === RUNNER_WAIT_PROGRESS) d.body.progress = "Reconnected. Continuing your workspace";
      });
    return true;
  }
  const run = ctx.runs.get(row.id);
  if (run instanceof PiRun) void run.stop("restart");
  const working = ["starting", "running"].includes(row.status);
  if (!working) return false;
  const waited = Date.now() - (ctx.reconnect.offlineSince ?? Date.now());
  if (waited < ctx.reconnect.graceMs) {
    if (!live.runnerWait)
      await update(ctx.db, row, (d) => {
        if (!["starting", "running"].includes(d.status)) return;
        d.body.live = { ...liveOf(d.body), runnerWait: true };
        d.body.progress = RUNNER_WAIT_PROGRESS;
      });
    return false;
  }
  if (ctx.runs.has(row.id)) return false;
  await runnerGone(ctx, row, waited);
  return false;
}

/* The runner stayed away past the grace period: the workspace stops working, keeping its files,
   changes and request, and says so once in plain words. */
async function runnerGone(ctx: RunnerCtx, row: Row, waitedMs: number) {
  const minutes = Math.max(1, Math.round(waitedMs / 60_000));
  await update(ctx.db, row, (d) => {
    if (!["starting", "running"].includes(d.status)) return;
    const live = liveOf(d.body);
    delete live.runnerWait;
    const starting = d.status === "starting";
    d.body.live = { ...live, turn: starting ? live.turn : "idle", error: RUNNER_GONE_ERROR };
    if (starting) {
      d.status = "stopped";
      delete d.body.restoring;
      for (const t of d.body.terminals) if (!t.nativeTarget) t.status = "stopped";
    } else d.status = "done";
    d.body.progress = starting
      ? "Couldn't start · this server's runner isn't connected"
      : "Stopped: this server's runner isn't connected · send a message to retry";
    d.event(
      `This server restarted while the workspace was working, and its runner hasn't reconnected in ${minutes} ${minutes === 1 ? "minute" : "minutes"}. Your files, changes and request are kept. ${starting ? "Start the workspace" : "Send a message"} to try again in a few minutes; if it still can't continue, whoever runs this Veltic server can check the runner in Organization → Instance.`,
      "system",
    );
  });
}

/* Bringing compute up failed: no sandbox is serving the agent, so the workspace is stopped,
   not done. The pending request is kept for the next start. */
class StartFailure extends Error {
  readonly original: unknown;
  constructor(original: unknown) {
    super(original instanceof Error ? original.message : String(original), { cause: original });
    this.original = original;
  }
}
const sentence = (text: string) => text.trim().replace(/[.!?…\s]+$/u, "");

async function fail(ctx: RunnerCtx, row: Row, error: unknown) {
  if (hostIdOf(row.body as WorkspaceBody) && !(await hostAvailable(ctx, row))) return;
  /* The runner went away (or this API is shutting down) mid-operation: nothing failed in the
     workspace. The tick waits for the runner (runnerAvailable). */
  if (ctx.shutdown.stopping || !computeConnected(ctx, row)) {
    await logError(ctx, row, `Live workspace ${row.id} was interrupted by a runner disconnect or restart`, error);
    return;
  }
  const starting = error instanceof StartFailure;
  const original = starting ? error.original : error;
  if (isCapacityError(original)) return blockOnCapacity(ctx, row);
  const safe = await redactWorkspaceData(ctx.db, row, original instanceof Error ? original.message : String(original));
  ctx.log(`Live workspace ${row.id} failed a step`, safe);
  const hint = failureLogHint(safe);
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    const context = live.stopPending ? "stop" : starting && d.status !== "stopped" ? "start" : "step";
    const message = reason(new Error(failureText(context, safe)));
    if (live.stopPending) {
      if (live.error !== message)
        d.event(
          `Compute stop failed: ${sentence(message)}. Compute may still be running; Veltic will retry.`,
          "system",
        );
      d.body.live = { ...live, error: message };
      d.body.progress = "Compute stop failed. Compute may still be running; Veltic will retry.";
      return;
    }
    if (starting && d.status !== "stopped") {
      d.body.live = { ...live, error: message };
      delete d.body.live.capacityWait;
      delete d.body.live.idleStopped;
      if (live.wake && !live.wake.result) d.body.live.wake = { ...live.wake, result: "refused" };
      d.status = "stopped";
      delete d.body.restoring;
      for (const t of d.body.terminals) if (!t.nativeTarget) t.status = "stopped";
      pushLines(agentTerminal(d), [`! ${message}`]);
      d.body.progress = `Couldn't start the sandbox: ${sentence(message)}`;
      d.event(
        `Couldn't start the sandbox: ${sentence(message)}. Files and app data are kept, and so is your request. Start the workspace or send a message to try again.${hint}`,
        "system",
        { startFailed: true },
      );
      return;
    }
    if (live.error === message) return;
    d.body.live = { ...live, turn: "idle", error: message };
    pushLines(agentTerminal(d), [`! ${message}`]);
    d.event(`Something went wrong: ${sentence(message)}. Send a message to try again.${hint}`, "system");
    if (d.status === "running" || d.status === "starting") d.status = "done";
    d.body.progress = "Stopped on an error · send a message to retry";
  }).catch(() => undefined);
}

/* The instance runner has no room for this workspace. Nothing else is stopped for it: the
   owner sees what holds the memory and chooses (capacity dialog). The request is kept. */
async function blockOnCapacity(ctx: RunnerCtx, row: Row) {
  const memory = await ctx.driver.memory?.().catch(() => null);
  const admission = memory ? runnerAdmission(memory) : null;
  ctx.log(
    `Live workspace ${row.id} is waiting for runner capacity`,
    admission ? `${admission.reason ?? "memory"}, short by ${admission.shortMb} MB` : undefined,
  );
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    const first = !live.capacity;
    delete live.capacityWait;
    delete live.error;
    live.capacity = {
      at: new Date().toISOString(),
      reason: admission?.reason ?? "memory",
      needMb: admission?.needMb ?? 0,
      shortMb: admission?.shortMb ?? 0,
    };
    d.body.live = live;
    d.status = "stopped";
    delete d.body.restoring;
    for (const t of d.body.terminals) if (!t.nativeTarget) t.status = "stopped";
    d.body.progress = "Not enough memory on this server to start";
    /* A start an app link visit asked for: the visitor sees that it can't start right now. */
    const visit = live.wake && !live.wake.result && Date.now() - live.wake.at < WAKE_WARMUP_MS;
    if (visit) live.wake = { ...live.wake!, result: "refused" };
    if (first)
      d.event(
        (visit ? "Someone opened your app link, so Veltic tried to start this workspace. " : "") +
          (admission?.reason === "count"
            ? "Couldn't start: this server already runs as many workspaces as it allows. Nothing was lost, and your request is kept. See what's running to choose what to stop."
            : "Couldn't start: this server doesn't have enough free memory for another workspace. Nothing was lost, and your request is kept. See what's using memory to choose what to stop."),
        "system",
        { capacity: true, ...(visit ? { wokenByVisit: true } : {}) },
      );
  });
}

/* The workspace's idle policy (repositories area's idle_policies, else the workspace's own):
   after that many idle minutes (idle.ts), while the agent isn't working, compute stops.
   Files, working changes and app data stay (invariant 10). The stop is marked as an idle
   stop, which alone lets an app link visit start it again (preview-wake.ts). */
export async function stopIfIdle(ctx: Pick<RunnerCtx, "db" | "driver">, row: Row) {
  if (!["done", "waiting", "paused"].includes(row.status)) return;
  const [policy] = await ctx.db.select().from(idlePolicies).where(eq(idlePolicies.workspaceId, row.id));
  const minutes = await workspaceIdleMinutes(
    ctx.db,
    row,
    idleMinutes(policy?.policy ?? (row.body as WorkspaceBody).idle),
  );
  if (!minutes) return;
  const [last] = await ctx.db
    .select({ at: sql<string>`max(${agentEvents.createdAt})` })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, row.id));
  const [box] = await ctx.db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
  const due = idleDue({
    minutes,
    lastEventAt: last?.at ? Date.parse(last.at) : row.updatedAt.getTime(),
    activeAt: box?.activeAt.getTime() ?? null,
    visitedAt: (await lastVisits(ctx.db, [row.id])).get(row.id) ?? null,
    now: Date.now(),
  });
  if (!due) return;
  const span = idleSpan(minutes);
  await update(ctx.db, row, (d) => {
    if (!["done", "waiting", "paused"].includes(d.status)) return;
    const limited = d.body.pauseReason === "limit" || Boolean(d.body.automationBudget?.stopped);
    d.supersede();
    d.status = "stopped";
    delete d.body.pauseReason;
    d.body.progress = `Stopped after ${span} idle · files and app data retained`;
    const live = liveOf(d.body);
    if (limited) delete live.idleStopped;
    else live.idleStopped = new Date().toISOString();
    d.body.live = live;
    if (!hostIdOf(row.body as WorkspaceBody) && ctx.driver.name !== "host") {
      d.body.live = { ...liveOf(d.body), stopPending: true, idleStopMinutes: minutes };
      d.body.progress = `Idle limit reached after ${span}. Saving app data before stopping compute`;
      d.event(d.body.progress, "system");
      return;
    }
    for (const t of d.body.terminals) t.status = "stopped";
    d.event(
      `Stopped after ${span} idle to save compute. Files, working changes and app data are kept. Send a message or start the workspace to continue.`,
      "system",
    );
  });
}

/* The owner used the sandbox (a start, a terminal command, a page in the preview): the idle
   clock starts again. */
export async function touchSandbox(db: Db, workspaceId: string) {
  await db.update(sandboxes).set({ activeAt: new Date() }).where(eq(sandboxes.workspaceId, workspaceId));
}

/* ---------- One workspace ---------- */
async function work(ctx: RunnerCtx, row: Row, logsDue: boolean) {
  if (ctx.shutdown.stopping) return false;
  if (ctx.retired.has(row.id) || (row.body as WorkspaceBody).projectDeletion) return false;
  if (!(await hostAvailable(ctx, row))) return false;
  if (ctx.retired.has(row.id) || !computeConnected(ctx, row)) return false;
  ctx = { ...ctx, driver: workspaceDriver(ctx, row) };
  let body = row.body as WorkspaceBody;
  let live = liveOf(body);
  const [box] = await ctx.db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
  if (box && (await stopAtResourceLimit(ctx, row, box))) return false;
  if (live.restoreId) {
    await recreateSandbox(ctx, row, box);
    return false;
  }
  if (row.status === "stopped") {
    if (box?.state === "running") await stopSandbox(ctx, row, box);
    else if (!box && live.stopPending)
      await update(ctx.db, row, (d) => {
        const state = liveOf(d.body);
        delete state.stopPending;
        d.body.live = state;
        d.body.progress = "Stopped: no workspace compute was provisioned";
        d.event(d.body.progress, "system");
      });
    return false;
  }
  if (!ACTIVE.includes(row.status)) return false;
  if (live.capacityWait && box?.state !== "running" && (await waitingForRoom(ctx, row, live.capacityWait)))
    return false;
  let agentd = await ensureSandbox(ctx, row, box);
  if (!agentd || ctx.retired.has(row.id)) return false;
  const prepared = await startupRow(ctx, row);
  if (!prepared || (prepared.body as WorkspaceBody).importPending) return false;
  row = prepared;
  body = row.body as WorkspaceBody;
  live = liveOf(body);
  if ((logsDue || live.turn === "pending") && ctx.driver.name !== "host")
    await syncWorkspaceEgress(ctx.db, row, agentd, ctx.egressOrigins ?? []);
  if (live.resync) await resync(ctx, row, agentd);
  if (logsDue || live.resync || live.secretsSyncedVersion !== row.secretsVersion)
    await syncWorkspaceSecrets(ctx.db, row, agentd, ctx.secret, Boolean(live.resync));
  if (row.status === "running") await ctx.runs.get(row.id)?.steerNew();
  const gitVersion = workspaceGitVersion(row.status, body, box?.externalId);
  const working =
    (row.status === "running" && (live.turn === "pending" || ctx.runs.has(row.id))) || Boolean(live.queue?.length);
  if (ctx.hostedGit && ctx.gitPolls.due(row.id, gitVersion, working)) {
    let succeeded = true;
    const repos = await projectRepos(ctx.db, row.accountId, row.projectId, body.repos);
    for (const repo of repos) {
      try {
        const hosted = await ctx.hostedGit(row.id, repo.id);
        if (!hosted) continue;
        await agentd.hostedRepo({ repo: repo.slug, ...hosted });
        await agentd.syncGit(repo.slug);
      } catch (error) {
        succeeded = false;
        await logError(ctx, row, `Git checkpoint for ${row.id}/${repo.slug} will retry`, error);
      }
    }
    ctx.gitPolls.completed(row.id, succeeded);
  }
  if (logsDue && ctx.driver.name !== "host") await backupIfDue(ctx, row, agentd);
  if (live.queue?.length) await runQueue(ctx, row, agentd);
  /* Reconciliation awaited I/O while a previous run could finish. */
  const pending = await pendingRun(ctx.db, row.id);
  if (ctx.retired.has(row.id)) return logsDue;
  /* Agents started with a coding CLI as their source run it; older ones keep Veltic's agent. */
  const source = (pending?.body as WorkspaceBody | undefined)?.aiAccess?.source ?? body.aiAccess?.source;
  const cli = isCodingCli(source) && live.cli ? source : null;
  if (cli && live.cli?.signin) await pollSignIn(ctx, row, agentd, cli);
  if (pending) {
    row = pending;
    const currentLive = liveOf(row.body as WorkspaceBody);
    if (
      !cli &&
      (source ?? "veltic") === "veltic" &&
      row.model === "DeepSeek V4.1 Flash" &&
      (currentLive.harness ?? process.env.LIVE_HARNESS ?? "pi") === "loop"
    ) {
      for (let i = 0; i < STEPS_PER_TICK; i++) if (!(await step(ctx, row.id, agentd))) break;
    } else if (!ctx.runs.has(row.id)) {
      /* An agent mid-run keeps the sandbox it runs in; otherwise an old agentd is updated first. */
      if (box && !currentLive.cli?.run && !(await agentd.current().catch(() => true)))
        agentd = await refreshSandbox(ctx, row, box);
      if (!agentd || ctx.retired.has(row.id)) return logsDue;
      const ready = await pendingRun(ctx.db, row.id);
      if (!ready || ctx.retired.has(row.id) || ctx.shutdown.stopping) return logsDue;
      row = ready;
      const run = cli ? new CliRun(ctx, row, agentd, cli).start() : new PiRun(ctx, row, agentd).start();
      ctx.runs.set(row.id, run);
      void run.done
        .finally(async () => {
          if (hostIdOf(body)) await hostAvailable(ctx, row);
          ctx.runs.delete(row.id);
          if (!hostIdOf(body)) return;
          await update(ctx.db, row, (d) => {
            const state = liveOf(d.body);
            if (!state.hostWait || !state.hostResume || !["running", "done"].includes(d.status)) return;
            d.status = "running";
            state.turn = "pending";
            delete state.error;
            d.body.progress = state.hostWait;
            d.body.live = state;
          });
        })
        .catch((error: unknown) => logError(ctx, row, `Couldn't resume ${row.id} after the device went away`, error));
    }
  }
  if (logsDue) await syncLogs(ctx, row, agentd);
  return logsDue;
}

/* The owner chose workspaces to stop for this start: try once their compute has stopped (or after
   five minutes, when the runner's own answer decides). */
const ROOM_WAIT_MS = 5 * 60_000;
async function waitingForRoom(ctx: RunnerCtx, row: Row, wait: { stopping: string[]; since: number }) {
  const boxes = wait.stopping.length
    ? await ctx.db
        .select({ state: sandboxes.state })
        .from(sandboxes)
        .where(
          and(
            inArray(sandboxes.workspaceId, wait.stopping),
            eq(sandboxes.accountId, row.accountId),
            eq(sandboxes.ownerUserId, row.ownerUserId),
          ),
        )
    : [];
  if (boxes.some((b) => b.state === "running") && Date.now() - wait.since < ROOM_WAIT_MS) return true;
  await update(ctx.db, row, (d) => {
    const state = liveOf(d.body);
    delete state.capacityWait;
    d.body.live = state;
  });
  return false;
}

export async function stopAtResourceLimit(ctx: RunnerCtx, row: Row, box: SandboxRow) {
  if (row.status === "stopped" || (row.status === "starting" && box.state !== "running")) return false;
  const ref = refOf(box);
  const notice = (await ctx.driver.enforceResources?.(ref)) ?? (await ctx.driver.resourceNotice?.(ref));
  if (!notice) return false;
  await ctx.runs?.get(row.id)?.stop("resource limit");
  await ctx.db
    .update(sandboxes)
    .set({ state: "stopped", updatedAt: new Date() })
    .where(eq(sandboxes.workspaceId, row.id));
  await update(ctx.db, row, (d) => {
    if (d.status === "stopped") return;
    d.supersede();
    d.status = "stopped";
    d.body.live = { ...liveOf(d.body), turn: "idle", error: notice };
    delete d.body.live.stopPending;
    delete d.body.live.idleStopped;
    d.body.progress = notice;
    for (const terminal of d.body.terminals) if (!terminal.nativeTarget) terminal.status = "stopped";
    d.event(notice, "system");
  });
  return true;
}

/* Failures while bringing compute up are start failures (see fail). */
const provisioning = <T>(bringUp: () => Promise<T>) =>
  bringUp().catch((error: unknown) => {
    throw new StartFailure(error);
  });

async function ensureSandbox(ctx: RunnerCtx, row: Row, box: SandboxRow | undefined): Promise<Agentd | null> {
  if (box && (await stopAtResourceLimit(ctx, row, box))) return null;
  if (
    box &&
    ["host", "runner"].includes(box.driver) &&
    box.state === "running" &&
    (await ctx.driver.status(refOf(box))) !== "running"
  )
    return provisioning(() => startSandbox(ctx, row, box));
  if (box?.state === "running") {
    const agentd = agentdFor(refOf(box), row.id, ctx.secret);
    const startup = liveOf(row.body as WorkspaceBody).startup;
    if (row.status === "starting") await provisioning(() => finishSandboxStartup(ctx, row, agentd));
    else if (startup && !startup.agent_ready) await finishSandboxStartup(ctx, row, agentd);
    return agentd;
  }
  if (box) return provisioning(() => startSandbox(ctx, row, box));
  return provisioning(() => createSandbox(ctx, row));
}

/* How long sandbox steps usually take, measured on Fly (2026-10-11): creating a Machine with
   its volume about 25 seconds, a start about 3, a start that also updates its image or agentd
   about 15. Local containers are quicker. */
const takes = (ctx: RunnerCtx, fly: string) => (ctx.driver.name === "fly" ? ` · ${fly}` : "");

export async function createSandbox(ctx: RunnerCtx, row: Row, finalize = true) {
  if (ctx.retired.has(row.id)) return null;
  const body = row.body as WorkspaceBody;
  const onHost = ctx.driver.name === "host";
  await update(ctx.db, row, (d) => {
    d.body.progress = onHost
      ? `Starting the workspace on ${body.hostName ?? "your device"}…`
      : `Creating your sandbox${takes(ctx, "about 30 seconds")}`;
    const line = onHost
      ? `Starting the workspace on ${body.hostName ?? "your device"}…`
      : `Creating a ${ctx.driver.name === "fly" ? "Fly Machine" : "container"} for this workspace…`;
    const terminal = agentTerminal(d);
    if (terminal?.lines.at(-1) !== line) pushLines(terminal, [line]);
  });
  const scope = {
    workspaceId: row.id,
    accountId: row.accountId,
    ownerUserId: row.ownerUserId,
    ...(hostIdOf(body) ? { hostId: hostIdOf(body) } : {}),
    ...(!onHost ? { egress: await resolveWorkspaceEgress(ctx.db, row, ctx.egressOrigins ?? []) } : {}),
  };
  let created: SandboxRef | undefined;
  let ref: SandboxRef | null;
  try {
    ref = await withWorkspaceProvisioning(ctx.db, row, ctx.retired, async (tx) => {
      await requireWorkspaceCapacity(tx, { ...row, workspaceId: row.id });
      const provisioned = await ctx.driver.create(scope, sandboxToken(row.id, ctx.secret));
      created = provisioned;
      await tx.insert(sandboxes).values({
        workspaceId: row.id,
        accountId: row.accountId,
        ownerUserId: row.ownerUserId,
        driver: provisioned.driver,
        externalId: provisioned.externalId,
        volumeId: provisioned.volumeId ?? null,
        url: provisioned.url,
        headers: provisioned.headers,
        state: "running",
      });
      return provisioned;
    });
  } catch (error) {
    if (created) await ctx.driver.destroy(created);
    throw error;
  }
  if (!ref || ctx.retired.has(row.id)) return null;
  await recordStartupProgress(ctx.db, row, "machine_created");
  if (ref.volumeId) await recordStartupProgress(ctx.db, row, "volume_attached");
  const agentd = agentdFor(ref, row.id, ctx.secret);
  await agentd.ready();
  if (!onHost) await syncWorkspaceEgress(ctx.db, row, agentd, ctx.egressOrigins ?? []);
  await finishSandboxStartup(ctx, row, agentd, { reseed: true, finalize });
  return agentd;
}

async function startupRow(ctx: RunnerCtx, row: Row) {
  if (ctx.retired.has(row.id)) return null;
  const [workspace] = await ctx.db
    .select()
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.id, row.id),
        eq(agentWorkspaces.accountId, row.accountId),
        eq(agentWorkspaces.projectId, row.projectId),
        eq(agentWorkspaces.ownerUserId, row.ownerUserId),
      ),
    );
  if (!workspace || workspace.status === "stopped" || (workspace.body as WorkspaceBody).projectDeletion) return null;
  return workspace;
}

/* Compute can become ready while GitHub is importing. The transcript is the durable marker
   that all imported repositories were actually copied into this sandbox. */
async function finishSandboxStartup(
  ctx: RunnerCtx,
  row: Row,
  agentd: Agentd,
  options: { reseed?: boolean; finalize?: boolean } = {},
) {
  const latest = await startupRow(ctx, row);
  if (!latest) return;
  if ((latest.body as WorkspaceBody).importPending) {
    await update(ctx.db, row, (draft) => {
      if (draft.body.importPending && draft.status === "starting")
        draft.body.progress = "Sandbox ready. Importing your repositories";
    });
    return;
  }
  await agentd.ready();
  const [transcript] = await ctx.db.select().from(agentTranscripts).where(eq(agentTranscripts.workspaceId, row.id));
  if (options.reseed || !transcript) await seed(ctx, latest, agentd);
  await recordStartupProgress(ctx.db, row, "repositories_cloned");
  await syncWorkspaceSecrets(ctx.db, latest, agentd, ctx.secret, true);
  if (options.finalize === false) return;
  await startSavedApps(ctx, latest, agentd);
  const workspace = await agentd.workspaceHealth();
  if (!(await startupRow(ctx, row))) return;
  const onHost = ctx.driver.name === "host";
  await recordStartupProgress(ctx.db, row, "agent_ready");
  await settleStarted(
    ctx,
    latest,
    onHost
      ? `Workspace ready on ${(latest.body as WorkspaceBody).hostName ?? "your device"}. Your repositories are checked out under ${workspace.root}.`
      : `Sandbox ready. Your repositories are checked out under ${workspace.root}.`,
  );
}

async function startSavedApps(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  try {
    await startConfiguredApps(ctx.db, row, agentd);
  } catch (error) {
    const message = await redactWorkspaceData(ctx.db, row, reason(error));
    await update(ctx.db, row, (draft) => {
      const live = liveOf(draft.body);
      const notice = `Saved app setup needs attention: ${message}. Inspect the failed app and continue with the other repositories.`;
      live.notices = [...(live.notices ?? []), notice];
      draft.body.live = live;
      draft.event(`Saved app setup needs attention: ${message}. Continuing setup.`, "system");
    });
  }
}

export async function startSandbox(ctx: RunnerCtx, row: Row, box: SandboxRow, updating = false) {
  if (ctx.retired.has(row.id)) return null;
  const onHost = ctx.driver.name === "host";
  await update(ctx.db, row, (d) => {
    /* A finished, waiting or paused agent keeps its line while its compute comes back. */
    if (["starting", "running"].includes(d.status))
      d.body.progress = onHost
        ? `${updating ? "Updating Veltic's tools" : "Starting the workspace"} on ${(row.body as WorkspaceBody).hostName ?? "your device"}…`
        : updating
          ? `Updating Veltic's tools in your sandbox${takes(ctx, "about 20 seconds")}`
          : `Starting your sandbox${takes(ctx, "a few seconds")}`;
    pushLines(agentTerminal(d), [
      updating ? "Restarting the sandbox with the latest Veltic tools…" : "Starting the sandbox…",
    ]);
  });
  const ref = await withWorkspaceProvisioning(ctx.db, row, ctx.retired, async (tx) => {
    await requireWorkspaceCapacity(tx, { ...row, workspaceId: row.id });
    if (updating) await ctx.driver.stop(refOf(box));
    const started = await ctx.driver.start(refOf(box));
    await tx
      .update(sandboxes)
      .set({
        url: started.url,
        headers: started.headers,
        state: "running",
        updatedAt: new Date(),
        activeAt: new Date(),
      })
      .where(eq(sandboxes.workspaceId, row.id));
    return started;
  });
  if (!ref || ctx.retired.has(row.id)) return null;
  const agentd = agentdFor(ref, row.id, ctx.secret);
  await agentd.ready();
  /* agentd older than the stop means the sandbox was resumed from its saved memory. */
  const bootedAt = (await agentd.health().catch(() => null))?.bootedAt ?? Date.now();
  const resumed = !updating && bootedAt < box.updatedAt.getTime();
  const [transcript] = await ctx.db.select().from(agentTranscripts).where(eq(agentTranscripts.workspaceId, row.id));
  if (!onHost) await syncWorkspaceEgress(ctx.db, row, agentd, ctx.egressOrigins ?? []);
  const latest = await startupRow(ctx, row);
  if (!latest || (latest.body as WorkspaceBody).importPending) return agentd;
  row = latest;
  if (!transcript) await seed(ctx, row, agentd);
  await recordStartupProgress(ctx.db, row, "repositories_cloned");
  await syncWorkspaceSecrets(ctx.db, row, agentd, ctx.secret, true);
  await restoreProcesses(ctx, row, agentd);
  await startSavedApps(ctx, row, agentd);
  await recordStartupProgress(ctx.db, row, "agent_ready");
  await settleStarted(
    ctx,
    row,
    resumed
      ? "Sandbox resumed where it left off, apps included."
      : "Sandbox started. Files and app data were retained.",
  );
  return agentd;
}

/* A sandbox that started before Veltic's tools changed still runs the old agentd. Before the
   agent's next run it restarts, which brings agentd and the image up to date; files and app
   data stay, and its apps start again. */
async function refreshSandbox(ctx: RunnerCtx, row: Row, box: SandboxRow) {
  return startSandbox(ctx, row, box, true);
}

/* Stopping compute suspends where the driver can (memory kept, a quick resume), else stops. */
export async function stopSandbox(ctx: RunnerCtx, row: Row, box: SandboxRow) {
  ctx = { ...ctx, driver: driverForRef(ctx, box.driver) };
  const ref = refOf(box);
  const actual = ctx.driver.name === "host" ? "running" : await ctx.driver.status(ref);
  let backupError: string | null = null;
  if (ctx.driver.name !== "host" && actual === "running") {
    const attempts = await ctx.db
      .select()
      .from(schema.sandboxBackups)
      .where(
        and(
          eq(schema.sandboxBackups.workspaceId, row.id),
          eq(schema.sandboxBackups.accountId, row.accountId),
          eq(schema.sandboxBackups.ownerUserId, row.ownerUserId),
          gt(schema.sandboxBackups.createdAt, box.updatedAt),
          sql`${schema.sandboxBackups.manifest}->>'reason' = 'stop'`,
        ),
      )
      .orderBy(desc(schema.sandboxBackups.createdAt))
      .limit(FINAL_BACKUP_ATTEMPTS);
    const last = attempts[0];
    const exhausted =
      last?.status !== "succeeded" && (attempts.length >= FINAL_BACKUP_ATTEMPTS || permanentBackupFailure(last?.error));
    if (exhausted) backupError = failureText("backup", last?.error ?? "The final backup could not be completed");
    else if (last?.status !== "succeeded") {
      if (last && Date.now() - (last.completedAt ?? last.createdAt).getTime() < FINAL_BACKUP_RETRY_MS) return;
      await update(ctx.db, row, (d) => {
        d.body.progress = "Stop pending: backing up app data before stopping compute";
      });
      try {
        await backupWorkspace(ctx.db, row, agentdFor(ref, row.id, ctx.secret), "stop");
      } catch (error) {
        await logError(ctx, row, `Final app data backup failed for ${row.id}`, error);
        const detail = failureText("backup", await redactWorkspaceData(ctx.db, row, reason(error)));
        if (permanentBackupFailure(error) || attempts.length + 1 >= FINAL_BACKUP_ATTEMPTS) backupError = detail;
        else {
          await update(ctx.db, row, (d) => {
            d.body.progress = `Stop pending: compute is still running; retrying the final backup (${attempts.length + 1}/${FINAL_BACKUP_ATTEMPTS})`;
          });
          return;
        }
      }
    }
  }
  try {
    if (actual === "running") await (ctx.driver.suspend ? ctx.driver.suspend(ref) : ctx.driver.stop(ref));
  } catch (error) {
    await update(ctx.db, row, (d) => {
      d.body.progress = "Stop pending: the compute provider has not confirmed the stop";
    });
    throw error;
  }
  await ctx.db
    .update(sandboxes)
    .set({ state: "stopped", updatedAt: new Date() })
    .where(eq(sandboxes.workspaceId, row.id));
  if (ctx.driver.name === "host") return;
  await update(ctx.db, row, (d) => {
    if (d.status !== "stopped") return;
    const state = liveOf(d.body);
    const stoppedIdleMinutes = state.idleStopMinutes;
    delete state.stopPending;
    delete state.idleStopMinutes;
    delete state.error;
    if (actual === "missing") delete state.idleStopped;
    d.body.live = state;
    for (const terminal of d.body.terminals) if (!terminal.nativeTarget) terminal.status = "stopped";
    d.body.progress =
      actual === "missing"
        ? "Compute is missing. Restore this workspace from its last code checkpoint and app data backup."
        : backupError
          ? `Stopped without a final backup: ${backupError}; your files stay on the workspace's disk`
          : "Stopped: compute off, files and app data retained";

    d.event(
      stoppedIdleMinutes && !backupError && actual !== "missing"
        ? `Stopped after ${idleSpan(stoppedIdleMinutes)} idle to save compute. Files, working changes and app data are kept. Send a message or start the workspace to continue.`
        : d.body.progress,
      "system",
    );
  });
}

export async function backupIfDue(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  if (!(await hasAppData(ctx.db, row))) return;
  const [last] = await ctx.db
    .select()
    .from(schema.sandboxBackups)
    .where(and(eq(schema.sandboxBackups.workspaceId, row.id), eq(schema.sandboxBackups.accountId, row.accountId)))
    .orderBy(desc(schema.sandboxBackups.createdAt))
    .limit(1);
  if (last && Date.now() - last.createdAt.getTime() < BACKUP_INTERVAL_MS) return;
  try {
    await backupWorkspace(ctx.db, row, agentd, "scheduled");
  } catch (error) {
    await logError(ctx, row, `App data backup failed for ${row.id}`, error);
    await recordBackupFailure(ctx.db, row, error);
  }
}

async function recreateSandbox(ctx: RunnerCtx, row: Row, box: SandboxRow | undefined) {
  const live = liveOf(row.body as WorkspaceBody);
  const filter = and(
    eq(schema.sandboxRestores.id, live.restoreId!),
    eq(schema.sandboxRestores.workspaceId, row.id),
    eq(schema.sandboxRestores.accountId, row.accountId),
    eq(schema.sandboxRestores.ownerUserId, row.ownerUserId),
  );
  let replacing = false;
  try {
    const [intent] = await ctx.db.select().from(schema.sandboxRestores).where(filter);
    if (!intent || ["succeeded", "failed"].includes(intent.status)) {
      await update(ctx.db, row, (draft) => {
        const state = liveOf(draft.body);
        if (state.restoreId !== live.restoreId) return;
        delete state.restoreId;
        delete state.restoreBackupId;
        draft.body.live = state;
      });
      return;
    }
    if (ctx.driver.name === "host" || hostIdOf(row.body as WorkspaceBody))
      throw new Error("Restore is limited to managed sandboxes");
    if ((row.body as WorkspaceBody).repos.length && !ctx.hostedGit)
      throw new Error("Configure VELTIC_GIT_ORIGIN before restoring managed workspace code");
    if (ctx.runs.has(row.id)) return;
    const backupId = live.restoreBackupId === "latest" ? undefined : live.restoreBackupId;
    const backup = await verifyWorkspaceBackup(ctx.db, row, backupId);
    const [latest] = await ctx.db
      .select()
      .from(agentWorkspaces)
      .where(
        and(
          eq(agentWorkspaces.id, row.id),
          eq(agentWorkspaces.accountId, row.accountId),
          eq(agentWorkspaces.ownerUserId, row.ownerUserId),
        ),
      );
    const latestBody = latest?.body as WorkspaceBody | undefined;
    if (
      !latest ||
      latestBody?.live?.restoreId !== live.restoreId ||
      latestBody?.generation !== (row.body as WorkspaceBody).generation
    ) {
      await ctx.db
        .update(schema.sandboxRestores)
        .set({ status: "failed", error: "The workspace changed before restore began", completedAt: new Date() })
        .where(filter);
      await update(ctx.db, row, (draft) => {
        const state = liveOf(draft.body);
        if (state.restoreId !== live.restoreId) return;
        delete state.restoreId;
        delete state.restoreBackupId;
        draft.body.live = state;
        draft.event("Restore cancelled because the workspace changed before it began.", "system");
      });
      return;
    }
    await ctx.db.update(schema.sandboxRestores).set({ status: "running" }).where(filter);
    if (box) {
      await driverForRef(ctx, box.driver).destroy(refOf(box));
      await ctx.db
        .delete(sandboxes)
        .where(and(eq(sandboxes.workspaceId, row.id), eq(sandboxes.externalId, box.externalId)));
    }
    replacing = true;
    const agentd = await createSandbox(ctx, row, false);
    if (!agentd) return;
    const restored = backup
      ? await restoreWorkspaceData(ctx.db, row, agentd, backup.id)
      : { backupId: null, from: null, databases: [] as string[], code: {} as Record<string, string> };
    const report = { ...restored, backupCode: { ...restored.code }, code: {} as Record<string, string> };
    for (const repo of (row.body as WorkspaceBody).repos) {
      const result = await agentd.exec("git rev-parse HEAD", { cwd: repo, timeoutMs: 15_000 });
      if (result.code !== 0) throw new Error(`Could not verify restored repository ${repo}`);
      report.code[repo] = result.stdout.trim();
    }
    await restoreProcesses(ctx, row, agentd);
    await startConfiguredApps(ctx.db, row, agentd);
    await ctx.db
      .update(schema.sandboxRestores)
      .set({ status: "succeeded", report, completedAt: new Date(), error: null })
      .where(filter);
    await update(ctx.db, row, (d) => {
      const state = liveOf(d.body);
      delete state.restoreId;
      delete state.restoreBackupId;
      delete state.error;
      delete state.stopPending;
      state.turn = "idle";
      d.body.live = state;
      d.status = "done";
      delete d.body.restoring;
      d.body.progress = report.from
        ? `Restored code and ${report.databases.length} app databases from ${report.from}`
        : "Restored the last code checkpoint. No app data backup was available.";
      d.event(d.body.progress, "system", report);
    });
  } catch (error) {
    const safe = await redactWorkspaceData(ctx.db, row, error instanceof Error ? error.message : String(error));
    ctx.log(`Restore failed for ${row.id}`, safe);
    const message = reason(new Error(failureText("restore", safe)));
    await ctx.db
      .update(schema.sandboxRestores)
      .set({ status: "failed", error: message, completedAt: new Date() })
      .where(filter);
    const [currentBox] = await ctx.db.select().from(sandboxes).where(eq(sandboxes.workspaceId, row.id));
    if (replacing && currentBox?.state === "running") {
      try {
        await driverForRef(ctx, currentBox.driver).stop(refOf(currentBox));
        await ctx.db
          .update(sandboxes)
          .set({ state: "stopped", updatedAt: new Date() })
          .where(eq(sandboxes.workspaceId, row.id));
      } catch (stopError) {
        await logError(ctx, row, `Could not stop failed restore for ${row.id}`, stopError);
      }
    }
    await update(ctx.db, row, (d) => {
      const state = liveOf(d.body);
      delete state.restoreId;
      delete state.restoreBackupId;
      delete state.idleStopped;
      state.error = message;
      state.turn = "idle";
      d.body.live = state;
      d.status = !replacing && currentBox?.state === "running" ? "paused" : "stopped";
      delete d.body.restoring;
      d.body.progress =
        !replacing && currentBox?.state === "running"
          ? "Workspace restore failed. Existing compute and retained data were kept."
          : "Workspace restore failed. The backup is retained.";
      d.event(`Workspace restore failed: ${message}. The backup is retained.`, "system");
    });
  }
}

/* What sandbox startup writes on the progress line. Once compute is up, a workspace that is not
   starting must never keep showing it (a sandbox restarted under a finished agent). */
const STARTUP_PROGRESS =
  /^(?:Creating your sandbox|Starting your sandbox|Updating Veltic's tools|Starting the workspace|Starting your apps again|Sandbox ready\. Importing)/;
function settledProgress(d: Draft) {
  if (d.status === "running")
    return liveOf(d.body).turn === "pending" ? "Continuing your request" : "Working";
  if (d.status === "waiting") return "Waiting for your answer";
  if (d.status === "paused") return "Paused";
  if (d.status === "stopped") return "Stopped · files and app data retained";
  return liveOf(d.body).error ? "Stopped on an error · send a message to retry" : "Ready for your next instruction";
}

async function settleStarted(ctx: RunnerCtx, row: Row, note?: string) {
  await update(ctx.db, row, (d) => {
    if (note) pushLines(agentTerminal(d), [note]);
    delete d.body.restoring;
    if (d.body.live?.idleStopped) delete d.body.live.idleStopped;
    if (d.status !== "starting" && STARTUP_PROGRESS.test(d.body.progress ?? "")) d.body.progress = settledProgress(d);
    if (d.status !== "starting" || d.body.importPending) return;
    const pending = liveOf(d.body).turn === "pending";
    d.status = pending ? "running" : "done";
    d.body.progress = pending ? "Reading your repositories" : "Ready for your next instruction";
    const t = agentTerminal(d);
    if (t) t.status = d.status;
  });
}

/* The sandbox starts from published main, committed as its base; working changes the
   workspace already had are written on top, uncommitted. */
async function seed(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  const body = row.body as WorkspaceBody;
  const repos = await projectRepos(ctx.db, row.accountId, row.projectId, body.repos);
  const base: Record<string, Record<string, string>> = {};
  for (const repo of repos) {
    const hosted = ctx.hostedGit ? await ctx.hostedGit(row.id, repo.id) : null;
    base[repo.slug] = hosted?.files ?? repo.files;
    if (hosted) {
      await agentd.hostedRepo({ repo: repo.slug, ...hosted });
    } else {
      const result = await agentd.seed(repo.slug, repo.files);
      if (result.code !== 0 || result.timedOut) throw new Error(`Could not prepare repository ${repo.slug}.`);
    }
    const working = { ...body.files[repo.slug] };
    for (const [path, file] of Object.entries(body.fileManifest?.[repo.slug] ?? {}))
      if (file.changed && working[path] === undefined) {
        const content = await workingFileContent(ctx.db, row, body, repo.slug, path);
        if (content === null) throw new Error(`Retained working file is unavailable: ${repo.slug}/${path}`);
        working[path] = content;
      }
    const changed = Object.fromEntries(
      Object.entries(working)
        .filter(([file, content]) => base[repo.slug]![file] !== content)
        .map(([file, content]) => [`${repo.slug}/${file}`, content]),
    );
    if (Object.keys(changed).length) await agentd.writeFiles(changed);
    const removed = body.deletedFiles?.[repo.slug] ?? [];
    if (removed.length) await agentd.deleteFiles(removed.map((file) => `${repo.slug}/${file}`));
  }
  await ctx.db
    .insert(agentTranscripts)
    .values({
      workspaceId: row.id,
      accountId: row.accountId,
      ownerUserId: row.ownerUserId,
      base: {},
    })
    .onConflictDoUpdate({
      target: agentTranscripts.workspaceId,
      set: { base: {}, updatedAt: new Date() },
    });
}

/* After a discard: the sandbox's files go back to published main. */
async function resync(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  const body = row.body as WorkspaceBody;
  const repos = await projectRepos(ctx.db, row.accountId, row.projectId, body.repos);
  for (const repo of repos) {
    const hosted = await ctx.hostedGit?.(row.id, repo.id);
    if (hosted) await agentd.hostedRepo({ repo: repo.slug, ...hosted, reset: true });
    else await agentd.seed(repo.slug, repo.files);
    const working = { ...body.files[repo.slug] };
    for (const [path, file] of Object.entries(body.fileManifest?.[repo.slug] ?? {}))
      if (file.changed && working[path] === undefined) {
        const content = await workingFileContent(ctx.db, row, body, repo.slug, path);
        if (content === null) throw new Error(`Retained working file is unavailable: ${repo.slug}/${path}`);
        working[path] = content;
      }
    if (Object.keys(working).length)
      await agentd.writeFiles(
        Object.fromEntries(Object.entries(working).map(([path, content]) => [`${repo.slug}/${path}`, content])),
      );
    if (body.deletedFiles?.[repo.slug]?.length)
      await agentd.deleteFiles(body.deletedFiles[repo.slug]!.map((path) => `${repo.slug}/${path}`));
  }
  await ctx.db
    .update(agentTranscripts)
    .set({
      base: {},
      updatedAt: new Date(),
    })
    .where(eq(agentTranscripts.workspaceId, row.id));
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    delete live.resync;
    d.body.live = live;
    pushLines(agentTerminal(d), ["Working files reset to project main."]);
  });
}

/* After a start, the workspace's apps run again: a resumed sandbox still has them running,
   so only the ones that aren't start again (with their logs read from the beginning). */
async function restoreProcesses(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  const processes = liveOf(row.body as WorkspaceBody).processes ?? [];
  if (!processes.length) return;
  const running = new Set(
    (await agentd.processes().catch(() => [])).filter((p) => p.status === "running").map((p) => p.name),
  );
  const cold = processes.filter((p) => !running.has(p.name));
  if (cold.length)
    await update(ctx.db, row, (d) => {
      if (["starting", "running"].includes(d.status)) d.body.progress = "Starting your apps again";
    });
  for (const p of cold)
    await agentd.startProcess({
      name: p.name,
      command: p.command,
      cwd: p.cwd,
      port: p.port,
      restartPolicy: p.restartPolicy,
    });
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    for (const p of processes) {
      const restarted = cold.includes(p);
      const t = d.terminal(`app-${p.name}`);
      if (t) {
        t.status = "running";
        if (restarted) pushLines(t, [`$ ${p.command}`]);
      }
      const kept = live.processes?.find((x) => x.name === p.name);
      if (kept && restarted) kept.seq = 0;
    }
    d.body.live = live;
  });
}

/* Commands typed into a terminal, and app processes started or stopped from the UI. */
async function runQueue(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  const queue = liveOf(row.body as WorkspaceBody).queue ?? [];
  if (queue.length) await touchSandbox(ctx.db, row.id);
  const body = row.body as WorkspaceBody;
  for (const item of queue) {
    const terminal = body.terminals.find((t) => t.id === item.terminalId);
    const repo = terminal?.repo || body.repos[0] || ".";
    const lines: string[] = [];
    let status: string | undefined;
    if (item.type === "command") {
      const out = await agentd.exec(item.command, { cwd: repo, timeoutMs: 120_000 });
      const safeOutput = await redactWorkspaceData(ctx.db, row, [out.stdout, out.stderr].join("\n"));
      lines.push(...safeOutput.split("\n").filter(Boolean).slice(-80));
      if (out.code) lines.push(`[exit ${out.code}]`);
    } else {
      const proc = liveOf(body).processes?.find((p) => `app-${p.name}` === item.terminalId);
      if (!proc && item.name && item.action === "stop") {
        await agentd.stopProcess(item.name);
      } else if (proc && item.action === "start") {
        await agentd.startProcess({
          name: proc.name,
          command: proc.command,
          cwd: proc.cwd,
          port: proc.port,
          restartPolicy: proc.restartPolicy,
        });
        proc.seq = 0;
        lines.push(`$ ${proc.command}`);
        status = "running";
      } else if (proc) {
        await agentd.stopProcess(proc.name);
        lines.push("Process stopped.");
        status = "stopped";
      }
    }
    await update(ctx.db, row, (d) => {
      const live = liveOf(d.body);
      live.queue = (live.queue ?? []).filter((q) => q.id !== item.id);
      d.body.live = live;
      const t = d.terminal(item.terminalId);
      pushLines(t, lines);
      if (t && status) t.status = status;
      if (status === "running") {
        const p = live.processes?.find((x) => `app-${x.name}` === item.terminalId);
        if (p) p.seq = 0;
      }
    });
  }
}

/* App process output into their terminals; an exited process shows as stopped. How far each
   log has been copied is kept with the process, so a restarted API doesn't repeat lines. */
export async function syncLogs(ctx: RunnerCtx, row: Row, agentd: Agentd) {
  const body = row.body as WorkspaceBody;
  const processes = liveOf(body).processes ?? [];
  if (!processes.length) return;
  const updates: Array<{
    name: string;
    lines: string[];
    status: string;
    seq: number;
    stopReason?: string | null;
    lastOomAt?: number | null;
  }> = [];
  for (const p of processes) {
    const logs = await agentd.logs(p.name, p.seq ?? 0);
    const seq = logs.lines.at(-1)?.seq ?? p.seq ?? 0;
    const status = logs.status === "running" ? "running" : (logs.stopReason ?? "stopped");
    const t = body.terminals.find((x) => x.id === `app-${p.name}`);
    if (
      logs.lines.length ||
      (logs.lastOomAt && logs.lastOomAt !== p.lastOomAt) ||
      (t && t.status !== status && t.status !== "starting")
    )
      updates.push({
        name: p.name,
        lines: logs.lines.map((l) => l.text),
        status,
        seq,
        stopReason: logs.stopReason,
        lastOomAt: logs.lastOomAt,
      });
  }
  if (!updates.length) return;
  await update(ctx.db, row, (d) => {
    const live = liveOf(d.body);
    for (const u of updates) {
      const t = d.terminal(`app-${u.name}`);
      if (t) {
        pushLines(t, u.lines);
        t.status = u.status;
      }
      const p = live.processes?.find((x) => x.name === u.name);
      if (p) {
        p.status = u.status === "running" ? "running" : "stopped";
        p.seq = u.seq;
        p.stopReason = u.stopReason ?? undefined;
        if (u.lastOomAt && u.lastOomAt !== p.lastOomAt) {
          p.lastOomAt = u.lastOomAt;
          d.event(`${u.name}: Stopped: out of memory`, "system", { process: u.name, reason: "out-of-memory" });
        }
      }
    }
    d.body.live = live;
  });
}

/* ---------- Model turns ---------- */
const modeNote = {
  build: "",
  plan: "[Plan mode: propose, don't change files] ",
  discuss: "[Discuss mode: don't change files] ",
};

/* Keeps the request small: older tool results are shortened; the newest stay whole. */
function compact(messages: ChatMessage[]): ChatMessage[] {
  const keep = messages.length - 16;
  return messages.map((m, i) =>
    i < keep && m.role === "tool" && m.content.length > 1500
      ? { ...m, content: `${m.content.slice(0, 1500)}\n…(shortened)` }
      : m,
  );
}

/* One model step. Returns true when the agent should keep going this tick. */
export async function step(ctx: RunnerCtx, workspaceId: string, agentd: Agentd): Promise<boolean> {
  const [row] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId));
  if (!row) return false;
  return withAgentTelemetryScope({ accountId: row.accountId, projectId: row.projectId, workspaceId }, () =>
    agentTelemetrySpan(
      "invoke_agent",
      { "gen_ai.operation.name": "invoke_agent", "veltic.harness.kind": "loop" },
      async (span) => {
        const stepId = activeStepId(liveOf(row.body as WorkspaceBody).plan);
        const continued = stepId
          ? await agentTelemetrySpan(
              "veltic.plan.step",
              { "veltic.step.id": telemetryStepId(stepId) },
              async (stepSpan) => {
                const result = await runLoopStep(ctx, workspaceId, agentd);
                stepSpan.setAttribute("veltic.step.status", "completed");
                return result;
              },
            )
          : await runLoopStep(ctx, workspaceId, agentd);
        span.setAttribute("veltic.turn.outcome", continued ? "continuing" : "settled");
        return continued;
      },
      { root: true },
    ),
  );
}
async function runLoopStep(ctx: RunnerCtx, workspaceId: string, agentd: Agentd): Promise<boolean> {
  const [row] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, workspaceId));
  if (!row || row.status !== "running") return false;
  const body = row.body as WorkspaceBody;
  const live = liveOf(body);
  if (live.turn !== "pending") return false;
  if (live.modelCall?.phase === "unavailable" && (live.modelCall.retryAt ?? 0) > Date.now()) return false;
  const generation = body.generation ?? 0;
  let [transcript] = await ctx.db.select().from(agentTranscripts).where(eq(agentTranscripts.workspaceId, row.id));
  if (!transcript) {
    await seed(ctx, row, agentd);
    [transcript] = await ctx.db.select().from(agentTranscripts).where(eq(agentTranscripts.workspaceId, row.id));
  }
  if (!transcript) return false;
  const workspace = await agentd.workspaceHealth();
  const messages = Array.isArray(transcript.messages) ? [...(transcript.messages as ChatMessage[])] : [];
  if (!messages.length) messages.push({ role: "system", content: await prompt(ctx.db, row, workspace) });
  if (live.notices?.length) messages.push({ role: "user", content: `[Veltic: ${live.notices.join("\n")}]` });
  const fresh = await ctx.db
    .select()
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.workspaceId, row.id),
        gt(agentEvents.seq, transcript.consumedSeq),
        sql`(${agentEvents.kind} = 'user' or (${agentEvents.kind} = 'system' and ${agentEvents.data}->>'egress' = 'true' and ${agentEvents.data}->'knownHost'->>'safeToKeepBlocked' is distinct from 'true'))`,
      ),
    )
    .orderBy(agentEvents.seq);
  if (fresh.length) {
    const [configurationRow] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, row.id));
    if (
      !configurationRow ||
      configurationRow.status !== "running" ||
      ((configurationRow.body as WorkspaceBody).generation ?? 0) !== generation
    )
      return false;
    await syncWorkspaceEgress(ctx.db, configurationRow, agentd, ctx.egressOrigins ?? []);
    await syncWorkspaceSecrets(ctx.db, configurationRow, agentd, ctx.secret);
  }
  for (const e of fresh)
    messages.push({ role: "user", content: `${modeNote[body.workMode ?? "build"]}${ownerText(e, "Answer: ")}` });
  const consumedSeq = Math.max(transcript.consumedSeq, ...fresh.map((e) => e.seq));
  /* Tool calls left without results (an interrupted step) get one, so the request is valid. */
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const answered = new Set(
    messages.filter((m) => m.role === "tool").map((m) => (m as { tool_call_id: string }).tool_call_id),
  );
  let interrupted = false;
  for (const call of (lastAssistant as { tool_calls?: ToolCall[] } | undefined)?.tool_calls ?? [])
    if (!answered.has(call.id)) {
      interrupted = true;
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content:
          "Veltic restarted before this tool's result was saved. It may have completed. Inspect the current files and processes before repeating it.",
      });
    }
  const last = messages.at(-1);
  if (!last || last.role === "assistant" || last.role === "system") {
    await update(ctx.db, row, (d) => {
      d.body.live = { ...liveOf(d.body), turn: "idle" };
      if (d.status === "running") d.status = "done";
    });
    return false;
  }

  if (interrupted) {
    const recovered = await ctx.db.transaction(async (tx: Executor) => {
      const draft = await forEngine(tx, row.accountId, row.id);
      if (!draft || draft.status !== "running" || (draft.body.generation ?? 0) !== generation) return false;
      draft.event("Veltic restarted; continuing where the agent left off.", "system", { veltic: true });
      await draft.commit(tx, { bump: false });
      await tx
        .update(agentTranscripts)
        .set({ messages: await redactWorkspaceData(tx, row, messages), consumedSeq, updatedAt: new Date() })
        .where(eq(agentTranscripts.workspaceId, row.id));
      return true;
    });
    if (!recovered) return false;
  }

  await update(ctx.db, row, (d) => {
    d.body.progress = live.steps ? "Thinking about the next step" : "Reading your request";
  });
  const permitted = await canSpend(ctx.db, row.id, true);
  if (!permitted.ok) return false;
  let reply: ChatResult;
  try {
    reply = await agentTelemetryModelCall(
      {
        messages: compact(messages),
        tools: toolsFor(workspace.root),
        maxTokens: 8192,
        maxCostUsd: permitted.maxCostUsd,
        backupModel: await workspaceBackupModel(ctx.db, row),
        onProgress: (event) => modelProgress(ctx.db, row.id, event),
      },
      chat,
    );
  } catch (error) {
    const stop = budgetStopReason(permitted, error);
    await recordSpend(
      ctx.db,
      row.id,
      {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        costUsd: failedRequestCost(error, permitted.maxCostUsd),
      },
      stop,
    );
    /* A limit stop already paused the agent and said why; it is not a failure. */
    if (stop || error instanceof GatewayUnavailableError) return false;
    throw error;
  }
  await recordSpend(ctx.db, row.id, {
    input: reply.usage.prompt,
    output: reply.usage.completion,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: reply.costUsd,
    served: reply.served,
    deployment: reply.deployment,
  });
  messages.push(reply.message);

  /* The owner may have paused or stopped the agent while the model was answering. */
  const [now] = await ctx.db.select().from(agentWorkspaces).where(eq(agentWorkspaces.id, row.id));
  if (!now || now.status !== "running" || ((now.body as WorkspaceBody).generation ?? 0) !== generation) return false;

  /* Save the answer before any tool can apply it. An interrupted step continues from this
     response and checks unknown tool outcomes instead of replaying a completed model call. */
  const checkpointed = await ctx.db.transaction(async (tx: Executor) => {
    const draft = await forEngine(tx, row.accountId, row.id);
    if (!draft || draft.status !== "running" || (draft.body.generation ?? 0) !== generation) return false;
    if (reply.message.content?.trim()) draft.event(reply.message.content.trim(), "agent");
    await draft.commit(tx, { bump: false });
    await tx
      .update(agentTranscripts)
      .set({ messages: await redactWorkspaceData(tx, row, messages), consumedSeq, updatedAt: new Date() })
      .where(eq(agentTranscripts.workspaceId, row.id));
    return true;
  });
  if (!checkpointed) return false;

  const values = await resolveRedactionSecrets(ctx.db, { ...row, workspaceId: row.id });
  const existingSecretNames = (await resolveSecrets(ctx.db, { ...row, workspaceId: row.id })).map(
    (secret) => secret.name,
  );
  const effects: ToolEffect[] = [];
  let currentPlan = liveOf(body).plan;
  let ask: ToolEffect["ask"];
  for (const call of reply.message.tool_calls ?? []) {
    if (ask) {
      messages.push({ role: "tool", tool_call_id: call.id, content: "Skipped: waiting for the owner's answer." });
      continue;
    }
    let toolArgs: unknown;
    try {
      toolArgs = JSON.parse(call.function.arguments || "{}");
    } catch {
      toolArgs = {};
    }
    const activity = toolStarted(call.id, call.function.name, toolArgs, workspace.root, Date.now(), {
      stepId: activeStepId(currentPlan),
      repos: body.repos,
      processes: liveOf(body).processes,
    });
    if (!isPlanTool(call.function.name))
      await update(ctx.db, row, (d) => {
        d.event(activity.description, "tool", {
          stepId: activity.stepId,
          description: activity.description,
          repo: activity.repo,
          kind: activity.kind,
          tool: activity,
          live: true,
        });
      });
    const effect = await agentTelemetrySpan(
      `execute_tool ${telemetryToolName(call.function.name)}`,
      {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": telemetryToolName(call.function.name),
        "gen_ai.tool.type": activity.kind,
        ...(activity.stepId ? { "veltic.step.id": telemetryStepId(activity.stepId) } : {}),
      },
      async (span) => {
        const result = await runTool(
          agentd,
          call,
          body.repos,
          workspace.root,
          (text) => redactSecrets(text, values),
          existingSecretNames,
        );
        span.setAttributes({
          "veltic.tool.status": result.result.startsWith("Error:") ? "error" : "completed",
          ...(result.result.startsWith("Error:") ? { "error.type": "ToolError" } : {}),
          "veltic.tool.exit_code": Number(result.result.match(/^Exit code (-?\d+)/)?.[1] ?? 0),
        });
        return result;
      },
    );
    if (effect.plan) {
      currentPlan = effect.plan;
      await update(ctx.db, row, (d) => {
        d.body.live = { ...liveOf(d.body), plan: effect.plan };
      });
    }
    if (!isPlanTool(call.function.name))
      await saveToolActivity(
        ctx.db,
        row,
        toolFinished(
          activity,
          {
            content: [{ type: "text", text: effect.result }],
            structuredContent: { exit_code: Number(effect.result.match(/^Exit code (-?\d+)/)?.[1] ?? 0) },
          },
          effect.result.startsWith("Error:"),
        ),
      );
    effects.push(effect);
    messages.push({ role: "tool", tool_call_id: call.id, content: effect.result });
    if (effect.ask && !effect.ask.secrets && !effect.ask.secret && !effect.ask.network) ask = effect.ask;
  }
  const files = effects.some((e) => e.changedFiles)
    ? await workingFiles(agentd, transcript.base as Base, body.repos)
    : null;
  const apps = effects.flatMap((e) => (e.app ? [e.app] : []));

  await ctx.db.transaction(async (tx: Executor) => {
    const d = await forEngine(tx, row.accountId, row.id);
    if (!d) return;
    const state = liveOf(d.body);
    state.steps += 1;
    delete state.notices;
    const notes = effects.map((e) => e.note).filter((n) => n !== "Asked you a question");
    if (notes.length) {
      pushLines(
        agentTerminal(d),
        notes.map((n) => `› ${n}`),
      );
    }
    if (files) applyFiles(d, files);
    for (const effect of effects) {
      const requests = effect.ask?.secrets ?? (effect.ask?.secret ? [effect.ask.secret] : []);
      if (requests.length || effect.ask?.network?.length)
        await upsertKeysQuestion(tx, d, requests, effect.ask?.network);
    }
    for (const app of apps) registerApp(d, state, app);
    for (const effect of effects) {
      if (effect.plan) state.plan = effect.plan;
      if (effect.suggest) addProposal(d, effect.suggest);
      if (effect.recommend) {
        for (const process of state.processes ?? []) process.recommended = process.name === effect.recommend;
        for (const terminal of d.body.terminals) terminal.recommended = terminal.id === `app-${effect.recommend}`;
      }
    }
    delete state.error;
    if (d.body.automationBudget?.stopped) {
      state.turn = "idle";
    } else if (ask) {
      d.event(ask.question, "question", { options: ask.options, live: true });
      d.body.question = ask.question;
      d.status = "waiting";
      state.turn = "idle";
      d.body.progress = "Waiting for your answer";
    } else if (reply.message.tool_calls?.length) {
      state.turn = "pending";
      d.body.progress = notes.at(-1) ?? "Working";
      if (state.steps >= MAX_STEPS) {
        state.turn = "idle";
        state.steps = 0;
        if (d.status === "running") d.status = "done";
        d.event(`I stopped after ${MAX_STEPS} steps so you can check in. Send a message to continue.`, "system");
      }
    } else {
      state.turn = "idle";
      state.steps = 0;
      if (!waitForKeys(d)) {
        if (d.status === "running") d.status = "done";
        d.body.progress = "Ready for your next instruction";
      }
    }
    const t = agentTerminal(d);
    if (t) t.status = d.status;
    d.body.live = state;
    await d.commit(tx, { bump: false });
    await tx
      .update(agentTranscripts)
      .set({ messages: await redactWorkspaceData(tx, row, messages), consumedSeq, updatedAt: new Date() })
      .where(eq(agentTranscripts.workspaceId, row.id));
  });
  if (!ask && !reply.message.tool_calls?.length) await appendRunningNow(ctx.db, row, agentd, consumedSeq);
  return !ask && Boolean(reply.message.tool_calls?.length);
}

async function prompt(db: Db, row: Row, workspace: WorkspaceEnvironment) {
  const body = row.body as WorkspaceBody;
  const [project] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, row.projectId));
  const repos = await projectRepos(db, row.accountId, row.projectId, body.repos);
  const instructions = systemPrompt({
    agentName: row.name,
    projectName: project?.name ?? "this project",
    repos: await Promise.all(
      repos.map(async (r) => ({
        slug: r.slug,
        name: r.name,
        stack: r.stack,
        agentsMd: (await workingFileContent(db, row, body, r.slug, "AGENTS.md")) ?? undefined,
      })),
    ),
    body,
    workspace,
    taskContext: await sharedTaskContext(db, row),
    secrets: await resolveSecrets(db, { ...row, workspaceId: row.id }),
    brokerUnavailable: workspace.host || Boolean(liveOf(body).secretsBrokerUnavailable),
  });
  return `${instructions}\n\n${await appSetupInstructions(db, row)}`;
}

/* Destroys every sandbox of these workspaces now (used when a workspace is deleted in tests). */
export async function destroySandboxes(db: Db, driver: SandboxDriver, workspaceIds: string[]) {
  if (!workspaceIds.length) return;
  const rows = await db.select().from(sandboxes).where(inArray(sandboxes.workspaceId, workspaceIds));
  for (const s of rows) await (s.driver === driver.name ? driver : driverFor(s.driver)).destroy(refOf(s));
  await db.delete(sandboxes).where(inArray(sandboxes.workspaceId, workspaceIds));
}
