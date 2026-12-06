import { jsonText, requireProjectModel, schedule, schema } from "@veltic/db";
import { isLive, liveCommand, liveProcess } from "./live/messages.ts";
import {
  MODELS,
  SOURCES,
  VelticError,
  builtInComputeName,
  computeTargetOf,
  hostIdOf,
  type Workspace,
} from "@veltic/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { checkpoint, continuePending, money, openQuestion, pauseForLimit, ready, usageOf } from "./engine.ts";
import { clone, own, projectRepos, type Ctx, type Draft } from "./store.ts";
import { startDraft, type WorkspaceStartContext } from "./workspace-start.ts";
import { requireAgentModel } from "./model-choice.ts";

/* Pausing an agent, stopping an app process, stopping compute, discarding work and deleting
   are distinct operations (invariant 10; mockups-mvp/lifecycle.js). */
const { agentWorkspaces, agentHandoffs, previewGrants } = schema;
type Versioned = { workspaceId: string; expectedRevision: number };
const refuse = (message: string) => new VelticError("BAD_REQUEST", message);
const resumedStatus = (d: Draft) =>
  openQuestion(d) ? "waiting" : isLive(d) && d.body.live?.turn !== "pending" ? "done" : "running";

export async function pause({ db, ...ctx }: Ctx, input: Versioned): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (!["running", "waiting"].includes(d.status))
    throw refuse(`The agent is ${d.status}, so there is nothing to pause.`);
  d.status = "paused";
  d.body.pauseReason = "user";
  const term = d.terminal("agent");
  if (term) term.status = "paused";
  d.event("Agent paused. App processes keep running.", "system");
  return d.commit(db);
}

export async function resume({ db, ...ctx }: Ctx, input: Versioned): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.status !== "paused") throw refuse(`The agent is ${d.status}, so there is nothing to resume.`);
  if (usageOf(d).total >= d.body.usage.limit) throw refuse("Raise the spending limit to resume this agent.");
  d.status = resumedStatus(d);
  delete d.body.pauseReason;
  delete d.body.limitShortfall;
  const term = d.terminal("agent");
  if (term) term.status = d.status;
  d.event("Agent resumed.", "system");
  continuePending(d);
  return d.commit(db);
}

/* Stops the agent and every app process; files, working changes and app data stay. `forName`
   names the owner's other agent this stop makes room for. */
export async function stop({ db, ...ctx }: Ctx, input: Versioned, forName?: string): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.status === "stopped" || d.status === "starting") throw refuse("The workspace isn’t running.");
  if (d.body.product?.phase === "building") d.body.pending = { step: "build" };
  const pending = d.body.pending;
  d.supersede();
  if (pending) d.body.pending = pending;
  d.status = "stopped";
  delete d.body.pauseReason;
  delete d.body.limitShortfall;
  delete d.body.recovery;
  delete d.body.recoveryStatus;
  const stopPending = isLive(d) && !hostIdOf(d.body);
  if (stopPending) d.body.live = { ...(d.body.live ?? { turn: "idle", steps: 0 }), stopPending: true, turn: "idle" };
  /* The owner's own stop wins: an app link visit never starts this workspace again. */
  if (d.body.live) {
    delete d.body.live.idleStopped;
    delete d.body.live.wake;
  }
  d.body.progress = stopPending ? "Saving app data before stopping compute" : "Stopped · files and app data retained";
  for (const t of d.body.terminals) {
    if (t.nativeTarget) continue;
    t.status = "stopped";
    t.lines.push(
      stopPending
        ? "Compute stop requested. Saving app data first."
        : "Workspace stopped. Files and app data retained.",
    );
  }
  const [pinned] = await db
    .select({ id: previewGrants.id })
    .from(previewGrants)
    .where(and(eq(previewGrants.workspaceId, d.id), eq(previewGrants.mode, "pinned"), isNull(previewGrants.revokedAt)))
    .limit(1);
  d.event(
    (forName ? `You stopped this workspace's compute to make room for ${forName}. ` : "") +
      (stopPending
        ? "Compute stop requested. Veltic will confirm after backing up app data and stopping the sandbox."
        : "Workspace stopped. No workspace compute is running; files, working changes and app data are retained.") +
      (pinned ? " Kept tester versions continue on separate simulated hosting until revoked or expired." : ""),
    "system",
  );
  return d.commit(db);
}

