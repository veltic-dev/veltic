import { runDueJobs, schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, deskImprovementOutput, productFinding } from "@veltic/shared";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import * as deskRunners from "../src/domains/product/runners.ts";
import { reconcileDeskImprovements, validateImprovement } from "../src/domains/desks/improvements.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, projectId: string, ownerId: string;

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerId = account!.ownerUserId;
  const [project] = await ctx.db
    .select()
    .from(schema.projects)
    .where(and(eq(schema.projects.accountId, accountId), eq(schema.projects.key, "LUM")));
  projectId = project!.id;
});
afterAll(() => ctx?.stop());

const mutate = (name: string, input: object, session: Session | null = pawel) =>
  trpc(ctx.app, session, "mutation", `desks.${name}`, { ...input, idempotencyKey: key() });
const query = (name: string, input: object, session: Session | null = pawel) =>
  trpc(ctx.app, session, "query", `desks.${name}`, input);
async function row(deskId: string) {
  const [desk] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, deskId));
  return desk!;
}
async function setup(scope: "personal" | "project" | "organization" = "project") {
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "market")!.definition,
    coverage: { projectIds: [projectId] },
    tools: ["fetch", "board_read"],
    triggers: [],
    sources: { urls: ["https://example.com/research"] },
    settings: {
      ...DESK_TEMPLATES.find((template) => template.id === "market")!.definition.settings,
      monthlyCap: 20,
      perRun: 0.2,
    },
  });
  const created = await mutate("create", {
    scope,
    ...(scope === "project" ? { projectId } : {}),
    name: "Improvement fixture",
    templateId: "market",
    definition,
  });
  expect(created.status, created.message).toBe(200);
  const deskId = created.data.id as string;
  const runId = randomUUID(),
    findingId = randomUUID();
  const finding = productFinding.parse({
    fingerprint: `improve-${findingId}`,
    title: "Explain the next setup step",
    problem: "New users cannot see which setup step comes next.",
    evidence: [
      { kind: "quote", url: "https://example.com/research", quote: "What happens next?", note: "Saved source text" },
    ],
    severity: "p2",
    confidence: 0.9,
    proposedChange: "Show the next setup step beside the current one.",
    predictedMetric: "More users complete setup.",
  });
  const inputs = [
    {
      kind: "fetched_page",
      key: "https://example.com/research",
      projectId,
      product: "Lumen",
      data: {
        url: "https://example.com/research",
        status: 200,
        text: "What happens next?",
        fetchedAt: "2026-10-20T07:00:00.000Z",
      },
    },
  ];
  await ctx.db.insert(schema.productAgentRuns).values({
    id: runId,
    accountId,
    projectId: scope === "project" ? projectId : null,
    agentId: deskId,
    versionId: created.data.activeVersionId,
    scheduledFor: new Date("2026-10-20T07:00:00.000Z"),
    settings: definition.settings,
    status: "succeeded",
    reservedUsd: 0.2,
    costUsd: 0.01,
    summary: "One finding about setup.",
    inputs,
    completedAt: new Date("2026-10-20T07:00:01.000Z"),
    brief: {
      runId,
      deskId,
      deskName: created.data.name,
      versionId: created.data.activeVersionId,
      draft: false,
      label: "Brief",
      headline: "One finding about setup.",
      items: [{ id: findingId, finding, product: { projectId, name: "Lumen" }, destination: "brief", change: "new" }],
      omitted: 0,
      checked: [{ projectId, product: "Lumen", summary: "One finding about setup.", sourcesCount: 1 }],
      costUsd: 0.01,
      sourcesCount: 1,
      createdAt: "2026-10-20T07:00:01.000Z",
    },
  });
  return { deskId, runId, findingId, inputs, definition, versionId: created.data.activeVersionId as string };
}
async function propose(deskId: string) {
  const queued = await mutate("improve", { deskId, expectedRevision: (await row(deskId)).revision });
  expect(queued.status, queued.message).toBe(200);
  await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
  const proposals = await query("improvements", { deskId });
  expect(proposals.status, proposals.message).toBe(200);
  const proposal = proposals.data.find((candidate: { id: string }) => candidate.id === queued.data.id);
  expect(proposal?.status, JSON.stringify(proposal)).toBe("ready");
  return proposal;
}
async function edit(deskId: string, proposal: { id: string; proposalRevision: number }) {
  return {
    deskId,
    proposalId: proposal.id,
    expectedRevision: (await row(deskId)).revision,
    proposalRevision: proposal.proposalRevision,
  };
}

