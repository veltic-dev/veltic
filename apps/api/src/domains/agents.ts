// MCP
import { defaultAgentInput } from "../agents-defaults.ts";
import * as agents from "@veltic/agents";
import * as board from "@veltic/board";
import { schema, type Db, type JobHandler } from "@veltic/db";
import { contracts } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { resolveAuth, type Auth } from "../auth.ts";
import { demoOnly } from "../demo-only.ts";
import { getHostHub } from "../hosts/hub.ts";
import { authorizeInstance } from "../instance-access.ts";
import { driverFor, type SandboxDriver } from "@veltic/sandbox";
import { liveSecret } from "../live.ts";
import { forgetShareChecks } from "../preview-share-checks.ts";
import { workspaceStartContext } from "../agents-start-context.ts";
import { op, type OpCtx, type OpInput } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

/* The instance runner's memory (when it is the configured driver), the owner's devices and
   whether the caller operates this instance, for the capacity dialog. */
async function capacitySources(ctx: OpCtx): Promise<agents.CapacitySources> {
  let runner: SandboxDriver | null = null;
  try {
    runner = process.env.SANDBOX_DRIVER === "runner" ? driverFor("runner") : null;
  } catch {
    runner = null;
  }
  const hub = getHostHub();
  return {
    memory: async () => (runner?.memory ? await runner.memory() : null),
    hostState: (id) => {
      const state = hub?.state(id);
      return state ? { online: hub!.online(id), paused: state.paused } : undefined;
    },
    hostsEnabled: hub?.connection.enabled ?? false,
    operator: await authorizeInstance(ctx).then(
      () => true,
      () => false,
    ),
  };
}

/* Starting an agent on a task in To do moves it to In progress through the board, the only
   writer of task state (mockups-mvp/app.js createAgent). */
async function startAgent(ctx: OpCtx, input: OpInput<typeof contracts.startAgent>) {
  const workspace = await agents.start(ctx, input);
  if (input.taskId) {
    const [task] = await ctx.db
      .select({ status: schema.tasks.status, revision: schema.tasks.revision })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.id, input.taskId), eq(schema.tasks.accountId, ctx.accountId)));
    if (task?.status === "todo")
      await board.moveTask(ctx, { taskId: input.taskId, to: "doing", expectedRevision: task.revision });
  }
  return workspace;
}

