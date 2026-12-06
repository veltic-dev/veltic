import { schema } from "@veltic/db";
import { legacyDefinition, productAgentSettings } from "@veltic/shared";
import { and, asc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installDeskData } from "../../../packages/db/src/desk-install.ts";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
beforeAll(async () => {
  ctx = await cloneDatabase();
});
afterAll(() => ctx?.drop());

async function legacyRows() {
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  const accountId = account!.id;
  const slug = `migration-${randomUUID()}`;
  const [project] = await ctx.db
    .insert(schema.projects)
    .values({ accountId, slug, key: slug.slice(-8).toUpperCase(), name: "Legacy product" })
    .returning();
  const serviceUserId = randomUUID();
  await ctx.db.insert(schema.user).values({
    id: serviceUserId,
    name: "Legacy Market Scout",
    email: `${serviceUserId}@service.invalid`,
    emailVerified: true,
  });
  const oldSettings = productAgentSettings.parse({
    cadence: "weekly",
    marketTopics: ["original research"],
    perRun: 0.5,
    monthlyCap: 6,
  });
  const settings = productAgentSettings.parse({
    cadence: "daily",
    time: "07:00",
    timezone: "Europe/Warsaw",
    marketTopics: ["current research"],
    perRun: 0.75,
    monthlyCap: 9,
    onRelease: true,
  });
  const [agent] = await ctx.db
    .insert(schema.productAgents)
    .values({
      accountId,
      projectId: project!.id,
      serviceUserId,
      kind: "market",
      name: "Existing Market Scout",
      settings,
      createdAt: new Date("2026-09-01T00:00:00Z"),
      status: "paused",
      pauseReason: "Owner paused",
      revision: 7,
    })
    .returning();
  const runs = await ctx.db
    .insert(schema.productAgentRuns)
    .values(
      [oldSettings, settings, oldSettings].map((snapshot, index) => ({
        accountId,
        projectId: project!.id,
        agentId: agent!.id,
        settings: snapshot,
        scheduledFor: new Date(`2026-10-0${index + 1}T07:00:00Z`),
        createdAt: new Date(`2026-10-0${index + 1}T07:00:00Z`),
        completedAt: new Date(`2026-10-0${index + 1}T07:01:00Z`),
        status: "succeeded" as const,
        costUsd: 0.02 + index * 0.01,
        summary: `Existing run ${index + 1}`,
      })),
    )
    .returning();
  const [suggestion] = await ctx.db
    .insert(schema.productSuggestions)
    .values({
      accountId,
      projectId: project!.id,
      agentId: agent!.id,
      fingerprint: "legacy-finding",
      title: "Existing suggestion",
      problem: "Existing evidence describes a product opportunity.",
      evidence: [
        {
          kind: "quote",
          url: "https://example.com/research",
          quote: "Existing verified evidence.",
          note: "Original stored source.",
        },
      ],
      severity: "p2",
      confidence: 0.85,
      proposedChange: "Review the existing opportunity.",
      predictedMetric: "More successful first visits.",
      status: "rejected",
      rejectReason: "Already considered",
      revision: 3,
    })
    .returning();
  const [memory] = await ctx.db
    .insert(schema.productAgentMemory)
    .values({
      accountId,
      projectId: project!.id,
      agentId: agent!.id,
      key: "existing-rejections",
      value: { fingerprints: [suggestion!.fingerprint], reason: "Already considered" },
    })
    .returning();
  return {
    accountId,
    projectId: project!.id,
    agent: agent!,
    runs,
    suggestion: suggestion!,
    memory: memory!,
    oldSettings,
    settings,
  };
}

