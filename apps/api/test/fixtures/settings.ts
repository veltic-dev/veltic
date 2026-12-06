import { key, trpc } from "../helpers.ts";
import type { Fixtures } from "./env.ts";

/* Pawel's settings resources: Ferryman (Sarah isn't a member), his Lumen workspace (Sarah is
   a member but not its owner), and a role, target, suggestion and automation of his own.
   Organization writes are account-scoped: the owner-only rule is tested in settings.test.ts. */
export const settingsFixtures: Fixtures = async ({ app, pawel, ids }) => {
  const q = async <T>(name: string, input: object) => (await trpc(app, pawel, "query", name, input)).data as T;
  const m = async <T>(name: string, input: object) =>
    (await trpc(app, pawel, "mutation", name, { ...input, idempotencyKey: key() })).data as T;
  const role = await m<{ id: string }>("settings.saveRole", {
    projectId: null,
    expectedRevision: 0,
    role: {
      name: "Fixture reviewer",
      purpose: "",
      color: "sky",
      icon: "",
      model: { mode: "deep" },
      rules: [],
      tools: [],
      skills: [],
      mode: "",
      limit: null,
      target: "",
    },
  });
  const target = await m<{ id: string }>("settings.startTarget", { provider: "vps", values: {} });
  const instructions = await q<{ suggestions: Array<{ id: string }> }>("settings.instructionLayers", {});
  const automations = await q<Array<{ id: string }>>("settings.listAutomations", {});
  return {
    "settings.orgSettings": {},
    "settings.orgPolicy": {},
    "settings.updateOrgSettings": {
      patch: { modelBackup: { enabled: true, model: "GLM-5.3 Flash" } },
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.inviteMember": { email: "new@example.com", expectedRevision: 0, idempotencyKey: key() },
    "settings.cancelInvitation": { inviteId: "missing", expectedRevision: 0, idempotencyKey: key() },
    "settings.projectSettings": { projectId: ids.ferryman },
    "settings.projectAgentDefaults": { projectId: ids.ferryman },
    "settings.updateProjectSettings": {
      projectId: ids.ferryman,
      patch: { name: "Mine" },
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.repoSettings": { repoId: ids.ferrymanRepo },
    "settings.agentSettings": { workspaceId: ids.pawelLumen },
    "settings.updateAgentSettings": {
      workspaceId: ids.pawelLumen,
      patch: { name: "Mine" },
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.moveAgentTarget": {
      workspaceId: ids.pawelLumen,
      targetId: "managed",
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.updateProfile": { name: "Same name", idempotencyKey: key() },
    "settings.providerKeys": {},
    "settings.saveProviderKey": {
      provider: "anthropic",
      scope: "personal",
      key: "sk-ant-fake-fixture",
      expectedKeyId: null,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.deleteProviderKey": {
      provider: "anthropic",
      scope: "personal",
      expectedKeyId: null,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.checkProviderKey": {
      provider: "anthropic",
      scope: "personal",
      expectedKeyId: null,
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.connectAi": { source: "codex", idempotencyKey: key() },
    "settings.setAiConnection": { source: "claude", status: "connected", idempotencyKey: key() },
    "settings.setAiDefault": { source: "veltic", model: "GPT-6 Astra", idempotencyKey: key() },
    "settings.instructionLayers": {},
    "settings.effectiveInstructions": { workspaceId: ids.pawelLumen },
    "settings.saveInstructions": {
      layer: "project",
      projectId: ids.ferryman,
      rules: [{ text: "Not for others." }],
      expectedRevision: 1,
      idempotencyKey: key(),
    },
    "settings.noticePreference": {
      workspaceId: ids.pawelLumen,
      text: "From now on, always run the linter before sharing.",
      idempotencyKey: key(),
    },
    "settings.resolveSuggestion": {
      suggestionId: instructions.suggestions[0]!.id,
      action: "dismiss",
      idempotencyKey: key(),
    },
    "settings.listRoles": { projectId: ids.ferryman },
    "settings.saveRole": {
      projectId: ids.ferryman,
      expectedRevision: 0,
      role: {
        name: "Shared in Ferryman",
        purpose: "",
        color: "sage",
        icon: "",
        model: { mode: "default" },
        rules: [],
        tools: [],
        skills: [],
        mode: "",
        limit: null,
        target: "",
      },
      idempotencyKey: key(),
    },
    "settings.deleteRole": { roleId: role.id, expectedRevision: 0, idempotencyKey: key() },
    "settings.listTargets": {},
    "compute.profile": {},
    "compute.infrastructure": {},
    "settings.startTarget": { provider: "vps", values: {}, idempotencyKey: key() },
    "settings.updateTarget": { targetId: target.id, action: "cancel", expectedRevision: 0, idempotencyKey: key() },
    "settings.setTargetDefault": { projectId: ids.ferryman, targetId: "managed", idempotencyKey: key() },
    "settings.listAutomations": {},
    "settings.getAutomation": { workspaceId: ids.pawelLumen },
    "settings.saveAutomation": {
      workspaceId: ids.pawelLumen,
      when: { kind: "schedule", every: "daily", time: "09:00", tz: "UTC" },
      prompt: "Check dependencies.",
      perRun: 1,
      cap: 20,
      report: "attention",
      expectedRevision: 0,
      idempotencyKey: key(),
    },
    "settings.startAutomation": {
      projectId: ids.ferryman,
      name: "Weekday dependency check",
      prompt: "Check dependencies against main.",
      source: "veltic",
      model: "GPT-6 Astra",
      repoIds: [ids.ferrymanRepo],
      workMode: "build",
      limit: 10,
      target: "managed",
      automation: {
        when: { kind: "schedule", every: "weekdays", time: "09:00", tz: "UTC" },
        perRun: 1,
        cap: 20,
        report: "attention",
      },
      idempotencyKey: key(),
    },
    "settings.automationAction": { automationId: automations[0]!.id, action: "pause", idempotencyKey: key() },
  };
};