export const agentOps = {
  startDefaultAgent: op(contracts.startDefaultAgent, async (ctx, input) =>
    startAgent(ctx, await defaultAgentInput(ctx, input)),
  ),
  nativeState: op(contracts.nativeState, (ctx, input) => agents.nativeState({ ...ctx, secret: liveSecret() }, input)),
  nativeScreenshot: op(contracts.nativeScreenshot, (ctx, input) =>
    agents.nativeScreenshot({ ...ctx, secret: liveSecret() }, input),
  ),
  nativeBuild: op(contracts.nativeBuild, (ctx, input) => agents.nativeBuild({ ...ctx, secret: liveSecret() }, input)),
  simulator: op(contracts.simulator, (ctx, input) => agents.simulator({ ...ctx, secret: liveSecret() }, input)),
  listWorkspaces: op(contracts.listWorkspaces, agents.listMine),
  getWorkspace: op(contracts.getWorkspace, agents.get),
  /* Workspace files */
  listWorkspaceFiles: op(contracts.listWorkspaceFiles, agents.listFiles),
  readWorkspaceFile: op(contracts.readWorkspaceFile, (ctx, input) =>
    agents.readFile({ ...ctx, secret: liveSecret() }, input),
  ),
  listEvents: op(contracts.listEvents, agents.events),
  listChanges: op(contracts.listChanges, agents.changes),
  listHandoffs: op(contracts.listHandoffs, agents.handoffs),
  listPreviewGrants: op(contracts.listPreviewGrants, agents.grants),
  livePreview: op(contracts.livePreview, (ctx, input) => agents.livePreview({ ...ctx, secret: liveSecret() }, input)),
  liveShot: op(contracts.liveShot, agents.liveShot),
  upload: op(contracts.upload, agents.upload),
  listNotes: op(contracts.listNotes, agents.notes),
  startAgent: op(contracts.startAgent, startAgent),
  pauseWorkspace: op(contracts.pauseWorkspace, agents.pause),
  resumeWorkspace: op(contracts.resumeWorkspace, agents.resume),
  stopWorkspace: op(contracts.stopWorkspace, agents.stop),
  restartWorkspace: op(contracts.restartWorkspace, (ctx, input) =>
    agents.startWorkspace({ ...ctx, ...workspaceStartContext() }, input),
  ),
  capacity: op(contracts.capacity, async (ctx, input) =>
    agents.capacityView({ ...ctx, ...(await capacitySources(ctx)) }, input),
  ),
  startAfterStopping: op(contracts.startAfterStopping, (ctx, input) =>
    agents.startAfterStopping({ ...ctx, ...workspaceStartContext() }, input),
  ),
  discardChanges: op(contracts.discardChanges, agents.discard),
  deleteWorkspace: op(contracts.deleteWorkspace, agents.remove),
  setLimit: op(contracts.setLimit, agents.setLimit),
  setAiAccess: op(contracts.setAiAccess, agents.setAiAccess),
  sendMessage: op(contracts.sendMessage, (ctx, input) => agents.send({ ...ctx, ...workspaceStartContext() }, input)),
  cliSignIn: op(contracts.cliSignIn, agents.cliSignIn),
  answerQuestion: op(contracts.answerQuestion, agents.answer),
  setWorkMode: op(contracts.setWorkMode, agents.setMode),
  buildPlan: op(contracts.buildPlan, agents.build),
  editPlan: op(contracts.editPlan, agents.editPlan),
  fixCheck: op(contracts.fixCheck, agents.fix),
  rerunChecks: op(contracts.rerunChecks, agents.rerunChecks),
  runQueued: op(contracts.runQueued, agents.runQueued),
  cancelQueued: op(contracts.cancelQueued, agents.cancelQueued),
  saveContext: op(contracts.saveContext, agents.saveContext),
  saveCheckpoint: op(contracts.saveCheckpoint, agents.saveCheckpoint),
  restoreCheckpoint: op(contracts.restoreCheckpoint, agents.restoreCheckpoint),
  interruptWorker: op(contracts.interruptWorker, demoOnly("Interrupting a worker on purpose", agents.interrupt)),
  recoverWorker: op(contracts.recoverWorker, demoOnly("Recovering a simulated worker interruption", agents.recover)),
  setProcess: op(contracts.setProcess, agents.setProcess),
  /* Preview services */
  startService: op(contracts.startService, agents.startService),
  addTerminal: op(contracts.addTerminal, agents.addTerminal),
  closeTerminal: op(contracts.closeTerminal, agents.closeTerminal),
  runCommand: op(contracts.runCommand, agents.runCommand),
  markSeen: op(contracts.markSeen, agents.markSeen),
  markCaughtUp: op(contracts.markCaughtUp, agents.markCaughtUp),
  connectAgent: op(contracts.connectAgent, agents.connect),
  disconnectAgent: op(contracts.disconnectAgent, agents.disconnect),
  sendHandoff: op(contracts.sendHandoff, agents.sendHandoff),
  acceptHandoff: op(contracts.acceptHandoff, agents.acceptHandoff),
  shareApp: op(contracts.shareApp, agents.share),
  revokeAppLink: {
    ...op(contracts.revokeAppLink, agents.revoke),
    afterCommit: (_ctx: OpCtx, grant: { id: string }) => forgetShareChecks(grant.id),
  },
  pinAppLink: op(contracts.pinAppLink, agents.pin),
  setAppLinkOptions: {
    ...op(contracts.setAppLinkOptions, agents.setLinkOptions),
    afterCommit: (_ctx: OpCtx, grant: { id: string }) => forgetShareChecks(grant.id),
  },
  sendFeedback: op(contracts.sendFeedback, agents.sendFeedback),
  planRevision: op(contracts.planRevision, agents.planRevision),
  saveNote: op(contracts.saveNote, agents.saveNote),
  removeNote: op(contracts.removeNote, agents.removeNote),
};

export const agentsRouter = t.router({
  startDefault: asMutation(agentOps.startDefaultAgent),
  nativeState: asQuery(agentOps.nativeState),
  nativeScreenshot: asQuery(agentOps.nativeScreenshot),
  nativeBuild: asMutation(agentOps.nativeBuild),
  simulator: asMutation(agentOps.simulator),
  listMine: asQuery(agentOps.listWorkspaces),
  get: asQuery(agentOps.getWorkspace),
  /* Workspace files */
  files: asQuery(agentOps.listWorkspaceFiles),
  file: asQuery(agentOps.readWorkspaceFile),
  events: asQuery(agentOps.listEvents),
  changes: asQuery(agentOps.listChanges),
  handoffs: asQuery(agentOps.listHandoffs),
  previewGrants: asQuery(agentOps.listPreviewGrants),
  livePreview: asQuery(agentOps.livePreview),
  liveShot: asQuery(agentOps.liveShot),
  upload: asQuery(agentOps.upload),
  notes: asQuery(agentOps.listNotes),
  start: asMutation(agentOps.startAgent),
  pause: asMutation(agentOps.pauseWorkspace),
  resume: asMutation(agentOps.resumeWorkspace),
  stop: asMutation(agentOps.stopWorkspace),
  startWorkspace: asMutation(agentOps.restartWorkspace),
  capacity: asQuery(agentOps.capacity),
  startAfterStopping: asMutation(agentOps.startAfterStopping),
  discard: asMutation(agentOps.discardChanges),
  delete: asMutation(agentOps.deleteWorkspace),
  setLimit: asMutation(agentOps.setLimit),
  setAiAccess: asMutation(agentOps.setAiAccess),
  send: asMutation(agentOps.sendMessage),
  cliSignIn: asMutation(agentOps.cliSignIn),
  answer: asMutation(agentOps.answerQuestion),
  setMode: asMutation(agentOps.setWorkMode),
  build: asMutation(agentOps.buildPlan),
  editPlan: asMutation(agentOps.editPlan),
  fix: asMutation(agentOps.fixCheck),
  rerunChecks: asMutation(agentOps.rerunChecks),
  runQueued: asMutation(agentOps.runQueued),
  cancelQueued: asMutation(agentOps.cancelQueued),
  saveContext: asMutation(agentOps.saveContext),
  saveCheckpoint: asMutation(agentOps.saveCheckpoint),
  restoreCheckpoint: asMutation(agentOps.restoreCheckpoint),
  interrupt: asMutation(agentOps.interruptWorker),
  recover: asMutation(agentOps.recoverWorker),
  process: asMutation(agentOps.setProcess),
  /* Preview services */
  startService: asMutation(agentOps.startService),
  addTerminal: asMutation(agentOps.addTerminal),
  closeTerminal: asMutation(agentOps.closeTerminal),
  runCommand: asMutation(agentOps.runCommand),
  markSeen: asMutation(agentOps.markSeen),
  markCaughtUp: asMutation(agentOps.markCaughtUp),
  connect: asMutation(agentOps.connectAgent),
  disconnect: asMutation(agentOps.disconnectAgent),
  sendHandoff: asMutation(agentOps.sendHandoff),
  acceptHandoff: asMutation(agentOps.acceptHandoff),
  shareApp: asMutation(agentOps.shareApp),
  revokeAppLink: asMutation(agentOps.revokeAppLink),
  pinAppLink: asMutation(agentOps.pinAppLink),
  setAppLinkOptions: asMutation(agentOps.setAppLinkOptions),
  sendFeedback: asMutation(agentOps.sendFeedback),
  planRevision: asMutation(agentOps.planRevision),
  saveNote: asMutation(agentOps.saveNote),
  removeNote: asMutation(agentOps.removeNote),
});

