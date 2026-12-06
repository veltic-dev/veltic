import { runDueJobs } from "@veltic/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

/* Settings behaviour: owner-only organization settings, inheritance, private agents,
   versioned instructions, roles, simulated connections, compute checks and automations. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
});
afterAll(() => ctx?.stop());

// oxlint-disable-next-line typescript/no-explicit-any -- response payloads are checked by expect, not by type
type Json = Record<string, any>;
const q = async (s: Session, name: string, input: object = {}) => {
  const res = await trpc(ctx.app, s, "query", name, input);
  return { ...res, data: res.data as Json };
};
const m = async (s: Session, name: string, input: object) => {
  const res = await trpc(ctx.app, s, "mutation", name, { ...input, idempotencyKey: key() });
  return { ...res, data: res.data as Json };
};
const roleInput = ({ name, purpose, color, icon, model, rules, tools, skills, mode, limit, target }: Json) => ({
  name,
  purpose,
  color,
  icon,
  model,
  rules: rules.map((r: Json) => ({ text: r.text })),
  tools,
  skills,
  mode,
  limit,
  target,
});
/* Simulated progress runs as jobs; tests run them with a clock far enough ahead. */
const runJobs = (ms = 60_000) => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + ms));

describe("organization settings", () => {
  it("are changed only by the owner; members read them without billing", async () => {
    const asSarah = await q(sarah, "settings.orgSettings");
    expect(asSarah.data).toMatchObject({ name: "Larkspur", isOwner: false, billing: null });
    const refused = await m(sarah, "settings.updateOrgSettings", {
      patch: { name: "Hijacked" },
      expectedRevision: asSarah.data.revision,
    });
    expect(refused.code).toBe("NOT_FOUND");
    const refusedV1 = await v1(ctx.app, sarah, "POST", "/v1/organization/settings", {
      body: { patch: { name: "Hijacked" } },
      headers: { "idempotency-key": key(), "if-match": String(asSarah.data.revision) },
    });
    expect(refusedV1.status).toBe(404);

    const asPawel = await q(pawel, "settings.orgSettings");
    expect(asPawel.data).toMatchObject({ isOwner: true, billing: { email: "pawel@example.com" } });
    expect(asPawel.data.billing).not.toHaveProperty("usageAlert");
    const saved = await m(pawel, "settings.updateOrgSettings", {
      patch: { defaults: { model: "DeepSeek V4.1 Flash", limit: 20, mode: "discuss", idle: "30" } },
      expectedRevision: asPawel.data.revision,
    });
    expect(saved.data).toMatchObject({
      defaults: { model: "DeepSeek V4.1 Flash", limit: 20 },
      revision: asPawel.data.revision + 1,
    });
    const stale = await m(pawel, "settings.updateOrgSettings", {
      patch: { name: "Late" },
      expectedRevision: asPawel.data.revision,
    });
    expect(stale.code).toBe("PRECONDITION_FAILED");
  });

  it("refuse a policy that allows no model, and keep invitations simulated", async () => {
    let org = (await q(pawel, "settings.orgSettings")).data;
    const none = await m(pawel, "settings.updateOrgSettings", {
      patch: { models: { kindsOff: ["tool", "managed", "api"], labsOff: [] } },
      expectedRevision: org.revision,
    });
    expect(none.code).toBe("BAD_REQUEST");
    org = (await m(pawel, "settings.inviteMember", { email: "Teammate@Example.com", expectedRevision: org.revision }))
      .data;
    expect(org.invitations).toEqual([expect.objectContaining({ email: "teammate@example.com" })]);
    const again = await m(pawel, "settings.inviteMember", {
      email: "teammate@example.com",
      expectedRevision: org.revision,
    });
    expect(again.code).toBe("BAD_REQUEST");
    const member = await m(pawel, "settings.inviteMember", {
      email: "sarah@example.com",
      expectedRevision: org.revision,
    });
    expect(member.code).toBe("BAD_REQUEST");
    org = (
      await m(pawel, "settings.cancelInvitation", { inviteId: org.invitations[0].id, expectedRevision: org.revision })
    ).data;
    expect(org.invitations).toEqual([]);
  });

  it("are another account's own: Olga sees only Orbit Co", async () => {
    expect((await q(olga, "settings.orgSettings")).data).toMatchObject({ name: "Orbit Co", isOwner: true });
  });

  it("keep the organization's mark where everyone's account menu reads it", async () => {
    const org = (await q(olga, "settings.orgSettings")).data;
    const saved = await m(olga, "settings.updateOrgSettings", {
      patch: { color: "teal", icon: "🚀" },
      expectedRevision: org.revision,
    });
    expect(saved.data).toMatchObject({ color: "teal", icon: "🚀" });
    expect((await q(olga, "account.me")).data.accountMark).toMatchObject({ color: "teal", icon: "🚀" });
  });
});

