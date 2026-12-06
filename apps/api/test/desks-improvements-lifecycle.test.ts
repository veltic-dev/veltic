import { runDueJobs, schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, productFinding, type DeskInput } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { scrubProjectRecords } from "../src/domains/projects-delete-data.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let accountId: string;
const ownerId = "user_pawel";
const marker = "PROJECT-SNAPSHOT-PRIVATE-CONTENT";

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
});
afterAll(() => ctx?.stop());

async function fixture(options: { privateActivity?: boolean; coverage?: boolean } = {}) {
  const suffix = randomUUID().slice(0, 8);
  const [project] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug: `improvement-${suffix}`, key: suffix, name: "Temporary project" })
    .returning();
  await ctx.db
    .insert(schema.projectMembers)
    .values({ accountId, projectId: project!.id, userId: ownerId, role: "admin" });
  const template = DESK_TEMPLATES.find((row) => row.id === "market")!;
  const definition = deskDefinition.parse({
    ...template.definition,
    coverage: { projectIds: options.coverage === false ? [] : [project!.id] },
    tools: options.privateActivity ? ["private_activity"] : ["board_read"],
    triggers: [],
    settings: { ...template.definition.settings, monthlyCap: 20, perRun: 0.2 },
  });
  const created = await trpc(ctx.app, pawel, "mutation", "desks.create", {
    scope: options.privateActivity ? "personal" : "organization",
    name: "Lifecycle desk",
    templateId: "market",
    definition,
    idempotencyKey: key(),
  });
  expect(created.status, created.message).toBe(200);
  const deskId = created.data.id as string;
  const runId = randomUUID();
  const inputs: DeskInput[] = options.privateActivity
    ? [{ kind: "private_activity", key: ownerId, data: { activities: [{ projectId: project!.id, name: marker }] } }]
    : [
        {
          kind: "board_snapshot",
          key: project!.id,
          projectId: project!.id,
          product: "Temporary project",
          data: { text: marker },
        },
      ];
  const finding = productFinding.parse({
    fingerprint: randomUUID(),
    title: marker,
    problem: marker,
    proposedChange: "Clarify the next step.",
    evidence: [{ kind: "quote", url: "https://example.com", quote: marker, note: "Saved source" }],
    severity: "p2",
    confidence: 0.9,
    predictedMetric: "More completed setups.",
  });
  await ctx.db.insert(schema.productAgentRuns).values({
    id: runId,
    accountId,
    agentId: deskId,
    versionId: created.data.activeVersionId,
    settings: definition.settings,
    scheduledFor: new Date("2026-10-20T07:00:00Z"),
    status: "succeeded",
    completedAt: new Date("2026-10-20T07:00:01Z"),
    summary: marker,
    inputs,
    brief: {
      runId,
      deskId,
      deskName: "Lifecycle desk",
      versionId: created.data.activeVersionId,
      draft: false,
      label: "Brief",
      headline: marker,
      items: options.privateActivity
        ? []
        : [
            {
              id: randomUUID(),
              finding,
              product: { projectId: project!.id, name: "Temporary project" },
              destination: "brief",
              change: "new",
            },
          ],
      checked: [],
      omitted: 0,
      costUsd: 0,
      sourcesCount: 1,
      createdAt: "2026-10-20T07:00:01.000Z",
    },
  });
  const input = { deskId, expectedRevision: 0, idempotencyKey: key() };
  const generated = await trpc(ctx.app, pawel, "mutation", "desks.improve", input);
  expect(generated.status, generated.message).toBe(200);
  return { deskId, projectId: project!.id, input, proposal: generated.data, definition, inputs };
}

async function scrub(projectId: string) {
  await ctx.db.transaction(async (db) => {
    const removeRealtime = await scrubProjectRecords(db, accountId, projectId, []);
    await db.delete(schema.projects).where(eq(schema.projects.id, projectId));
    await removeRealtime();
  });
}