/* The simulated engine's steps (see @veltic/agents runStep), run by the API worker. */
export const agentJobs: Record<string, JobHandler> = {
  "agents.nativeBuild": (db, job) => agents.runNativeBuild(db, job.accountId, job.payload, liveSecret()),
  "agents.step": (db, job) => agents.runStep(db, job.accountId, job.payload),
};

/* cleanup area: the app origin no longer serves the sample app. These two GETs only
   bounce the browser to the workspace's preview origin, minting a preview ticket for a
   signed-in viewer (the owner following a workspace link, or a project member opening a
   project app link); the preview server trades it for its cookie and previewState
   enforces the grant, audience, expiry and revocation on every check. A guest view
   (?guest=1) deliberately gets no ticket. */
const bounceQuery = z.object({
  service: z.string().max(80).optional(),
  guest: z.string().optional(),
});
const ticketFor = (viewer: { userId: string; sessionId?: string } | null, workspaceId: string, guest: boolean) =>
  viewer?.sessionId && !guest
    ? agents.issueTicket(liveSecret(), {
        w: workspaceId,
        u: viewer.userId,
        s: viewer.sessionId,
        p: 3000,
        e: agents.ticketExpiry(),
      })
    : null;

export function registerPreviewBounce(app: FastifyInstance, db: Db, auth: Auth) {
  app.get("/preview-app/w/:workspaceId", async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const q = bounceQuery.parse(request.query);
    const viewer = await resolveAuth(auth, db, request.headers);
    const [workspace] = await db
      .select({ engine: sql<string>`${schema.agentWorkspaces.body}->>'engine'` })
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, workspaceId));
    if (viewer && q.guest !== "1" && workspace?.engine === "live") {
      const preview = await agents.livePreview(
        { ...viewer, db, secret: liveSecret() },
        { workspaceId, service: q.service },
      );
      if (preview.url) return reply.redirect(preview.url);
      return reply.status(404).send(preview.message);
    }
    const target = new URL(`${agents.previewOrigin(workspaceId)}/`);
    const ticket = ticketFor(viewer, workspaceId, q.guest === "1");
    if (ticket) target.searchParams.set("__vt", ticket);
    if (q.service) target.searchParams.set("service", q.service);
    if (q.guest) target.searchParams.set("guest", q.guest);
    return reply.redirect(target.href);
  });
  app.get("/preview-app/s/:token", async (request, reply) => {
    const { token } = request.params as { token: string };
    const q = bounceQuery.parse(request.query);
    const workspaceId = await agents.shareWorkspace(db, token);
    if (!workspaceId)
      return reply
        .status(404)
        .type("text/html; charset=utf-8")
        .send("<!doctype html><meta charset=utf-8><title>Preview not found</title><h1>This preview is private</h1>");
    const viewer = await resolveAuth(auth, db, request.headers);
    const target = new URL(`${agents.previewOrigin(workspaceId)}/preview-app/s/${token}`);
    const ticket = ticketFor(viewer, workspaceId, q.guest === "1");
    if (ticket) target.searchParams.set("__vt", ticket);
    if (q.guest) target.searchParams.set("guest", q.guest);
    return reply.redirect(target.href);
  });
}
