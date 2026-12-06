import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import {
  agentEvent,
  agentNote,
  handoff,
  previewAudience,
  previewGrant,
  previewMode,
  startAgentInput,
  workMode,
  workspace,
  workspaceChanges,
} from "../domain/agents.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";
import { nativeBuildInput, nativeState, simulatorInput, simulatorResult } from "../domain/native.ts";
import { spendingLimit } from "../domain/limits.ts";
/* Preview services */
import { appProcess } from "../domain/repos.ts";
import { capacityView } from "../domain/capacity.ts";

/* Private agent workspaces (mockups-mvp agents.html, agent.html, workspace.js, lifecycle.js,
   workflows.js, delegation.js, continuity.js). Every operation is owner-scoped: someone
   else's workspace is NOT_FOUND. External effects (models, sandboxes, terminals, hosting)
   are simulated by the agents engine. */
const ws = { workspaceId: id };
const versioned = { workspaceId: id, expectedRevision: revision, idempotencyKey };
const act = { workspaceId: id, idempotencyKey };
const text = (max: number) => z.string().trim().min(1).max(max);
/* An image the owner sends their agent: base64 without a data: prefix, already scaled down by
   the composer (about 2000px on the long side). */
export const imageUpload = z.object({
  name: z.string().trim().max(200),
  type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
  data: z
    .string()
    .max(7_000_000)
    .regex(/^[A-Za-z0-9+/]+=*$/, "Images are sent as base64."),
});
export const MESSAGE_IMAGES = 4;