describe("project and agent settings", () => {
  it("inherit organization defaults one value at a time", async () => {
    const before = (await q(sarah, "settings.projectSettings", { projectId: ids.lumen })).data;
    const saved = await m(sarah, "settings.updateProjectSettings", {
      projectId: ids.lumen,
      patch: { agentDefaults: { model: "Claude Sonnet 5.5", limit: 5 } },
      expectedRevision: before.revision,
    });
    const org = (await q(pawel, "settings.orgPolicy")).data.defaults;
    expect(saved.data.effectiveDefaults).toEqual({
      model: "Claude Sonnet 5.5",
      limit: 5,
      mode: org.mode,
      idle: org.idle,
    });
    const defaults = await q(pawel, "settings.projectAgentDefaults", { projectId: ids.lumen });
    expect(defaults.data.project).toEqual({ model: "Claude Sonnet 5.5", limit: 5 });
    const reset = await m(pawel, "settings.updateProjectSettings", {
      projectId: ids.lumen,
      patch: { agentDefaults: {} },
      expectedRevision: saved.data.revision,
    });
    expect(reset.data.effectiveDefaults).toEqual(org);
  });

  it("refuse a task prefix another project uses", async () => {
    const lumen = (await q(pawel, "settings.projectSettings", { projectId: ids.lumen })).data;
    const clash = await m(pawel, "settings.updateProjectSettings", {
      projectId: ids.lumen,
      patch: { key: "fry" },
      expectedRevision: lumen.revision,
    });
    expect(clash.code).toBe("BAD_REQUEST");
  });

  it("pause model work when a private agent's limit drops below its usage", async () => {
    const agent = (await q(pawel, "settings.agentSettings", { workspaceId: ids.pawelLumen })).data;
    expect(agent).toMatchObject({ status: "running", limit: 10 });
    const saved = await m(pawel, "settings.updateAgentSettings", {
      workspaceId: ids.pawelLumen,
      patch: { limit: 2, model: "GPT-6 Luna", instructions: "Keep this private note." },
      expectedRevision: agent.revision,
    });
    expect(saved.data).toMatchObject({
      status: "paused",
      limit: 2,
      model: "GPT-6 Luna",
      instructions: "Keep this private note.",
    });
    const events = (await q(pawel, "agents.events", { workspaceId: ids.pawelLumen, after: 0 }))
      .data as unknown as Array<{ text: string }>;
    expect(events.map((e) => e.text)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Model changed to GPT-6 Luna"),
        expect.stringContaining("Spending limit $2.00 reached"),
      ]),
    );
    expect((await q(sarah, "settings.agentSettings", { workspaceId: ids.pawelLumen })).code).toBe("NOT_FOUND");
  });
});