/* Restores compute for a stopped workspace from its retained files and app data. */
export async function startWorkspace(
  { db, ...ctx }: Ctx & WorkspaceStartContext,
  input: Versioned,
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.status !== "stopped") throw refuse("The workspace is already running.");
  const blocker = await startDraft(db, d, ctx);
  if (blocker) throw refuse(blocker.reason);
  return d.commit(db);
}

/* The owner chose which of their own workspaces to stop so this one fits on the instance runner
   (capacity dialog). Each stop is the ordinary compute stop; this start then waits for those
   stops before asking the runner again. One revision-checked mutation, so both happen or neither. */
export async function startAfterStopping(
  { db, ...ctx }: Ctx & WorkspaceStartContext,
  input: Versioned & { stop: Versioned[] },
): Promise<Workspace> {
  if (input.stop.some((s) => s.workspaceId === input.workspaceId))
    throw refuse("Choose other workspaces to stop than the one you are starting.");
  const target = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (target.status !== "stopped") throw refuse("The workspace is already running.");
  const names: string[] = [];
  for (const s of input.stop) {
    const stopped = await stop({ db, ...ctx }, s, target.name);
    names.push(stopped.name);
  }
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  const blocker = await startDraft(db, d, ctx);
  if (blocker) throw refuse(blocker.reason);
  if (isLive(d) && input.stop.length) {
    d.body.live = {
      ...(d.body.live ?? { turn: "idle", steps: 0 }),
      capacityWait: { stopping: input.stop.map((s) => s.workspaceId), since: Date.now() },
    };
    d.body.progress = `Waiting for ${list(names)} to stop`;
  }
  if (names.length)
    d.event(
      `Stopping ${list(names)} to make room. Files, working changes and app data are kept there; start it again any time.`,
      "system",
    );
  return d.commit(db);
}
const list = (names: string[]) =>
  names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/* Resets working files to project main. A checkpoint keeps the attempt; shared snapshots
   on tasks are unaffected. */
export async function discard({ db, ...ctx }: Ctx, input: Versioned): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  const repos = await projectRepos(db, ctx.accountId, d.row.projectId, d.body.repos);
  const count = d.body.fileManifest
    ? Object.values(d.body.fileManifest).reduce(
        (n, files) => n + Object.values(files).filter((file) => file.changed).length,
        0,
      ) + Object.values(d.body.deletedFiles ?? {}).reduce((n, files) => n + files.length, 0)
    : d.body.repos.reduce((n, slug) => {
        const main = repos.find((r) => r.slug === slug)?.files ?? {};
        return n + Object.entries(d.body.files[slug] ?? {}).filter(([file, content]) => main[file] !== content).length;
      }, 0);
  if (!count) throw refuse("There are no working changes to discard.");
  checkpoint(d, "Before discarding working changes");
  d.supersede();
  for (const slug of d.body.repos) d.body.files[slug] = clone(repos.find((r) => r.slug === slug)?.files ?? {});
  delete d.body.fileManifest;
  delete d.body.deletedFiles;
  d.body.baseSha = Object.fromEntries(repos.map((r) => [r.slug, r.sha]));
  delete d.body.product;
  if (isLive(d)) d.body.live = { ...(d.body.live ?? { turn: "idle", steps: 0 }), resync: true };
  if (d.status === "waiting") {
    d.status = "running";
    d.body.progress = "Working files match project main";
  }
  d.event(`Discarded ${count} working ${count === 1 ? "change" : "changes"}. Files now match project main.`, "system");
  return d.commit(db);
}

/* Removes the workspace, its terminals, events and app data, and its app links. Shared and
   merged snapshots stay on their tasks; connected agents lose the connection. */