export const agentContracts = {
  // MCP and other clients can start with the same saved defaults as the web.
  startDefaultAgent: mutation({
    name: "agents.startDefault",
    path: "/projects/:projectId/agents/start",
    scope: "project",
    summary: "Start your own agent using your saved default model and project defaults",
    input: startAgentInput
      .pick({ projectId: true, taskId: true, prompt: true })
      .extend({ limitUsd: spendingLimit.optional(), idempotencyKey }),
    output: workspace,
  }),
  /* android: these four operations also cover the Android emulator (platform "android"). */
  nativeState: query({
    name: "agents.nativeState",
    path: "/workspaces/:workspaceId/native",
    summary: "Native build status, simulators and emulators in your host workspace",
    scope: "owner",
    input: z.object(ws),
    output: nativeState,
  }),
  nativeScreenshot: query({
    name: "agents.nativeScreenshot",
    path: "/workspaces/:workspaceId/native/screenshot",
    summary: "The screen of your workspace's simulator, emulator or macOS app window",
    scope: "owner",
    input: simulatorInput.pick({ device: true, platform: true }).extend(ws),
    output: simulatorResult,
  }),
  nativeBuild: mutation({
    name: "agents.nativeBuild",
    path: "/workspaces/:workspaceId/native/build",
    summary: "Queue a real native build and run in your host workspace (Xcode, or Gradle for Android)",
    scope: "owner",
    input: nativeBuildInput.extend(versioned),
    output: z.object({ accepted: z.literal(true) }),
  }),
  simulator: mutation({
    name: "agents.simulator",
    path: "/workspaces/:workspaceId/native/input",
    summary: "Control your workspace's simulator or Android emulator",
    scope: "owner",
    input: simulatorInput.extend(act),
    output: simulatorResult,
  }),
  listWorkspaces: query({
    name: "agents.listMine",
    path: "/workspaces",
    summary: "Your private agent workspaces, optionally in one project",
    scope: "owner",
    input: z.object({ projectId: id.optional() }),
    output: z.array(workspace),
  }),
  getWorkspace: query({
    name: "agents.get",
    path: "/workspaces/:workspaceId",
    summary: "One of your private agent workspaces",
    scope: "owner",
    input: z.object(ws),
    output: workspace,
  }),
  /* Workspace files: trees carry metadata; content is read only when a file opens. */
  listWorkspaceFiles: query({
    name: "agents.files",
    path: "/workspaces/:workspaceId/files",
    summary: "A page of file metadata from your private workspace",
    scope: "owner",
    input: z.object({
      ...ws,
      repo: text(120),
      cursor: z.string().max(1000).optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }),
    output: z.object({
      entries: z.array(
        z.object({
          path: z.string(),
          size: z.number().nonnegative(),
          kind: z.enum(["text", "image", "binary"]),
          hash: z.string(),
          changed: z.boolean(),
        }),
      ),
      nextCursor: z.string().nullable(),
    }),
  }),
  readWorkspaceFile: query({
    name: "agents.file",
    path: "/workspaces/:workspaceId/file",
    summary: "Read one authorized, redacted working file or image preview",
    scope: "owner",
    input: z.object({ ...ws, repo: text(120), path: text(1000), checkpointId: z.string().max(120).optional() }),
    output: z.object({
      path: z.string(),
      size: z.number().nonnegative(),
      kind: z.enum(["text", "image", "binary"]),
      hash: z.string(),
      changed: z.boolean(),
      content: z.string().optional(),
      src: z.string().optional(),
      message: z.string().optional(),
    }),
  }),
  listEvents: query({
    name: "agents.events",
    path: "/workspaces/:workspaceId/events",
    summary: "A private workspace's events after a sequence number",
    scope: "owner",
    input: z.object({ workspaceId: id, after: z.coerce.number().int().nonnegative().default(0) }),
    output: z.array(agentEvent),
  }),
  listChanges: query({
    name: "agents.changes",
    path: "/workspaces/:workspaceId/changes",
    summary: "Working files that differ from project main, with both snapshots",
    scope: "owner",
    input: z.object(ws),
    output: workspaceChanges,
  }),
  listHandoffs: query({
    name: "agents.handoffs",
    path: "/workspaces/:workspaceId/handoffs",
    summary: "Handoffs to and from one of your agents",
    scope: "owner",
    input: z.object(ws),
    output: z.array(handoff),
  }),
  listPreviewGrants: query({
    name: "agents.previewGrants",
    path: "/workspaces/:workspaceId/app-links",
    summary: "App links you created for a workspace's preview",
    scope: "owner",
    input: z.object(ws),
    output: z.array(previewGrant),
  }),
  livePreview: query({
    name: "agents.livePreview",
    path: "/workspaces/:workspaceId/live-preview",
    summary: "A short-lived ticket link to your workspace's app on its own preview origin",
    scope: "owner",
    input: z.object({ ...ws, service: z.string().max(80).optional() }),
    output: z.object({ url: z.string().nullable(), message: z.string() }),
  }),
  upload: query({
    name: "agents.upload",
    path: "/workspaces/:workspaceId/uploads/:uploadId",
    summary: "An image you sent your agent",
    scope: "owner",
    input: z.object({ ...ws, uploadId: id }),
    output: z.object({ name: z.string(), src: z.string() }),
  }),
  liveShot: query({
    name: "agents.liveShot",
    path: "/workspaces/:workspaceId/shots/:shotId",
    summary: "A screenshot your live agent took of its app",
    scope: "owner",
    input: z.object({ ...ws, shotId: id }),
    output: z.object({ path: z.string(), viewport: z.string(), src: z.string(), createdAt: z.string() }),
  }),
  listNotes: query({
    name: "agents.notes",
    path: "/projects/:projectId/private-notes",
    summary: "Your private notes for your own agents in a project",
    scope: "owner",
    input: z.object({ projectId: id }),
    output: z.array(agentNote),
  }),

  startAgent: mutation({
    name: "agents.start",
    path: "/projects/:projectId/workspaces",
    summary: "Start an agent in a new private workspace",
    scope: "owner",
    input: startAgentInput.extend({ idempotencyKey }),
    output: workspace,
  }),
  pauseWorkspace: mutation({
    name: "agents.pause",
    path: "/workspaces/:workspaceId/pause",
    summary: "Pause an agent's model work; app processes keep running",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  resumeWorkspace: mutation({
    name: "agents.resume",
    path: "/workspaces/:workspaceId/resume",
    summary: "Resume a paused agent within its spending limit",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  stopWorkspace: mutation({
    name: "agents.stop",
    path: "/workspaces/:workspaceId/stop",
    summary: "Stop workspace compute; files, working changes and app data are retained",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  restartWorkspace: mutation({
    name: "agents.startWorkspace",
    path: "/workspaces/:workspaceId/start",
    summary: "Start a stopped workspace from its retained files and app data",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  capacity: query({
    name: "agents.capacity",
    path: "/workspaces/:workspaceId/capacity",
    summary:
      "What holds this server's memory when your workspace cannot start: your own running workspaces, others as a count",
    scope: "owner",
    input: z.object(ws),
    output: capacityView,
  }),
  startAfterStopping: mutation({
    name: "agents.startAfterStopping",
    path: "/workspaces/:workspaceId/start-after-stopping",
    summary: "Stop compute of your chosen workspaces (files and app data kept), then start this one",
    scope: "owner",
    input: z.object({
      ...versioned,
      stop: z
        .array(z.object({ workspaceId: id, expectedRevision: revision }))
        .min(1)
        .max(10),
    }),
    output: workspace,
  }),
  discardChanges: mutation({
    name: "agents.discard",
    path: "/workspaces/:workspaceId/discard",
    summary: "Reset working files to project main, keeping a checkpoint of the attempt",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  deleteWorkspace: mutation({
    name: "agents.delete",
    path: "/workspaces/:workspaceId/delete",
    summary: "Delete a workspace, its terminals and app data, and revoke its app links",
    scope: "owner",
    input: z.object(versioned),
    output: z.object({ id, projectId: id }),
  }),
  setLimit: mutation({
    name: "agents.setLimit",
    path: "/workspaces/:workspaceId/limit",
    summary: "Change an agent's spending limit; below recorded usage pauses it",
    scope: "owner",
    input: z.object({ ...versioned, limit: spendingLimit }),
    output: workspace,
  }),
  setAiAccess: mutation({
    name: "agents.setAiAccess",
    path: "/workspaces/:workspaceId/ai-access",
    summary: "Choose the model and how it's reached for future instructions",
    scope: "owner",
    input: z.object({ ...versioned, source: text(40), model: text(80) }),
    output: workspace,
  }),
  sendMessage: mutation({
    name: "agents.send",
    path: "/workspaces/:workspaceId/messages",
    summary: "Message your agent, steer it now or queue the instruction",
    scope: "owner",
    input: z
      .object({
        ...act,
        expectedRevision: revision.optional(),
        message: z.string().trim().max(5000).default(""),
        images: z.array(imageUpload).max(MESSAGE_IMAGES).default([]),
        mode: workMode.optional(),
        timing: z.enum(["now", "next"]).optional(),
      })
      .refine((v) => v.message.length > 0 || v.images.length > 0, {
        message: "Write a message or attach an image.",
        path: ["message"],
      }),
    output: workspace,
  }),
  cliSignIn: mutation({
    name: "agents.cliSignIn",
    path: "/workspaces/:workspaceId/cli-sign-in",
    summary: "Type the code from the provider's sign-in page into your coding CLI's sign-in (never stored)",
    scope: "owner",
    input: z.object({ ...act, code: z.string().trim().min(4).max(400) }),
    output: z.object({ ok: z.boolean() }),
  }),
  answerQuestion: mutation({
    name: "agents.answer",
    path: "/workspaces/:workspaceId/questions/:seq/answer",
    summary: "Answer the agent's question; a changed or answered question is refused",
    scope: "owner",
    /* The event sequence guards the question. Native clients can additionally guard the
       workspace revision; existing web answers tolerate background progress. */
    input: z.object({
      ...act,
      seq: z.coerce.number().int().positive(),
      answer: text(2000),
      expectedRevision: revision.optional(),
    }),
    output: workspace,
  }),
  setWorkMode: mutation({
    name: "agents.setMode",
    path: "/workspaces/:workspaceId/mode",
    summary: "Build, Plan or Discuss for the next instruction",
    scope: "owner",
    input: z.object({ ...act, mode: workMode }),
    output: workspace,
  }),
  buildPlan: mutation({
    name: "agents.build",
    path: "/workspaces/:workspaceId/build",
    summary: "Build the proposed approach",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  editPlan: mutation({
    name: "agents.editPlan",
    path: "/workspaces/:workspaceId/plan",
    summary: "Edit the proposed approach before building",
    scope: "owner",
    input: z.object({ ...versioned, steps: z.array(text(400)).min(1).max(8) }),
    output: workspace,
  }),
  fixCheck: mutation({
    name: "agents.fix",
    path: "/workspaces/:workspaceId/fix",
    summary: "Correct the failing check and recheck the new revision",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  rerunChecks: mutation({
    name: "agents.rerunChecks",
    path: "/workspaces/:workspaceId/checks",
    summary: "Run the workspace checks again for the current working revision",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  runQueued: mutation({
    name: "agents.runQueued",
    path: "/workspaces/:workspaceId/queue/:instructionId/run",
    summary: "Run a queued instruction now",
    scope: "owner",
    input: z.object({ ...versioned, instructionId: text(80) }),
    output: workspace,
  }),
  cancelQueued: mutation({
    name: "agents.cancelQueued",
    path: "/workspaces/:workspaceId/queue/:instructionId/cancel",
    summary: "Cancel a queued instruction",
    scope: "owner",
    input: z.object({ ...act, instructionId: text(80) }),
    output: workspace,
  }),
  saveContext: mutation({
    name: "agents.saveContext",
    path: "/workspaces/:workspaceId/context",
    summary: "Private instructions, file references and attachments for the next instruction",
    scope: "owner",
    input: z.object({
      ...act,
      instructions: z.string().max(3000),
      references: z.array(z.string().max(300)).max(20),
      attachments: z
        .array(z.object({ name: z.string().max(200), type: z.string().max(60), data: z.string().max(280_000) }))
        .max(3),
    }),
    output: workspace,
  }),
  saveCheckpoint: mutation({
    name: "agents.saveCheckpoint",
    path: "/workspaces/:workspaceId/checkpoints",
    summary: "Save a restore point for working code and app data",
    scope: "owner",
    input: z.object(act),
    output: workspace,
  }),
  restoreCheckpoint: mutation({
    name: "agents.restoreCheckpoint",
    path: "/workspaces/:workspaceId/checkpoints/:checkpointId/restore",
    summary: "Restore working code, and optionally app data, from a checkpoint",
    scope: "owner",
    input: z.object({ ...versioned, checkpointId: text(80), keep: z.boolean(), data: z.boolean() }),
    output: workspace,
  }),
  interruptWorker: mutation({
    name: "agents.interrupt",
    path: "/workspaces/:workspaceId/interrupt",
    summary: "Simulate an interrupted worker; files and app data are retained",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  recoverWorker: mutation({
    name: "agents.recover",
    path: "/workspaces/:workspaceId/recover",
    summary: "Restore an interrupted worker from retained storage",
    scope: "owner",
    input: z.object(versioned),
    output: workspace,
  }),
  setProcess: mutation({
    name: "agents.process",
    path: "/workspaces/:workspaceId/processes/:terminalId",
    summary: "Start or stop one app process; the agent and other processes are unaffected",
    scope: "owner",
    input: z.object({ ...versioned, terminalId: text(80), action: z.enum(["start", "stop"]) }),
    output: workspace,
  }),
  /* Preview services */
  startService: mutation({
    name: "agents.startService",
    path: "/workspaces/:workspaceId/services/start",
    summary: "Start a declared repository app service in your workspace",
    scope: "owner",
    input: z.object({
      ...versioned,
      repoId: id,
      processName: appProcess.shape.name,
      expectedSetupRevision: revision.optional(),
    }),
    output: workspace,
  }),
  addTerminal: mutation({
    name: "agents.addTerminal",
    path: "/workspaces/:workspaceId/terminals",
    summary: "Open another shell in a repository of the workspace",
    scope: "owner",
    input: z.object({ ...act, repo: text(120), name: text(24) }),
    output: workspace,
  }),
  closeTerminal: mutation({
    name: "agents.closeTerminal",
    path: "/workspaces/:workspaceId/terminals/:terminalId/close",
    summary: "Close a terminal; an app terminal's process stops with it",
    scope: "owner",
    input: z.object({ ...act, terminalId: text(80) }),
    output: workspace,
  }),
  runCommand: mutation({
    name: "agents.runCommand",
    path: "/workspaces/:workspaceId/terminals/:terminalId/commands",
    summary: "Run a command in a simulated terminal (pwd, status, clear, help)",
    scope: "owner",
    input: z.object({ ...act, terminalId: text(80), command: text(400) }),
    output: workspace,
  }),
  markSeen: mutation({
    name: "agents.markSeen",
    path: "/workspaces/:workspaceId/seen",
    summary: "Record how far you've read the conversation",
    scope: "owner",
    input: z.object({ ...act, seq: z.number().int().nonnegative() }),
    output: z.object({ seen: z.number().int() }),
  }),
  markCaughtUp: mutation({
    name: "agents.markCaughtUp",
    path: "/workspaces/:workspaceId/caught-up",
    summary: "Mark the updates in Catch up as reviewed",
    scope: "owner",
    input: z.object({ ...act, count: z.number().int().nonnegative() }),
    output: workspace,
  }),

  connectAgent: mutation({
    name: "agents.connect",
    path: "/workspaces/:workspaceId/connections",
    summary: "Connect another of your agents in this project, with its responsibility",
    scope: "owner",
    input: z.object({ ...act, peerId: id, responsibility: text(70) }),
    output: workspace,
  }),
  disconnectAgent: mutation({
    name: "agents.disconnect",
    path: "/workspaces/:workspaceId/connections/:peerId/disconnect",
    summary: "Disconnect an agent; pending handoffs between them are cancelled",
    scope: "owner",
    input: z.object({ ...act, peerId: id }),
    output: workspace,
  }),
  sendHandoff: mutation({
    name: "agents.sendHandoff",
    path: "/workspaces/:workspaceId/handoffs",
    summary: "Hand a note, repository scope and optionally selected changes to a connected agent",
    scope: "owner",
    input: z.object({
      ...act,
      peerId: id,
      summary: text(600),
      repos: z.array(z.string().max(120)).max(12),
      patches: z.array(z.string().max(400)).max(40),
    }),
    output: handoff,
  }),
  acceptHandoff: mutation({
    name: "agents.acceptHandoff",
    path: "/workspaces/:workspaceId/handoffs/:handoffId/accept",
    summary: "Accept a handoff; selected changes apply only as you resolve each file",
    scope: "owner",
    input: z.object({
      ...act,
      handoffId: id,
      resolutions: z
        .array(z.enum(["keep", "incoming"]))
        .max(40)
        .default([]),
      seen: z.array(z.string().max(400_000)).max(40).default([]),
    }),
    output: handoff,
  }),

  shareApp: mutation({
    name: "agents.shareApp",
    path: "/workspaces/:workspaceId/app-links",
    summary: "Create an app link for project members or anyone with the link, with an expiry",
    scope: "owner",
    input: z.object({
      ...act,
      audience: previewAudience,
      hours: z.union([z.literal(24), z.literal(168), z.literal(720)]),
      mode: previewMode,
      keepAlive: z.boolean().optional(),
      wakeOnVisit: z.boolean().optional(),
    }),
    output: previewGrant,
  }),
  setAppLinkOptions: mutation({
    name: "agents.setAppLinkOptions",
    path: "/app-links/:grantId/options",
    summary: "Choose whether visits keep a live app running and whether opening the link starts it after an idle stop",
    scope: "owner",
    input: z.object({
      grantId: id,
      keepAlive: z.boolean().optional(),
      wakeOnVisit: z.boolean().optional(),
      idempotencyKey,
    }),
    output: previewGrant,
  }),
  revokeAppLink: mutation({
    name: "agents.revokeAppLink",
    path: "/app-links/:grantId/revoke",
    summary: "Revoke an app link; open previews lose access",
    scope: "owner",
    input: z.object({ grantId: id, idempotencyKey }),
    output: previewGrant,
  }),
  pinAppLink: mutation({
    name: "agents.pinAppLink",
    path: "/app-links/:grantId/pin",
    summary: "Keep the current version for testers, with its own copy of app data",
    scope: "owner",
    input: z.object({ grantId: id, idempotencyKey }),
    output: previewGrant,
  }),
  sendFeedback: mutation({
    name: "agents.sendFeedback",
    path: "/workspaces/:workspaceId/feedback/:reportId/send",
    summary: "Send a preview feedback report to your agent",
    scope: "owner",
    input: z.object({ ...act, reportId: text(80) }),
    output: workspace,
  }),
  planRevision: mutation({
    name: "agents.planRevision",
    path: "/workspaces/:workspaceId/revision-plan",
    summary: "Plan a revision from preview feedback before changing files",
    scope: "owner",
    input: z.object({ ...versioned, prompt: text(5000) }),
    output: workspace,
  }),

  saveNote: mutation({
    name: "agents.saveNote",
    path: "/projects/:projectId/private-notes",
    summary: "Pin or edit a private note for your agents in a project",
    scope: "owner",
    input: z.object({
      projectId: id,
      noteId: id.optional(),
      title: text(80),
      body: text(1200),
      source: z.string().trim().max(160),
      include: z.boolean(),
      idempotencyKey,
    }),
    output: agentNote,
  }),
  removeNote: mutation({
    name: "agents.removeNote",
    path: "/private-notes/:noteId/remove",
    summary: "Remove a private note; context already captured stays",
    scope: "owner",
    input: z.object({ noteId: id, idempotencyKey }),
    output: z.object({ id }),
  }),
};