describe("instructions", () => {
  it("version each save, refuse credentials and restore earlier versions", async () => {
    let view = (await q(sarah, "settings.instructionLayers")).data;
    const layer = view.layers.find((l: Json) => l.key === `project:${ids.lumen}`);
    expect(layer).toMatchObject({ version: 2, editable: true });
    expect(view.layers.map((l: Json) => l.key)).not.toContain(`project:${ids.ferryman}`);
    const secret = await m(sarah, "settings.saveInstructions", {
      layer: "project",
      projectId: ids.lumen,
      rules: [{ text: "Use token: sk-live-abcdefghijklmnopqrstuvwx" }],
      expectedRevision: layer.revision,
    });
    expect(secret.code).toBe("BAD_REQUEST");
    view = (
      await m(sarah, "settings.saveInstructions", {
        layer: "project",
        projectId: ids.lumen,
        rules: [...layer.rules, { text: "Use the shared button component." }],
        expectedRevision: layer.revision,
      })
    ).data;
    const saved = view.layers.find((l: Json) => l.key === `project:${ids.lumen}`);
    expect(saved).toMatchObject({ version: 3 });
    expect(saved.history.at(-1)).toMatchObject({ byName: "Sarah", summary: "Added 1 rule" });
    view = (
      await m(sarah, "settings.saveInstructions", {
        layer: "project",
        projectId: ids.lumen,
        rules: [],
        restore: 1,
        expectedRevision: saved.revision,
      })
    ).data;
    const restored = view.layers.find((l: Json) => l.key === `project:${ids.lumen}`);
    expect(restored).toMatchObject({ version: 4 });
    expect(restored.history.at(-1).summary).toBe("Restored v1");
    expect(restored.rules).toHaveLength(2);
  });

  it("keep personal layers private and Required rules to the organization owner", async () => {
    const pawels = (await q(pawel, "settings.instructionLayers")).data;
    const sarahs = (await q(sarah, "settings.instructionLayers")).data;
    const personal = (v: Json) => v.layers.find((l: Json) => l.key === "personal").rules.map((r: Json) => r.text);
    expect(personal(pawels)).toContain("Prefer several small, reviewable changes over one large one.");
    expect(personal(sarahs)).toEqual(["Keep webhook handlers idempotent."]);
    expect(JSON.stringify(sarahs)).not.toContain("small, reviewable");
    expect(sarahs.suggestions).toEqual([]);
    const org = sarahs.layers.find((l: Json) => l.key === "org");
    expect(org.editable).toBe(false);
    const refused = await m(sarah, "settings.saveInstructions", {
      layer: "organization",
      rules: [],
      expectedRevision: org.revision,
    });
    expect(refused.code).toBe("NOT_FOUND");
  });

  it("notice a standing preference in your own message, and gather repeats as evidence", async () => {
    const oneOff = await m(pawel, "settings.noticePreference", {
      workspaceId: ids.pawelLumen,
      text: "Fix the login button colour.",
    });
    expect(oneOff.data).toBeNull();
    const first = await m(pawel, "settings.noticePreference", {
      workspaceId: ids.pawelLumen,
      text: "From now on, always run the linter before sharing.",
    });
    expect(first.data).toMatchObject({ text: "Always run the linter before sharing.", layer: `personal:${ids.lumen}` });
    const again = await m(pawel, "settings.noticePreference", {
      workspaceId: ids.pawelLumen,
      text: "Remember to always run the linter before sharing changes.",
    });
    expect(again.data).toMatchObject({ id: first.data.id, why: "You’ve said this 2 times in Lumen." });
    const events = (await q(pawel, "agents.events", { workspaceId: ids.pawelLumen, after: 0 }))
      .data as unknown as Json[];
    expect(events.filter((e) => e.kind === "memory")).toHaveLength(2);
    expect(
      (await m(sarah, "settings.noticePreference", { workspaceId: ids.pawelLumen, text: "Always lint first." })).code,
    ).toBe("NOT_FOUND");
  });

  it("add an accepted suggestion where the owner chooses", async () => {
    const view = (await q(pawel, "settings.instructionLayers")).data;
    const suggestion = view.suggestions.find((s: Json) => s.text.startsWith("Ask before adding"));
    const next = (
      await m(pawel, "settings.resolveSuggestion", {
        suggestionId: suggestion.id,
        action: "accept",
        text: "Ask before adding any new dependency.",
        target: `personal:${ids.lumen}`,
      })
    ).data;
    expect(next.suggestions.map((s: Json) => s.id)).not.toContain(suggestion.id);
    const layer = next.layers.find((l: Json) => l.key === `personal:${ids.lumen}`);
    expect(layer.rules.map((r: Json) => r.text)).toContain("Ask before adding any new dependency.");
    expect(layer.history.at(-1).summary).toBe("Added 1 rule from a suggestion");
  });

  it("show an agent everything it receives, in order", async () => {
    const effective = (await q(pawel, "settings.effectiveInstructions", { workspaceId: ids.pawelLumen })).data;
    expect(effective.layers.map((l: Json) => l.kind)).toEqual([
      "Organization",
      "Project",
      "Repository",
      "Repository",
      "Personal",
      "Personal · Lumen",
      "This agent",
    ]);
    expect(effective.layers[2].rules.map((r: Json) => r.text)).toContain("Install dependencies with npm install.");
  });
});