describe("Desk improvement authorization and deletion", () => {
  it("reauthorizes proposal evidence before replaying an improve mutation", async () => {
    const created = await fixture();
    const replay = await trpc(ctx.app, pawel, "mutation", "desks.improve", created.input);
    expect(replay.data).toEqual(created.proposal);
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, created.projectId), eq(schema.projectMembers.userId, ownerId)));
    const hidden = await trpc(ctx.app, pawel, "query", "desks.improvements", { deskId: created.deskId });
    expect(hidden.data).toEqual([]);
    const denied = await trpc(ctx.app, pawel, "mutation", "desks.improve", created.input);
    expect(denied.code, denied.message).toBe("NOT_FOUND");
    const [desk] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, created.deskId));
    expect(desk!.revision).toBe(1);
  });

  it("removes approved project snapshots and cached results while preserving immutable attribution", async () => {
    const created = await fixture();
    await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
    const listed = await trpc(ctx.app, pawel, "query", "desks.improvements", { deskId: created.deskId });
    const proposal = listed.data[0];
    expect(proposal.status).toBe("ready");
    const approved = await trpc(ctx.app, pawel, "mutation", "desks.approveImprovement", {
      deskId: created.deskId,
      proposalId: proposal.id,
      expectedRevision: 1,
      proposalRevision: proposal.proposalRevision,
      idempotencyKey: key(),
    });
    expect(approved.status, approved.message).toBe(200);
    const [versionBefore] = await ctx.db
      .select()
      .from(schema.deskVersions)
      .where(eq(schema.deskVersions.id, approved.data.version.id));
    await scrub(created.projectId);
    const [snapshot] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(eq(schema.deskImprovements.id, proposal.id));
    expect(snapshot).toMatchObject({
      status: "approved",
      approvedVersionId: approved.data.version.id,
      approvedByUserId: ownerId,
      requestedByUserId: ownerId,
      analysis: { projectDeleted: true },
      evidence: [],
      payload: null,
      sourceRunId: null,
      trialRunId: null,
      dismissReason: null,
    });
    expect(JSON.stringify(snapshot)).not.toContain(marker);
    expect(snapshot!.proposalRevision).toBeGreaterThan(proposal.proposalRevision);
    const [versionAfter] = await ctx.db
      .select()
      .from(schema.deskVersions)
      .where(eq(schema.deskVersions.id, approved.data.version.id));
    expect(versionAfter).toEqual(versionBefore);
    expect(versionAfter!.proposalId).toBe(proposal.id);
    const operations = await ctx.db
      .select()
      .from(schema.operations)
      .where(
        and(
          eq(schema.operations.accountId, accountId),
          eq(schema.operations.idempotencyKey, created.input.idempotencyKey),
        ),
      );
    expect(operations[0]!.result).toEqual({ projectDeleted: true });
  });

  it.each(["coverage", "analysis"] as const)("scrubs a snapshot identified only by its %s", async (reference) => {
    const created = await fixture({ coverage: reference === "coverage" });
    await ctx.db
      .update(schema.deskImprovements)
      .set({
        evidence: [],
        sourceRunId: null,
        analysis: { summary: marker, ...(reference === "analysis" ? { requiredProjectIds: [created.projectId] } : {}) },
      })
      .where(eq(schema.deskImprovements.id, created.proposal.id));
    await scrub(created.projectId);
    const [proposal] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(eq(schema.deskImprovements.id, created.proposal.id));
    expect(proposal!.analysis).toEqual({ projectDeleted: true });
    expect(proposal!.status).toBe("failed");
  });

  it("scrubs private activity snapshots, stops queued work and holds running trial reservations", async () => {
    const created = await fixture({ privateActivity: true, coverage: false });
    const trialId = randomUUID();
    await ctx.db.insert(schema.productAgentRuns).values({
      id: trialId,
      accountId,
      agentId: created.deskId,
      versionId: created.proposal.baseVersionId,
      settings: created.definition.settings,
      purpose: "improvement_trial",
      draft: ownerId,
      scheduledFor: new Date(),
      status: "running",
      reservedUsd: 0.12,
      costUsd: 0.005,
      inputs: created.inputs,
    });
    await ctx.db
      .update(schema.deskImprovements)
      .set({ trialRunId: trialId, dismissReason: marker })
      .where(eq(schema.deskImprovements.id, created.proposal.id));
    const [before] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(eq(schema.deskImprovements.id, created.proposal.id));
    expect(before!.evidence.every((evidence) => !evidence.projectId)).toBe(true);
    expect(JSON.stringify(before!.analysis)).not.toContain(created.projectId);
    await scrub(created.projectId);
    const [proposal] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(eq(schema.deskImprovements.id, created.proposal.id));
    expect(proposal).toMatchObject({
      status: "failed",
      analysis: { projectDeleted: true },
      payload: null,
      evidence: [],
      sourceRunId: null,
      trialRunId: null,
      dismissReason: null,
    });
    expect(JSON.stringify(proposal)).not.toContain(marker);
    const [analysis] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.id, proposal!.analysisRunId));
    expect(analysis).toMatchObject({ status: "stopped", reservedUsd: 0 });
    const [trial] = await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.id, trialId));
    expect(trial).toMatchObject({ status: "uncertain", reservedUsd: 0.12, costUsd: 0.005 });
    expect(JSON.stringify(trial!.inputs)).not.toContain(marker);
    const [operation] = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.idempotencyKey, created.input.idempotencyKey));
    expect(operation!.result).toEqual({ projectDeleted: true });
  });
});
