import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* Pawel's private workspaces: email-signin in Lumen (shared with Sarah, so she is a member
   but not the owner) and csv-import in Ferryman. Grants, notes and handoffs are Pawel's too. */
export const agentFixtures: Fixtures = async ({ app, pawel, ids }) => {
  const mine = (await trpc(app, pawel, "query", "agents.listMine", {})).data as Array<{ id: string; slug: string }>;
  const authApi = mine.find((w) => w.slug === "auth-api")!.id;
  const handoff = (
    (await trpc(app, pawel, "query", "agents.handoffs", { workspaceId: ids.pawelLumen })).data as Array<{ id: string }>
  )[0]!.id;
  const grant = (
    await trpc(app, pawel, "mutation", "agents.shareApp", {
      workspaceId: ids.pawelLumen,
      audience: "public",
      hours: 24,
      mode: "live",
      idempotencyKey: key(),
    })
  ).data as { id: string };
  const note = (
    await trpc(app, pawel, "mutation", "agents.saveNote", {
      projectId: ids.ferryman,
      title: "Keep imports reversible",
      body: "A failed import never leaves half the rows.",
      source: "",
      include: true,
      idempotencyKey: key(),
    })
  ).data as { id: string };
  const ws = { workspaceId: ids.pawelLumen };
  const versioned = { ...ws, expectedRevision: 0, idempotencyKey: key() };
  const act = { ...ws, idempotencyKey: key() };
  return {
    "agents.startDefault": { projectId: ids.ferryman, prompt: "MCP fixture", idempotencyKey: key() },
    "agents.nativeState": ws,
    "agents.nativeScreenshot": { ...ws, platform: "ios" },
    "agents.nativeBuild": { ...versioned, platform: "ios" },
    "agents.simulator": { ...act, action: "button", button: "home" },
    "agents.listMine": { projectId: ids.ferryman },
    "agents.get": ws,
    /* Workspace files */
    "agents.files": { ...ws, repo: "lumen-web" },
    "agents.file": { ...ws, repo: "lumen-web", path: "src/login.tsx" },
    "agents.events": { ...ws, after: 0 },
    "agents.changes": ws,
    "agents.handoffs": ws,
    "agents.previewGrants": ws,
    "agents.livePreview": ws,
    "agents.liveShot": { ...ws, shotId: "01a12900-0000-7000-8000-000000000000" },
    "agents.upload": { ...ws, uploadId: "01a12900-0000-7000-8000-000000000001" },
    "agents.cliSignIn": { ...act, code: "sample-sign-in-code" },
    "agents.notes": { projectId: ids.ferryman },
    "agents.start": {
      projectId: ids.ferryman,
      name: "Validate rows",
      prompt: "Validate the CSV rows before import.",
      source: "veltic",
      model: "GPT-6 Astra",
      repoIds: [ids.ferrymanRepo],
      workMode: "build",
      limit: 10,
      target: "managed",
      idempotencyKey: key(),
    },
    "agents.pause": versioned,
    "agents.resume": versioned,
    "agents.stop": versioned,
    "agents.startWorkspace": versioned,
    "agents.capacity": ws,
    "agents.startAfterStopping": {
      ...versioned,
      stop: [{ workspaceId: ids.pawelFerryman, expectedRevision: 0 }],
    },
    "agents.discard": versioned,
    "agents.delete": versioned,
    "agents.setLimit": { ...versioned, limit: 20 },
    "agents.setAiAccess": { ...versioned, source: "veltic", model: "GPT-6 Luna" },
    "agents.send": { ...act, expectedRevision: 0, message: "Keep the GitHub option." },
    "agents.answer": {
      workspaceId: ids.pawelFerryman,
      seq: 3,
      answer: "Ignore unknown columns",
      idempotencyKey: key(),
    },
    "agents.setMode": { ...act, mode: "plan" },
    "agents.build": versioned,
    "agents.editPlan": { ...versioned, steps: ["Update the form"] },
    "agents.fix": versioned,
    "agents.rerunChecks": versioned,
    "agents.runQueued": { ...versioned, instructionId: "instruction-1" },
    "agents.cancelQueued": { ...act, instructionId: "instruction-1" },
    "agents.saveContext": { ...act, instructions: "Prefer small changes.", references: [], attachments: [] },
    "agents.saveCheckpoint": act,
    "agents.restoreCheckpoint": { ...versioned, checkpointId: "checkpoint-1", keep: true, data: false },
    "agents.interrupt": versioned,
    "agents.recover": versioned,
    "agents.process": { ...versioned, terminalId: "web", action: "stop" },
    /* Preview services */
    "agents.startService": {
      ...versioned,
      workspaceId: ids.pawelFerryman,
      repoId: ids.ferrymanRepo,
      processName: "web",
    },
    "agents.addTerminal": { ...act, repo: "lumen-web", name: "Database" },
    "agents.closeTerminal": { ...act, terminalId: "web" },
    "agents.runCommand": { ...act, terminalId: "web", command: "pwd" },
    "agents.markSeen": { ...act, seq: 5 },
    "agents.markCaughtUp": { ...act, count: 5 },
    "agents.connect": { ...act, peerId: authApi, responsibility: "Authentication API" },
    "agents.disconnect": { ...act, peerId: authApi },
    "agents.sendHandoff": {
      ...act,
      peerId: authApi,
      summary: "Check the token expiry.",
      repos: ["lumen-api"],
      patches: [],
    },
    "agents.acceptHandoff": { ...act, handoffId: handoff, resolutions: [], seen: [] },
    "agents.shareApp": { ...act, audience: "project", hours: 168, mode: "live" },
    "agents.revokeAppLink": { grantId: grant.id, idempotencyKey: key() },
    "agents.pinAppLink": { grantId: grant.id, idempotencyKey: key() },
    "agents.setAppLinkOptions": { grantId: grant.id, wakeOnVisit: true, idempotencyKey: key() },
    "agents.sendFeedback": { ...act, reportId: "feedback-1" },
    "agents.planRevision": { ...versioned, prompt: "Show an inline email error." },
    "agents.saveNote": {
      projectId: ids.ferryman,
      title: "Reject partial imports",
      body: "Never write half a file.",
      source: "",
      include: true,
      idempotencyKey: key(),
    },
    "agents.removeNote": { noteId: note.id, idempotencyKey: key() },
  };
};