describe("roles", () => {
  it("keep personal roles private and share project roles with members", async () => {
    const mine = await m(pawel, "settings.saveRole", {
      projectId: null,
      expectedRevision: 0,
      role: {
        name: "Strict reviewer",
        purpose: "Won’t approve untested behaviour.",
        color: "sky",
        icon: "🔍",
        model: { mode: "fixed", source: "veltic", id: "Claude Opus 5.5" },
        rules: [{ text: "Request changes when new behaviour has no test." }],
        tools: ["github"],
        skills: ["tests"],
        mode: "plan",
        limit: 5,
        target: "",
        from: "starter-reviewer",
      },
    });
    expect(mine.data).toMatchObject({ scope: "personal", v: 1, from: "starter-reviewer" });
    const sarahs = (await q(sarah, "settings.listRoles", { projectId: ids.lumen })).data as unknown as Json[];
    expect(sarahs.map((r) => r.name)).toEqual(["Release captain"]);
    const pawels = (await q(pawel, "settings.listRoles", { projectId: ids.lumen })).data as unknown as Json[];
    expect(pawels.map((r) => r.name)).toEqual(["Strict reviewer", "Release captain"]);
    const edited = await m(pawel, "settings.saveRole", {
      roleId: mine.data.id,
      projectId: null,
      role: { ...roleInput(mine.data), rules: [], model: { mode: "deep" } },
      expectedRevision: mine.data.revision,
    });
    expect(edited.data).toMatchObject({ v: 2 });
    const secret = await m(pawel, "settings.saveRole", {
      projectId: null,
      expectedRevision: 0,
      role: {
        ...roleInput(mine.data),
        name: "Leaky",
        rules: [{ text: "password: hunter22-secret" }],
        model: { mode: "deep" },
      },
    });
    expect(secret.code).toBe("BAD_REQUEST");
    expect((await m(sarah, "settings.deleteRole", { roleId: mine.data.id, expectedRevision: 1 })).code).toBe(
      "NOT_FOUND",
    );
  });

  it("go with an agent as a copy, and only from their owner or the project", async () => {
    const start = async (s: Session, roleId: string) => {
      const repos = (await q(s, "repos.list", { projectId: ids.lumen })).data as unknown as Json[];
      return m(s, "agents.start", {
        projectId: ids.lumen,
        name: "Release notes",
        prompt: "Draft the release notes for this week.",
        source: "veltic",
        model: "GPT-6 Astra",
        roleId,
        repoIds: [repos[0]!.id],
        workMode: "plan",
        limit: 5,
        target: "managed",
      });
    };
    const lumenRoles = (await q(pawel, "settings.listRoles", { projectId: ids.lumen })).data as unknown as Json[];
    const captain = lumenRoles.find((r) => r.name === "Release captain")!;
    const personal = lumenRoles.find((r) => r.scope === "personal")!;
    const started = await start(pawel, captain.id);
    expect(started.data.body.role).toMatchObject({
      id: captain.id,
      name: "Release captain",
      scope: "project",
      project: ids.lumen,
      snapshot: { rules: captain.rules.map((r: Json) => ({ text: r.text })) },
    });
    const effective = (await q(pawel, "settings.effectiveInstructions", { workspaceId: started.data.id })).data;
    expect(effective.layers.map((l: Json) => l.kind)).toContain("Role");
    expect((await start(sarah, personal.id)).code).toBe("NOT_FOUND");
    expect((await start(sarah, "not-a-role")).code).toBe("NOT_FOUND");
  });
});