export async function remove({ db, ...ctx }: Ctx, input: Versioned) {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.body.modelReservation || d.body.automationBudget?.inFlight)
    throw refuse(
      "This workspace has an unresolved model allocation. Wait for its request to finish before deleting it.",
    );
  // Sandbox safety and durability
  const backups = await db
    .select({ id: schema.sandboxBackups.id })
    .from(schema.sandboxBackups)
    .where(
      and(
        eq(schema.sandboxBackups.workspaceId, d.id),
        eq(schema.sandboxBackups.accountId, ctx.accountId),
        eq(schema.sandboxBackups.ownerUserId, ctx.userId),
      ),
    );
  if (backups.length)
    await schedule(db, {
      accountId: ctx.accountId,
      kind: "sandbox.deleteBackups",
      payload: { workspaceId: d.id, backupIds: backups.map((backup) => backup.id) },
    });
  const peers = await db
    .select()
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        eq(agentWorkspaces.projectId, d.row.projectId),
      ),
    );
  for (const peer of peers) {
    const body = peer.body as { collaborators?: string[] };
    if (peer.id === d.id || !body.collaborators?.includes(d.id)) continue;
    await db
      .update(agentWorkspaces)
      .set({
        body: sql`jsonb_set(${agentWorkspaces.body}, '{collaborators}', ${jsonText(body.collaborators.filter((c) => c !== d.id))}::jsonb)`,
        revision: sql`${agentWorkspaces.revision} + 1`,
      })
      .where(eq(agentWorkspaces.id, peer.id));
  }
  await db.delete(agentHandoffs).where(eq(agentHandoffs.fromWorkspaceId, d.id));
  await db.delete(agentHandoffs).where(eq(agentHandoffs.toWorkspaceId, d.id));
  await db.delete(previewGrants).where(eq(previewGrants.workspaceId, d.id));
  await db.delete(agentWorkspaces).where(eq(agentWorkspaces.id, d.id));
  return { id: d.id, projectId: d.row.projectId };
}

/* A new spending limit. Below recorded usage pauses model work; raising it above usage
   resumes an agent that was paused at its limit (applyLimit). */
export async function setLimit({ db, ...ctx }: Ctx, input: Versioned & { limit: number }): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  d.body.usage.limit = input.limit;
  const u = usageOf(d);
  if (u.total >= input.limit && ["running", "waiting"].includes(d.status)) pauseForLimit(d);
  else if (d.status === "paused" && d.body.pauseReason === "limit" && u.total < input.limit) {
    d.status = resumedStatus(d);
    delete d.body.pauseReason;
    delete d.body.limitShortfall;
    d.body.progress = "Resumed after raising the limit";
    const term = d.terminal("agent");
    if (term) term.status = d.status;
    d.event(`Limit raised to ${money(input.limit)}. Agent resumed.`, "system");
    continuePending(d);
  }
  return d.commit(db);
}

/* Future instructions use another model or way of reaching it: a compatible new session,
   with task context but no transferred caches (prSet). */
export async function setAiAccess(
  { db, ...ctx }: Ctx,
  input: Versioned & { source: string; model: string },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  await requireProjectModel(db, ctx, d.row.projectId, input.source, input.model);
  const spec = SOURCES[input.source];
  if (!spec || !spec.models.includes(input.model) || !MODELS.some((m) => m.id === input.model))
    throw refuse("Choose a model supported by this AI source.");
  await requireAgentModel(db, ctx, input.source, input.model);
  if (spec.hosted === false && computeTargetOf(d.body).kind === "managed")
    throw refuse(
      `${spec.name} can’t run on ${builtInComputeName(process.env)} yet. Move this workspace to your own compute first.`,
    );
  if ((isLive(d) && ["running", "waiting"].includes(d.status)) || (d.body.product?.phase === "building" && ready(d)))
    throw refuse(
      "Pause model work before changing its source or model. The remaining step can continue after you choose a source and resume.",
    );
  const previous = d.body.aiAccess ?? { source: "veltic", session: 1 };
  if (previous.source !== input.source || d.model !== input.model) {
    d.body.aiAccess = { source: input.source, session: (previous.session || 1) + 1 };
    d.event(
      `Future instructions use ${spec.name} / ${input.model}. A compatible session receives task context and references; full transcripts and provider caches are not transferred.`,
      "system",
    );
  }
  d.model = input.model;
  return d.commit(db);
}