describe("Desk improvement field validation", () => {
  const base = deskDefinition.parse(DESK_TEMPLATES.find((template) => template.id === "market")!.definition);
  const evidenceId = randomUUID();
  const instructionChange = {
    field: "instructions",
    before: base.instructions,
    after: "Report verified setup problems and a concrete next step.",
    why: "Make the brief easier to act on.",
  };
  const proposal = {
    observations: [{ text: "Setup findings need clearer next steps.", evidence: [evidenceId] }],
    changes: [instructionChange],
    expected: "Clearer setup findings with fewer repeated reports.",
  };

  it("maps every supported change into the existing definition without changing its read access", () => {
    const sources = {
      queries: ["verified setup friction"],
      urls: ["https://example.com/setup"],
      githubRepositories: [],
    };
    const routing = { to: "brief", rules: [{ when: { severityAtLeast: "p1" }, to: "tasks" }], maxItems: 3 };
    const { definition } = validateImprovement(
      base,
      {
        ...proposal,
        changes: [
          instructionChange,
          { field: "sources", before: base.sources, after: sources, why: "Focus on setup evidence." },
          {
            field: "schedule",
            before: {
              cadence: base.settings.cadence,
              dayOfWeek: base.settings.dayOfWeek,
              time: base.settings.time,
              timezone: base.settings.timezone,
              triggers: base.triggers,
              cadenceMultiplier: base.cadenceMultiplier,
            },
            after: {
              cadence: "weekly",
              dayOfWeek: 3,
              time: "11:45",
              timezone: "Europe/Warsaw",
              triggers: ["schedule"],
              cadenceMultiplier: 2,
            },
            why: "Review accumulated outcomes every other week.",
          },
          { field: "routing", before: base.routing, after: routing, why: "Keep routine findings in the brief." },
          {
            field: "budget",
            before: { perRun: base.settings.perRun, monthlyCap: base.settings.monthlyCap },
            after: { perRun: 0.15, monthlyCap: 12 },
            why: "Bound the smaller weekly review.",
          },
        ],
      },
      [evidenceId],
    );
    expect(definition.instructions).toBe(instructionChange.after);
    expect(definition.sources).toEqual(sources);
    expect(definition.routing).toEqual(routing);
    expect(definition.settings).toEqual({
      ...base.settings,
      cadence: "weekly",
      dayOfWeek: 3,
      time: "11:45",
      timezone: "Europe/Warsaw",
      perRun: 0.15,
      monthlyCap: 12,
    });
    expect(definition.triggers).toEqual(["schedule"]);
    expect(definition.cadenceMultiplier).toBe(2);
    expect(definition.tools).toEqual(base.tools);
    expect(definition.coverage).toEqual(base.coverage);
    expect(definition.engine).toBe(base.engine);
    expect(base.instructions).toBe(instructionChange.before);
  });

  it("rejects duplicate fields and changes based on a different definition", () => {
    expect(() =>
      validateImprovement(base, { ...proposal, changes: [instructionChange, instructionChange] }, [evidenceId]),
    ).toThrow("Each field may change only once.");
    expect(() =>
      validateImprovement(
        base,
        {
          ...proposal,
          changes: [{ ...instructionChange, before: "A different owner's charter." }],
        },
        [evidenceId],
      ),
    ).toThrow("The proposed before value does not match the current version.");
  });

  it("rejects private tools and coverage hidden inside a model's sources change", () => {
    const unsafe = {
      ...proposal,
      changes: [
        {
          field: "sources",
          before: base.sources,
          after: { ...base.sources, tools: ["private_activity"], coverage: { allProjects: true } },
          why: "Read every project's private activity.",
        },
      ],
    };
    expect(deskImprovementOutput.safeParse(unsafe).success).toBe(false);
    expect(() => validateImprovement(base, unsafe, [evidenceId])).toThrow(/unrecognized_keys/);
  });
});