describe("model policy", () => {
  it("refuses an agent on a model the organization turned off", async () => {
    let org = (await q(pawel, "settings.orgSettings")).data;
    const input = {
      projectId: ids.ferryman,
      name: "Off-policy",
      prompt: "Tidy the import screen.",
      source: "veltic",
      model: "GPT-6 Astra",
      repoIds: [ids.ferrymanRepo],
      workMode: "build",
      limit: 5,
      target: "managed",
    };
    org = (
      await m(pawel, "settings.updateOrgSettings", {
        patch: { models: { kindsOff: ["managed"], labsOff: [] } },
        expectedRevision: org.revision,
      })
    ).data;
    const refused = await m(pawel, "agents.start", input);
    expect(refused).toMatchObject({ code: "BAD_REQUEST" });
    expect(refused.message).toContain("isn’t allowed in Larkspur");
    org = (
      await m(pawel, "settings.updateOrgSettings", {
        patch: { models: { kindsOff: [], labsOff: [] }, compute: { allowed: ["cloud"] } },
        expectedRevision: org.revision,
      })
    ).data;
    expect((await m(pawel, "agents.start", input)).message).toContain("Veltic Cloud is turned off");
    await m(pawel, "settings.updateOrgSettings", {
      patch: { compute: { allowed: ["managed", "cloud", "machine"] } },
      expectedRevision: org.revision,
    });
    expect((await q(pawel, "settings.orgSettings")).data.compute.limits.runningPerMember).toBe(1000);
    expect((await m(pawel, "agents.start", input)).code).toBeUndefined();
  });
});

describe("AI connections", () => {
  it("save real API keys encrypted and expose only a hint in preferences", async () => {
    const saved = await m(sarah, "settings.connectAi", {
      source: "openai",
      key: "sk-proj-real-looking-key-1234567890",
    });
    expect(saved.data.prefs.aiConnections.openai).toMatchObject({
      status: "connected",
      label: "Your API key",
      keyHint: "•••• 7890",
    });
    expect(JSON.stringify(saved.data)).not.toContain("sk-proj-real-looking-key-1234567890");
    const me = (await q(sarah, "account.me")).data;
    expect(me.prefs.aiConnections.openai.status).toBe("connected");
    expect(me.prefsRevision).toBe(saved.data.revision);
    const def = await m(sarah, "settings.setAiDefault", { source: "openai", model: "GPT-6 Luna" });
    expect(def.data.prefs.aiDefault).toEqual({ source: "openai", model: "GPT-6 Luna" });
    const unconnected = await m(sarah, "settings.setAiDefault", { source: "grok", model: "Grok 4.7" });
    expect(unconnected.code).toBe("BAD_REQUEST");
    const keys = (await q(sarah, "settings.providerKeys")).data;
    const existing = keys.personal.find((row: Json) => row.provider === "openai");
    const gone = await m(sarah, "settings.deleteProviderKey", {
      provider: "openai",
      expectedKeyId: existing.id,
      expectedRevision: existing.revision,
    });
    expect(gone.status).toBe(200);
    expect((await q(sarah, "account.me")).data.prefs.aiConnections.openai).toBeUndefined();
  });
});