/* Starts or stops one app process. The agent and other processes are unaffected. */
export async function setProcess(
  { db, ...ctx }: Ctx,
  input: Versioned & { terminalId: string; action: "start" | "stop" },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId, input.expectedRevision);
  if (d.status === "stopped") throw refuse("Start the workspace first. Its compute is stopped.");
  const t = d.terminal(input.terminalId);
  if (!t || t.id === "agent" || t.nativeTarget) throw refuse("This terminal has no app process to start or stop.");
  if (isLive(d)) {
    liveProcess(d, t.id, input.action);
    t.status = input.action === "start" ? "starting" : "stopping";
    return d.commit(db);
  }
  t.status = input.action === "start" ? "running" : "stopped";
  t.lines.push(
    `$ ${input.action === "start" ? t.command : "stop"}`,
    input.action === "start" ? `✓ Ready${t.port ? ` on port ${t.port}` : ""}` : "Process stopped",
  );
  return d.commit(db);
}

export async function addTerminal(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; repo: string; name: string },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId);
  if (!d.body.repos.includes(input.repo)) throw refuse("Choose a repository in this workspace.");
  d.body.terminals.push({
    id: `terminal-${randomUUID().slice(0, 8)}`,
    name: input.name,
    repo: input.repo,
    command: "bash",
    status: d.status === "stopped" ? "stopped" : "running",
    lines: [`Private shell · /workspace/${input.repo}`, "Type help for demo commands."],
  });
  return d.commit(db);
}

/* Closes a terminal tab. An app terminal's process stops with it (in live mode, in the
   sandbox); the agent's own output can't be closed. */
export async function closeTerminal(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; terminalId: string },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId);
  const t = d.terminal(input.terminalId);
  if (!t || t.id === "agent" || t.nativeTarget) throw refuse("This terminal can't be closed.");
  if (isLive(d)) {
    const live = d.body.live ?? { turn: "idle", steps: 0 };
    const proc = live.processes?.find((p) => `app-${p.name}` === t.id);
    if (proc) {
      live.processes = live.processes?.filter((p) => p !== proc);
      live.queue = [
        ...(live.queue ?? []),
        { id: randomUUID(), type: "process", terminalId: t.id, action: "stop", name: proc.name },
      ];
    }
    d.body.live = live;
  }
  d.body.terminals = d.body.terminals.filter((x) => x.id !== t.id);
  return d.commit(db);
}

/* The simulated shell understands pwd, status, clear and help; nothing is executed. */
export async function runCommand(
  { db, ...ctx }: Ctx,
  input: { workspaceId: string; terminalId: string; command: string },
): Promise<Workspace> {
  const d = await own(db, ctx, input.workspaceId);
  const t = d.terminal(input.terminalId);
  if (!t) throw refuse("This terminal isn’t open.");
  const command = input.command.trim();
  if (isLive(d) && command !== "clear") {
    t.lines.push(`$ ${command}`);
    liveCommand(d, t.id, command);
    return d.commit(db, { bump: false });
  }
  if (command === "clear") t.lines = [];
  else
    t.lines.push(
      `$ ${command}`,
      command === "pwd"
        ? `/workspace/${t.repo}`
        : command === "status"
          ? `${t.name}: ${t.status}${t.port ? ` · port ${t.port}` : ""}`
          : command === "help"
            ? "Demo commands: pwd, status, clear, help. No real shell is connected."
            : "This prototype does not execute commands. Try help.",
    );
  return d.commit(db, { bump: false });
}

/* How far you've read; drives the Since you were away marker. Not a versioned change. */
export async function markSeen({ db, ...ctx }: Ctx, input: { workspaceId: string; seq: number }) {
  const d = await own(db, ctx, input.workspaceId);
  const last = d.stored.at(-1)?.seq ?? 0;
  const seen = Math.min(input.seq, last);
  const before = d.body.seen?.[ctx.userId] ?? 0;
  if (before < seen) {
    /* Catch up starts from what you had seen before your first visit (cnInit). */
    d.body.continuityRead ??= { count: before, at: null };
    d.body.seen = { ...d.body.seen, [ctx.userId]: seen };
    await d.commit(db, { bump: false });
  }
  return { seen: d.body.seen?.[ctx.userId] ?? seen };
}

export async function markCaughtUp({ db, ...ctx }: Ctx, input: { workspaceId: string; count: number }) {
  const d = await own(db, ctx, input.workspaceId);
  d.body.continuityRead = { count: Math.min(input.count, d.stored.length), at: new Date().toISOString() };
  return d.commit(db, { bump: false });
}