describe("project agents to desks incremental data migration", () => {
  it("renames the old Market Scout default while preserving custom names and history", async () => {
    const before = await legacyRows();
    await ctx.db
      .update(schema.productAgents)
      .set({ name: "Market Scout" })
      .where(eq(schema.productAgents.id, before.agent.id));
    await installDeskData(ctx.db);
    const [renamed] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.id, before.agent.id));
    expect(renamed).toMatchObject({ id: before.agent.id, name: "Market desk", revision: before.agent.revision });
    const runs = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.agentId, before.agent.id));
    expect(runs).toHaveLength(before.runs.length);
    await installDeskData(ctx.db);
    expect(
      await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, before.agent.id)),
    ).toEqual([renamed]);
  });
  it("preserves existing identities, run snapshots, costs, suggestions and memory while assigning immutable versions", async () => {
    const before = await legacyRows();
    expect(before.agent.activeVersionId).toBeNull();
    expect(before.runs.every((run) => run.versionId === null)).toBe(true);
    await installDeskData(ctx.db);
    const [agent] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.id, before.agent.id));
    const versions = await ctx.db
      .select()
      .from(schema.deskVersions)
      .where(eq(schema.deskVersions.deskId, before.agent.id))
      .orderBy(asc(schema.deskVersions.number));
    expect(versions).toHaveLength(2);
    expect(versions.map((version) => version.number)).toEqual([1, 2]);
    expect(versions.map((version) => version.definition)).toEqual([
      legacyDefinition("market", before.oldSettings, before.projectId),
      legacyDefinition("market", before.settings, before.projectId),
    ]);
    expect(versions.map((version) => version.authorUserId)).toEqual([
      before.agent.serviceUserId,
      before.agent.serviceUserId,
    ]);
    expect(agent).toMatchObject({
      ...before.agent,
      scope: "project",
      ownerUserId: null,
      coverage: { allProjects: false, projectIds: [before.projectId], externalProducts: [] },
      activeVersionId: versions[1]!.id,
    });
    const afterRuns = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(eq(schema.productAgentRuns.agentId, before.agent.id))
      .orderBy(asc(schema.productAgentRuns.createdAt));
    expect(afterRuns).toEqual(
      before.runs.map((run, index) => ({ ...run, versionId: versions[index === 1 ? 1 : 0]!.id })),
    );
    expect(
      await ctx.db
        .select()
        .from(schema.productSuggestions)
        .where(eq(schema.productSuggestions.id, before.suggestion.id)),
    ).toEqual([before.suggestion]);
    expect(
      await ctx.db.select().from(schema.productAgentMemory).where(eq(schema.productAgentMemory.id, before.memory.id)),
    ).toEqual([before.memory]);
  });

  it("repeats safely and rejects direct version edits in Postgres", async () => {
    const before = await legacyRows();
    await installDeskData(ctx.db);
    const initialVersions = await ctx.db
      .select()
      .from(schema.deskVersions)
      .where(eq(schema.deskVersions.deskId, before.agent.id))
      .orderBy(asc(schema.deskVersions.number));
    const [initialAgent] = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(eq(schema.productAgents.id, before.agent.id));
    await installDeskData(ctx.db);
    expect(
      await ctx.db
        .select()
        .from(schema.deskVersions)
        .where(eq(schema.deskVersions.deskId, before.agent.id))
        .orderBy(asc(schema.deskVersions.number)),
    ).toEqual(initialVersions);
    expect(
      await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, before.agent.id)),
    ).toEqual([initialAgent]);
    const rejected = await ctx.db
      .update(schema.deskVersions)
      .set({ note: "Rewrite historical version" })
      .where(
        and(eq(schema.deskVersions.id, initialVersions[0]!.id), eq(schema.deskVersions.accountId, before.accountId)),
      )
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(rejected).toMatchObject({ cause: { message: "Desk versions are immutable" } });
    expect(
      await ctx.db
        .select()
        .from(schema.deskVersions)
        .where(eq(schema.deskVersions.deskId, before.agent.id))
        .orderBy(asc(schema.deskVersions.number)),
    ).toEqual(initialVersions);
  });
});