describe("compute", () => {
  it("check a sample cloud token step by step, then add a private target", async () => {
    const real = await m(pawel, "settings.startTarget", { provider: "fly", values: {}, token: "FlyV1 real-token" });
    expect(real.code).toBe("BAD_REQUEST");
    const started = await m(pawel, "settings.startTarget", {
      provider: "fly",
      values: { region: "ams", size: "a10" },
      token: "FlyV1 sample_fm2_7Qx9ZkPl3vTn8wYc",
    });
    expect(started.data).toMatchObject({
      status: "checking",
      checks: expect.arrayContaining([expect.objectContaining({ state: "active" })]),
    });
    for (let i = 0; i < 6; i++) await runJobs(10_000 * (i + 1));
    const listed = ((await q(pawel, "settings.listTargets")).data as unknown as Json[]).find(
      (t) => t.id === started.data.id,
    )!;
    expect(listed).toMatchObject({
      status: "ready",
      name: "Fly.io · veltic-work",
      labels: { gpu: "NVIDIA A10" },
      rate: "$1.50/h",
    });
    const added = await m(pawel, "settings.updateTarget", {
      targetId: listed.id,
      action: "finish",
      name: "GPU box",
      expectedRevision: listed.revision,
    });
    expect(added.data).toMatchObject({ status: "online", name: "GPU box", mine: true });
    expect(((await q(sarah, "settings.listTargets")).data as unknown as Json[]).map((t) => t.id)).toEqual(["managed"]);
    const offline = await m(pawel, "settings.updateTarget", {
      targetId: listed.id,
      action: "offline",
      expectedRevision: added.data.revision,
    });
    expect(offline.data.status).toBe("offline");
  });
});

describe("automations", () => {
  it("run on demand, finish with a deterministic result and count toward the month", async () => {
    const [seeded] = (await q(pawel, "settings.listAutomations")).data as unknown as Json[];
    expect(seeded).toMatchObject({
      agentName: "Auth API",
      status: "active",
      spent: 0.76,
      when: { kind: "schedule", every: "weekdays" },
    });
    expect(seeded!.runs).toHaveLength(3);
    const started = await m(pawel, "settings.automationAction", { automationId: seeded!.id, action: "run-now" });
    expect(started.data.runs.at(-1)).toMatchObject({ n: 15, outcome: "running", cause: "Run now by you" });
    await runJobs();
    const done = (await q(pawel, "settings.getAutomation", { workspaceId: seeded!.workspaceId })).data;
    expect(done.runs.at(-1)).toMatchObject({ outcome: "question", cost: 0.04 });
    expect(done.spent).toBeCloseTo(0.8, 2);
    const paused = await m(pawel, "settings.automationAction", { automationId: seeded!.id, action: "pause" });
    expect(paused.data).toMatchObject({ status: "paused", pauseReason: "user" });
    const refused = await m(pawel, "settings.automationAction", { automationId: seeded!.id, action: "run-now" });
    expect(refused.code).toBe("BAD_REQUEST");
  });

  it("only for a repository that syncs with GitHub", async () => {
    const repos = (await q(pawel, "repos.list", { projectId: ids.lumen })).data as unknown as Json[];
    const unsynced = repos.find((r) => !r.github)!;
    const synced = repos.find((r) => r.github)!;
    const base = {
      workspaceId: ids.pawelLumen,
      prompt: "Fix GitHub issue {{issue.number}}.",
      perRun: 1,
      cap: 20,
      report: "attention",
      expectedRevision: 0,
    };
    const refused = await m(pawel, "settings.saveAutomation", {
      ...base,
      when: { kind: "trigger", event: "github-issue", repo: unsynced.id, label: "bug", hook: "" },
    });
    expect(refused.code).toBe("BAD_REQUEST");
    const created = await m(pawel, "settings.saveAutomation", {
      ...base,
      when: { kind: "trigger", event: "github-issue", repo: synced.id, label: "bug", hook: "" },
    });
    expect(created.data).toMatchObject({ status: "active", nextRun: null });
    const fired = await m(pawel, "settings.automationAction", { automationId: created.data.id, action: "simulate" });
    expect(fired.data.runs.at(-1)).toMatchObject({ n: 1, cause: "GitHub issue #142 labelled “bug”" });
  });
});