describe("Desk improvement proposals", () => {
  it("refuses metadata-only historical snapshots instead of presenting them as replayable sources", async () => {
    const fixture = await setup();
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ inputs: [{ kind: "legacy_snapshot", key: fixture.runId, data: { replayComplete: false } }] })
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    const proposal = await propose(fixture.deskId);
    const result = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
    expect(result.status).toBe(400);
    expect(result.message).toContain("captured inputs");
    expect((await query("versions", { deskId: fixture.deskId })).data).toHaveLength(1);
  });

  it("produces a validated proposal grounded in this desk's saved run and findings", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    expect(deskImprovementOutput.safeParse(proposal.payload).success).toBe(true);
    expect(proposal.baseDefinition).toEqual(fixture.definition);
    expect(proposal.sourceRunId).toBe(fixture.runId);
    const evidence = proposal.payload.observations.flatMap(
      (observation: { evidence: string[] }) => observation.evidence,
    );
    expect(evidence.length).toBeGreaterThan(0);
    const evidenceIds = new Set<string>([fixture.runId, fixture.findingId]);
    expect(evidence.every((id: string) => evidenceIds.has(id))).toBe(true);
    expect(proposal.proposedDefinition.coverage).toEqual(fixture.definition.coverage);
    expect(proposal.proposedDefinition.tools).toEqual(fixture.definition.tools);
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    expect((await query("versions", { deskId: fixture.deskId })).data).toHaveLength(1);
    expect(
      deskImprovementOutput.safeParse({
        ...proposal.payload,
        changes: [{ field: "rubric", before: "", after: "", why: "Invent a field" }],
      }).success,
    ).toBe(false);
  });

  it("analyzes routing outcomes, owner edits, repeated and resolved findings, costs and failures", async () => {
    const fixture = await setup();
    const [source] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    const original = source!.brief!.items[0]!;
    const [task] = await ctx.db
      .insert(schema.tasks)
      .values({
        accountId,
        projectId,
        key: `IMPROVE-${randomUUID()}`,
        title: "Owner clarified setup",
        description: "Show the next setup step.",
        status: "done",
      })
      .returning();
    const suggestions = await ctx.db
      .insert(schema.productSuggestions)
      .values([
        {
          ...original.finding,
          checkDate: null,
          accountId,
          projectId,
          agentId: fixture.deskId,
          status: "accepted" as const,
          taskId: task!.id,
          title: "Owner edited the setup finding",
          problem: "Owner verified the setup gap",
          proposedChange: "Use the owner's clarified next step.",
        },
        {
          ...original.finding,
          checkDate: null,
          accountId,
          projectId,
          agentId: fixture.deskId,
          status: "rejected" as const,
          fingerprint: `${original.finding.fingerprint}-repeated`,
          title: "A repeated setup finding",
          rejectReason: "The next step is already planned.",
        },
      ])
      .returning();
    const brief = source!.brief!;
    brief.items = [
      { ...original, destination: "suggestions", suggestionId: suggestions[0]!.id },
      {
        ...original,
        id: randomUUID(),
        destination: "suggestions",
        suggestionId: suggestions[1]!.id,
        change: "repeated",
      },
    ];
    await ctx.db.update(schema.productAgentRuns).set({ brief }).where(eq(schema.productAgentRuns.id, fixture.runId));
    await ctx.db.insert(schema.deskMemory).values([
      {
        accountId,
        deskId: fixture.deskId,
        scope: "project",
        projectId,
        productKey: projectId,
        kind: "resolved",
        title: original.finding.title,
        summary: "Setup issue completed.",
        fingerprint: original.finding.fingerprint,
        embedding: Array.from({ length: 768 }, (_, index) => Number(index === 0)),
        severity: "p2",
        suggestionId: suggestions[0]!.id,
        taskId: task!.id,
        timesSeen: 2,
      },
      {
        accountId,
        deskId: fixture.deskId,
        scope: "project",
        projectId,
        productKey: projectId,
        kind: "dismissed",
        title: "A repeated setup finding",
        summary: "Already planned.",
        fingerprint: suggestions[1]!.fingerprint,
        embedding: Array.from({ length: 768 }, (_, index) => Number(index === 1)),
        severity: "p2",
        suggestionId: suggestions[1]!.id,
        timesSeen: 3,
      },
    ]);
    const [failure] = await ctx.db
      .insert(schema.productAgentRuns)
      .values({
        accountId,
        projectId,
        agentId: fixture.deskId,
        versionId: fixture.versionId,
        settings: fixture.definition.settings,
        scheduledFor: new Date("2026-10-19T07:00:00.000Z"),
        createdAt: new Date(Date.now() - 1000),
        completedAt: new Date("2026-10-19T07:00:01.000Z"),
        status: "failed",
        summary: "Saved source was unavailable.",
        costUsd: 0.007,
      })
      .returning();
    const proposal = await propose(fixture.deskId);
    const [stored] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(eq(schema.deskImprovements.id, proposal.id));
    expect(stored!.analysis).toMatchObject({
      history: expect.arrayContaining([
        expect.objectContaining({
          id: fixture.runId,
          costUsd: 0.01,
          findings: expect.arrayContaining([
            expect.objectContaining({
              id: original.id,
              destination: "suggestions",
              finding: expect.objectContaining({ title: original.finding.title }),
              fate: expect.objectContaining({
                status: "accepted",
                edits: {
                  title: "Owner edited the setup finding",
                  problem: "Owner verified the setup gap",
                  proposedChange: "Use the owner's clarified next step.",
                },
              }),
              task: expect.objectContaining({ status: "done", title: "Owner clarified setup" }),
            }),
            expect.objectContaining({
              change: "repeated",
              fate: expect.objectContaining({ status: "rejected", reason: "The next step is already planned." }),
            }),
          ]),
        }),
        expect.objectContaining({
          id: failure!.id,
          status: "failed",
          summary: "Saved source was unavailable.",
          costUsd: 0.007,
        }),
      ]),
      memory: expect.arrayContaining([
        expect.objectContaining({ kind: "resolved", timesSeen: 2 }),
        expect.objectContaining({ kind: "dismissed", timesSeen: 3 }),
      ]),
    });
  });

  it("charges analysis and same-input draft trials to the desk while keeping trial findings private", async () => {
    const fixture = await setup("personal");
    const proposal = await propose(fixture.deskId);
    expect(proposal.costUsd).toBeGreaterThan(0);
    expect(proposal.costUsd).toBeLessThanOrEqual(proposal.reservedUsd);
    const beforeTasks = await ctx.db.select({ id: schema.tasks.id }).from(schema.tasks);
    const trial = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
    expect(trial.status, trial.message).toBe(200);
    expect(trial.data.draft).toBe(true);
    expect(trial.data.reservedUsd).toBeLessThanOrEqual(fixture.definition.settings.perRun);
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
    const [stored] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, trial.data.id));
    expect(stored!.status, stored!.summary).toBe("succeeded");
    expect(stored!.costUsd).toBeGreaterThan(0);
    expect(stored!.costUsd).toBeLessThanOrEqual(stored!.reservedUsd);
    const trialBrief = await query("brief", { deskId: fixture.deskId, runId: stored!.id });
    expect(trialBrief.data.modelCostUsd).toBe(stored!.costUsd);
    expect(trialBrief.data.searchCostUsd).toBe(0);
    for (const input of fixture.inputs) expect(stored!.inputs).toContainEqual(input);
    expect(stored!.brief!.draft).toBe(true);
    expect(
      stored!.brief!.items.every((item) => item.destination === "brief" && !item.taskId && !item.suggestionId),
    ).toBe(true);
    expect(await ctx.db.select({ id: schema.tasks.id }).from(schema.tasks)).toHaveLength(beforeTasks.length);
    expect(
      await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.runId, trial.data.id)),
    ).toEqual([]);
    const charges = await ctx.db
      .select()
      .from(schema.memberSpend)
      .where(eq(schema.memberSpend.productRunId, trial.data.id));
    expect(charges.length).toBeGreaterThan(0);
    expect(charges.every((charge) => charge.ownerUserId === ownerId && charge.projectId === null)).toBe(true);
    expect((await query("brief", { deskId: fixture.deskId, runId: trial.data.id }, sarah)).code).toBe("NOT_FOUND");
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
  });

  it("discovers a finding from saved source text when the current version emitted none", async () => {
    const fixture = await setup();
    const [source] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ brief: { ...source!.brief!, items: [], headline: "Nothing new." } })
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    const proposal = await propose(fixture.deskId);
    const trial = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
    expect(trial.status, trial.message).toBe(200);
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
    const [stored] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, trial.data.id));
    expect(stored!.status, stored!.summary).toBe("succeeded");
    expect(stored!.brief!.items).toHaveLength(1);
    expect(stored!.brief!.items[0]!.finding.evidence).toEqual([
      expect.objectContaining({ kind: "quote", quote: "What happens next?", url: "https://example.com/research" }),
    ]);
    expect(stored!.brief!.items[0]!.product).toEqual({ projectId, name: "Lumen" });
    expect(stored!.brief!.items[0]!.destination).toBe("brief");
    expect(stored!.inputs).toContainEqual(fixture.inputs[0]);
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    const [unchanged] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    expect(unchanged!.brief!.items).toEqual([]);
  });

  it("rejects a discovered finding whose quoted evidence is absent from saved sources", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const trial = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
    expect(trial.status, trial.message).toBe(200);
    const model = vi.spyOn(deskRunners, "structuredDeskCall").mockResolvedValueOnce({
      data: {
        findings: [
          {
            kind: "discovered",
            inputIndex: 0,
            quote: "This was never in the saved source.",
            finding: {
              title: "An unsupported discovery",
              problem: "An unsupported claim.",
              severity: "p2",
              confidence: 0.9,
              proposedChange: "Act on the claim.",
              predictedMetric: "More completed setups.",
            },
          },
        ],
      },
      message: { role: "assistant", content: "Invalid evidence fixture" },
      usage: { prompt: 1, completion: 1 },
      costUsd: 0,
      served: "DeepSeek V4.1 Flash",
      deployment: "fixture",
      finishReason: "stop",
    });
    try {
      await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
      const [stored] = await ctx.db
        .select()
        .from(schema.productAgentRuns)
        .where(eq(schema.productAgentRuns.id, trial.data.id));
      expect(stored!.status).toBe("failed");
      expect(stored!.summary).toContain("quote does not match the captured source");
      expect(stored!.brief).toBeNull();
      expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    } finally {
      model.mockRestore();
    }
  });

  it("rejects model evidence from another run and model changes to undeclared definition fields", async () => {
    const fixture = await setup();
    const unrelated = await setup();
    const proposal = await propose(fixture.deskId);
    const unknownEvidence = {
      ...proposal.payload,
      observations: [{ text: "An unsupported claim.", evidence: [unrelated.runId] }],
    };
    expect(() => validateImprovement(fixture.definition, unknownEvidence, [fixture.runId, fixture.findingId])).toThrow(
      "evidence outside this desk",
    );
    const unsafe = {
      ...proposal.payload,
      changes: [
        { field: "tools", before: fixture.definition.tools, after: ["fetch", "private_activity"], why: "Read more" },
      ],
    };
    expect(() => validateImprovement(fixture.definition, unsafe, [fixture.runId, fixture.findingId])).toThrow(
      /Invalid/,
    );
    await ctx.db
      .update(schema.deskImprovements)
      .set({ payload: unknownEvidence })
      .where(eq(schema.deskImprovements.id, proposal.id));
    const approval = await mutate("approveImprovement", await edit(fixture.deskId, proposal));
    expect(approval.status, approval.message).toBe(400);
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    expect(
      (
        await mutate("approveImprovement", {
          deskId: unrelated.deskId,
          proposalId: proposal.id,
          expectedRevision: (await row(unrelated.deskId)).revision,
          proposalRevision: proposal.proposalRevision,
        })
      ).code,
    ).toBe("NOT_FOUND");
  });

  it("refuses paid trials once the personal owner's monthly budget is exhausted", async () => {
    const fixture = await setup("personal");
    const proposal = await propose(fixture.deskId);
    const [member] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerId)));
    const before = await ctx.db.select().from(schema.memberSpend);
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: 0 })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerId)));
    try {
      const trial = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
      expect(trial.status, trial.message).toBe(200);
      expect(trial.data.status).toBe("stopped");
      expect(trial.data.reservedUsd).toBe(0);
      await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
      expect(await ctx.db.select().from(schema.memberSpend)).toHaveLength(before.length);
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ monthlyLimit: member!.monthlyLimit })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerId)));
    }
  });

  it("approves an immutable version with attribution and keeps an idempotent retry from creating another", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const input = { ...(await edit(fixture.deskId, proposal)), idempotencyKey: key() };
    const approved = await trpc(ctx.app, pawel, "mutation", "desks.approveImprovement", input);
    expect(approved.status, approved.message).toBe(200);
    expect(approved.data.version.number).toBe(2);
    expect(approved.data.version.definition).toEqual(proposal.proposedDefinition);
    expect(approved.data.version.authorUserId).toBe(ownerId);
    expect(approved.data.version.proposalId).toBe(proposal.id);
    expect(approved.data.desk.activeVersionId).toBe(approved.data.version.id);
    expect(approved.data.version.note).toContain("Proposed by the desk");
    expect((await trpc(ctx.app, pawel, "mutation", "desks.approveImprovement", input)).data).toEqual(approved.data);
    const versions = (await query("versions", { deskId: fixture.deskId })).data;
    expect(versions).toHaveLength(2);
    expect(versions.find((version: { id: string }) => version.id === approved.data.version.id).proposalId).toBe(
      proposal.id,
    );
    const proposals = (await query("improvements", { deskId: fixture.deskId })).data;
    expect(proposals.find((candidate: { id: string }) => candidate.id === proposal.id).status).toBe("approved");
    const [base] = await ctx.db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, fixture.versionId));
    expect(base!.definition).toEqual(fixture.definition);
  });

  it("requires proposal approval before activating a trial version and still approves after a trial", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const trial = await mutate("tryImprovement", await edit(fixture.deskId, proposal));
    expect(trial.status, trial.message).toBe(200);
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
    for (const action of ["promote", "rollback"]) {
      const attempted = await mutate(action, {
        deskId: fixture.deskId,
        versionId: trial.data.versionId,
        expectedRevision: (await row(fixture.deskId)).revision,
      });
      expect(attempted.status, attempted.message).toBe(400);
      expect(attempted.message).toContain("Approve this proposal");
    }
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    const latest = (await query("improvements", { deskId: fixture.deskId })).data.find(
      (candidate: { id: string }) => candidate.id === proposal.id,
    );
    expect(latest.status).toBe("ready");
    expect(latest.trialRunId).toBe(trial.data.id);
    const approved = await mutate("approveImprovement", await edit(fixture.deskId, latest));
    expect(approved.status, approved.message).toBe(200);
    expect(approved.data.version.number).toBe(3);
    expect(approved.data.version.proposalId).toBe(proposal.id);
    expect(approved.data.version.definition).toEqual(proposal.proposedDefinition);
    expect(approved.data.desk.activeVersionId).toBe(approved.data.version.id);
    expect(approved.data.version.id).not.toBe(trial.data.versionId);
    const trialActivation = await mutate("promote", {
      deskId: fixture.deskId,
      versionId: trial.data.versionId,
      expectedRevision: approved.data.desk.revision,
    });
    expect(trialActivation.status, trialActivation.message).toBe(400);
    expect((await row(fixture.deskId)).activeVersionId).toBe(approved.data.version.id);
  });

  it("lets the owner edit proposed fields before approving", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const definition = {
      ...proposal.proposedDefinition,
      instructions: "Prioritize verified setup issues with a clear next step.",
    };
    const approved = await mutate("approveImprovement", { ...(await edit(fixture.deskId, proposal)), definition });
    expect(approved.status, approved.message).toBe(200);
    expect(approved.data.version.definition.instructions).toBe(definition.instructions);
    expect(approved.data.version.number).toBe(2);
    const listed = (await query("improvements", { deskId: fixture.deskId })).data.find(
      (candidate: { id: string }) => candidate.id === proposal.id,
    );
    expect(listed.status).toBe("approved");
    expect(listed.approvedVersionId).toBe(approved.data.version.id);
    expect(listed.proposedDefinition).toEqual(approved.data.version.definition);
    expect(listed.payload.changes[0].after).toBe(proposal.payload.changes[0].after);
  });

  it("records a dismissal reason without changing the active definition", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const dismissed = await mutate("dismissImprovement", {
      ...(await edit(fixture.deskId, proposal)),
      reason: "Keep the daily cadence while onboarding changes ship.",
    });
    expect(dismissed.status, dismissed.message).toBe(200);
    expect(dismissed.data.status).toBe("dismissed");
    expect(JSON.stringify(dismissed.data)).toContain("Keep the daily cadence while onboarding changes ship.");
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    expect((await query("versions", { deskId: fixture.deskId })).data).toHaveLength(1);
  });

  it("rejects edited definitions that combine private activity with web sources or widen coverage", async () => {
    const fixture = await setup("personal");
    const proposal = await propose(fixture.deskId);
    const unsafe = { ...proposal.proposedDefinition, tools: ["fetch", "private_activity"] };
    expect(
      (await mutate("approveImprovement", { ...(await edit(fixture.deskId, proposal)), definition: unsafe })).status,
    ).toBe(400);
    const expanded = {
      ...proposal.proposedDefinition,
      coverage: { ...fixture.definition.coverage, allProjects: true },
    };
    const widened = await mutate("approveImprovement", {
      ...(await edit(fixture.deskId, proposal)),
      definition: expanded,
    });
    expect(widened.status, widened.message).toBe(400);
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
  });

  it("keeps personal proposals owner-only and requires project edit permission", async () => {
    let privateDeskId = "";
    for (const scope of ["personal", "project"] as const) {
      const fixture = await setup(scope);
      if (scope === "personal") privateDeskId = fixture.deskId;
      const proposal = await propose(fixture.deskId);
      for (const session of [sarah, olga]) {
        const revision = (await row(fixture.deskId)).revision;
        expect((await mutate("improve", { deskId: fixture.deskId, expectedRevision: revision }, session)).code).toBe(
          "NOT_FOUND",
        );
        expect((await mutate("tryImprovement", await edit(fixture.deskId, proposal), session)).code).toBe("NOT_FOUND");
        expect((await mutate("approveImprovement", await edit(fixture.deskId, proposal), session)).code).toBe(
          "NOT_FOUND",
        );
        expect(
          (await mutate("dismissImprovement", { ...(await edit(fixture.deskId, proposal)), reason: "No" }, session))
            .code,
        ).toBe("NOT_FOUND");
      }
      expect((await query("improvements", { deskId: fixture.deskId }, olga)).code).toBe("NOT_FOUND");
    }
    expect((await query("improvements", { deskId: privateDeskId }, sarah)).code).toBe("NOT_FOUND");
  });

  it("requires current desk and proposal revisions when approving", async () => {
    const fixture = await setup();
    const proposal = await propose(fixture.deskId);
    const input = await edit(fixture.deskId, proposal);
    expect((await mutate("approveImprovement", { ...input, expectedRevision: input.expectedRevision - 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect((await mutate("approveImprovement", { ...input, proposalRevision: input.proposalRevision + 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
  });

  it("does not let an organization owner approve another person's personal proposal", async () => {
    const created = await mutate(
      "create",
      { scope: "personal", name: "Sarah's private desk", templateId: "overnight" },
      sarah,
    );
    expect(created.status, created.message).toBe(200);
    const queued = await mutate("improve", { deskId: created.data.id, expectedRevision: 0 }, sarah);
    expect(queued.status, queued.message).toBe(200);
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
    const proposals = await query("improvements", { deskId: created.data.id }, sarah);
    expect(proposals.data[0].status).toBe("ready");
    expect((await query("improvements", { deskId: created.data.id }, pawel)).code).toBe("NOT_FOUND");
    expect((await mutate("approveImprovement", await edit(created.data.id, proposals.data[0]), pawel)).code).toBe(
      "NOT_FOUND",
    );
  });

  it("keeps organization proposals within the reviewing admin's project memberships", async () => {
    const fixture = await setup("organization");
    const [ferryman] = await ctx.db
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.accountId, accountId), eq(schema.projects.key, "FRY")));
    const [source] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    const brief = source!.brief!;
    brief.items.push({
      ...brief.items[0]!,
      id: randomUUID(),
      product: { projectId: ferryman!.id, name: "PRIVATE-FERRYMAN" },
      finding: { ...brief.items[0]!.finding, title: "PRIVATE-FERRYMAN-IMPROVEMENT" },
    });
    brief.checked.push({
      projectId: ferryman!.id,
      product: "PRIVATE-FERRYMAN",
      summary: "PRIVATE-FERRYMAN-IMPROVEMENT",
      sourcesCount: 1,
    });
    await ctx.db
      .update(schema.productAgentRuns)
      .set({
        brief,
        inputs: [
          ...source!.inputs,
          {
            kind: "fetched_page",
            key: "https://example.com/private-ferryman",
            projectId: ferryman!.id,
            product: "PRIVATE-FERRYMAN",
            data: { text: "PRIVATE-FERRYMAN-IMPROVEMENT" },
          },
        ],
      })
      .where(eq(schema.productAgentRuns.id, fixture.runId));
    const proposal = await propose(fixture.deskId);
    expect((await query("improvements", { deskId: fixture.deskId }, sarah)).code).toBe("NOT_FOUND");
    const [member] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, member!.userId)));
    try {
      expect((await query("improvements", { deskId: fixture.deskId }, sarah)).data).toEqual([]);
      expect((await mutate("approveImprovement", await edit(fixture.deskId, proposal), sarah)).code).toBe("NOT_FOUND");
      const queued = await mutate(
        "improve",
        { deskId: fixture.deskId, expectedRevision: (await row(fixture.deskId)).revision },
        sarah,
      );
      expect(queued.status, queued.message).toBe(200);
      await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
      const visible = await query("improvements", { deskId: fixture.deskId }, sarah);
      expect(visible.data).toHaveLength(1);
      expect(visible.data[0].status).toBe("ready");
      expect(JSON.stringify(visible.data)).not.toContain("PRIVATE-FERRYMAN");
      const [stored] = await ctx.db
        .select()
        .from(schema.deskImprovements)
        .where(eq(schema.deskImprovements.id, queued.data.id));
      expect(JSON.stringify(stored!.analysis)).not.toContain("PRIVATE-FERRYMAN");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: member!.role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, member!.userId)));
    }
  });

  it("keeps weekly analysis off by default and queues proposals only after the owner opts in", async () => {
    const fixture = await setup();
    expect((await row(fixture.deskId)).improvementWeekly).toBe(false);
    await ctx.db.transaction((db) => reconcileDeskImprovements(db, new Date(Date.now() + 8 * 86400_000)));
    expect((await query("improvements", { deskId: fixture.deskId })).data).toEqual([]);
    const enabled = await mutate("improvementSchedule", {
      deskId: fixture.deskId,
      expectedRevision: (await row(fixture.deskId)).revision,
      enabled: true,
    });
    expect(enabled.status, enabled.message).toBe(200);
    expect(enabled.data.improvementWeekly).toBe(true);
    const now = new Date(Date.now() + 8 * 86400_000);
    await ctx.db.transaction((db) => reconcileDeskImprovements(db, now));
    await runDueJobs(ctx.db, jobHandlers, now);
    const proposals = (await query("improvements", { deskId: fixture.deskId })).data;
    expect(proposals).toHaveLength(1);
    expect(proposals[0].status).toBe("ready");
    expect((await row(fixture.deskId)).activeVersionId).toBe(fixture.versionId);
    const disabled = await mutate("improvementSchedule", {
      deskId: fixture.deskId,
      expectedRevision: (await row(fixture.deskId)).revision,
      enabled: false,
    });
    expect(disabled.status, disabled.message).toBe(200);
    expect(disabled.data.improvementWeekly).toBe(false);
    await ctx.db.transaction((db) => reconcileDeskImprovements(db, new Date(now.getTime() + 8 * 86400_000)));
    expect((await query("improvements", { deskId: fixture.deskId })).data).toHaveLength(1);
  });

  it("rechecks project access on cached approval when only finding memory required that project", async () => {
    const fixture = await setup("organization");
    const [ferryman] = await ctx.db
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.accountId, accountId), eq(schema.projects.key, "FRY")));
    const [member] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    await ctx.db.insert(schema.deskMemory).values({
      accountId,
      deskId: fixture.deskId,
      scope: "organization",
      projectId: ferryman!.id,
      productKey: ferryman!.id,
      kind: "dismissed",
      title: "PRIVATE-FERRYMAN-MEMORY",
      summary: "A decision remembered from earlier coverage.",
      fingerprint: `memory-only-${randomUUID()}`,
      severity: "p2",
      embedding: Array.from({ length: 768 }, (_, index) => Number(index === 0)),
    });
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, member!.userId)));
    const projectMembership = and(
      eq(schema.projectMembers.projectId, ferryman!.id),
      eq(schema.projectMembers.userId, member!.userId),
    );
    await ctx.db
      .insert(schema.projectMembers)
      .values({ accountId, projectId: ferryman!.id, userId: member!.userId, role: "member" });
    try {
      const queued = await mutate(
        "improve",
        { deskId: fixture.deskId, expectedRevision: (await row(fixture.deskId)).revision },
        sarah,
      );
      expect(queued.status, queued.message).toBe(200);
      await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
      const proposal = (await query("improvements", { deskId: fixture.deskId }, sarah)).data[0];
      expect(proposal.status).toBe("ready");
      const approval = { ...(await edit(fixture.deskId, proposal)), idempotencyKey: key() };
      expect((await trpc(ctx.app, sarah, "mutation", "desks.approveImprovement", approval)).status).toBe(200);
      await ctx.db.delete(schema.projectMembers).where(projectMembership);
      expect((await query("improvements", { deskId: fixture.deskId }, sarah)).data).toEqual([]);
      expect((await trpc(ctx.app, sarah, "mutation", "desks.approveImprovement", approval)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db.delete(schema.projectMembers).where(projectMembership);
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: member!.role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, member!.userId)));
    }
  });
});
