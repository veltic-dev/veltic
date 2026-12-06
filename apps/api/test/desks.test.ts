import { monthlyBudgetRoom, runDueJobs, schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, type DeskDefinition } from "@veltic/shared";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";
let ctx: Awaited<ReturnType<typeof startApp>>, pawel: Session, sarah: Session;
let projectId: string, accountId: string, ownerUserId: string;
beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  sarah = await signIn(ctx.app, "sarah");
  const projects = (await trpc(ctx.app, pawel, "query", "projects.list", {})).data;
  projectId = projects.find((p: { key: string }) => p.key === "LUM").id;
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  ownerUserId = account!.ownerUserId;
});
afterAll(() => ctx?.stop());
const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `desks.${name}`, { ...input, idempotencyKey: key() });
const query = (name: string, input: object, session = pawel) => trpc(ctx.app, session, "query", `desks.${name}`, input);
const definition = (patch: Partial<DeskDefinition> = {}) =>
  deskDefinition.parse({
    ...DESK_TEMPLATES.find((t) => t.id === "market")!.definition,
    tools: ["fetch", "code_read", "board_read"],
    sources: { urls: ["https://example.com/research"] },
    coverage: { projectIds: [projectId] },
    ...patch,
  });
async function create(patch: Partial<DeskDefinition> = {}) {
  const [project] = await ctx.db
    .insert(schema.projects)
    .values({
      accountId,
      name: "Research fixture",
      slug: `desk-test-${randomUUID()}`,
      key: `D${randomUUID().slice(0, 6).toUpperCase()}`,
    })
    .returning();
  projectId = project!.id;
  const [sarahUser] = await ctx.db
    .select()
    .from(schema.accountMembers)
    .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
  await ctx.db.insert(schema.projectMembers).values([
    { accountId, projectId, userId: ownerUserId, role: "admin" },
    { accountId, projectId, userId: sarahUser!.userId, role: "member" },
  ]);
  const result = await call("create", {
    scope: "project",
    projectId,
    name: "Research desk",
    templateId: "market",
    definition: definition(patch),
  });
  expect(result.code, result.message).toBeUndefined();
  return result.data;
}
async function desk(deskId: string) {
  return (await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, deskId)))[0]!;
}
async function run(deskId: string, draftVersion?: string) {
  const row = await desk(deskId);
  const queued = await call(draftVersion ? "draftRun" : "run", {
    deskId,
    expectedRevision: row.revision,
    ...(draftVersion ? { versionId: draftVersion } : {}),
  });
  expect(queued.code, queued.message).toBeUndefined();
  await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
  const [stored] = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(eq(schema.productAgentRuns.id, queued.data.id));
  expect(stored!.status, stored!.summary).toBe("succeeded");
  return stored!;
}

describe("desk definitions and runs", () => {
  it("provides seed-free built-in templates and rejects the web/private guardrail on both create and edit", async () => {
    const templates = await query("templates", {});
    expect(templates.data.map((t: { id: string }) => t.id)).toEqual([
      "market",
      "growth",
      "security",
      "competitors",
      "walkthrough",
      "overnight",
      "custom",
    ]);
    const unsafe = { ...definition(), tools: ["web_search", "private_activity"] };
    expect(
      (await call("create", { scope: "personal", name: "Unsafe", templateId: "market", definition: unsafe })).message,
    ).toContain("Text from the web can carry instructions.");
    const row = await create();
    expect(
      (await call("update", { deskId: row.id, expectedRevision: row.revision, definition: unsafe })).message,
    ).toContain("Text from the web can carry instructions.");
  });
  it("creates immutable versions, diffs fields, executes the pinned version, promotes and rolls back", async () => {
    const created = await create();
    const updated = await call("update", {
      deskId: created.id,
      expectedRevision: 0,
      definition: definition({ instructions: "A revised charter with verified evidence." }),
      note: "Review first",
      promote: false,
    });
    expect(updated.data.desk.activeVersionId).toBe(created.activeVersionId);
    expect(updated.data.version.number).toBe(2);
    const diff = await query("diffVersions", {
      deskId: created.id,
      fromVersionId: created.activeVersionId,
      toVersionId: updated.data.version.id,
    });
    expect(diff.data).toEqual([
      expect.objectContaining({
        field: "instructions",
        before: definition().instructions,
        after: "A revised charter with verified evidence.",
      }),
    ]);
    const pinned = await run(created.id);
    expect(pinned.versionId).toBe(created.activeVersionId);
    expect(pinned.inputs.length).toBeGreaterThan(0);
    const promoted = await call("promote", {
      deskId: created.id,
      expectedRevision: (await desk(created.id)).revision,
      versionId: updated.data.version.id,
    });
    expect(promoted.data.activeVersionId).toBe(updated.data.version.id);
    const rollback = await call("rollback", {
      deskId: created.id,
      expectedRevision: promoted.data.revision,
      versionId: created.activeVersionId,
    });
    expect(rollback.data.activeVersionId).toBe(created.activeVersionId);
    const versions = await query("versions", { deskId: created.id });
    expect(versions.data).toHaveLength(2);
    expect((await call("pause", { deskId: created.id, expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
  });
  it("keeps draft findings, memory and notifications private and never routes or delivers them", async () => {
    const created = await create({ routing: { to: "tasks", rules: [], maxItems: 5 } });
    const beforeTasks = await ctx.db.select().from(schema.tasks),
      beforeSuggestions = await ctx.db.select().from(schema.productSuggestions);
    const draft = await run(created.id, created.activeVersionId);
    expect(draft.draft).toBe(ownerUserId);
    expect(draft.brief).toMatchObject({ draft: true, label: "Draft run" });
    expect(draft.brief!.items.length).toBeGreaterThan(0);
    expect(draft.brief!.items.every((i) => i.destination === "brief" && !i.taskId && !i.suggestionId)).toBe(true);
    expect(await ctx.db.select().from(schema.tasks)).toHaveLength(beforeTasks.length);
    expect(await ctx.db.select().from(schema.productSuggestions)).toHaveLength(beforeSuggestions.length);
    expect(
      await ctx.db.select().from(schema.productAgentMemory).where(eq(schema.productAgentMemory.agentId, created.id)),
    ).toEqual([]);
    expect(await ctx.db.select().from(schema.deskDeliveries).where(eq(schema.deskDeliveries.runId, draft.id))).toEqual(
      [],
    );
    expect((await query("brief", { deskId: created.id, runId: draft.id }, sarah)).code).toBe("NOT_FOUND");
    expect((await query("runs", { deskId: created.id }, sarah)).data).toEqual([]);
    const active = await run(created.id);
    expect(active.draft).toBeNull();
    expect(active.brief!.items.length).toBeGreaterThan(0);
    expect(active.brief!.items[0]!.taskId).toBeTruthy();
  });
  it("runs without new findings after memory and board novelty and preserves board items after deletion", async () => {
    const created = await create();
    const first = await run(created.id);
    expect(first.brief!.items.length).toBeGreaterThan(0);
    const second = await run(created.id);
    expect(second.brief!.items).toEqual([]);
    expect(second.brief!.headline).toContain("Nothing new");
    expect(second.brief!.checked.length).toBeGreaterThan(0);
    const ids = first.brief!.items.flatMap((i) => (i.suggestionId ? [i.suggestionId] : []));
    expect(ids.length).toBeGreaterThan(0);
    const deleted = await call("delete", { deskId: created.id, expectedRevision: (await desk(created.id)).revision });
    expect(deleted.data.deleted).toBe(true);
    for (const id of ids)
      expect(
        await ctx.db.select().from(schema.productSuggestions).where(eq(schema.productSuggestions.id, id)),
      ).toHaveLength(1);
  });
  it("makes run-now and version changes idempotent and revision checked", async () => {
    const created = await create();
    const idempotencyKey = key();
    const input = { deskId: created.id, expectedRevision: 0, idempotencyKey };
    const first = await trpc(ctx.app, pawel, "mutation", "desks.run", input),
      retry = await trpc(ctx.app, pawel, "mutation", "desks.run", input);
    expect(retry.data).toEqual(first.data);
    expect(
      await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.agentId, created.id)),
    ).toHaveLength(1);
    expect((await call("run", { deskId: created.id, expectedRevision: 0 })).code).toBe("PRECONDITION_FAILED");
  });
});

describe("morning brief and personal budgets", () => {
  it("groups visible items by product and severity and advances only the caller's read cursor", async () => {
    const created = await create({ routing: { to: "brief", rules: [], maxItems: 5 } });
    const completed = await run(created.id);
    const morning = await query("morning", {});
    expect(morning.data.briefs.some((b: { runId: string }) => b.runId === completed.id)).toBe(true);
    const group = morning.data.groups.find((g: { projectId: string }) => g.projectId === projectId);
    expect(group).toBeTruthy();
    expect(group.items.map((i: { finding: { severity: string } }) => i.finding.severity)).toEqual(
      group.items.map((i: { finding: { severity: string } }) => i.finding.severity).sort(),
    );
    const marked = await call("readMorning", {
      through: morning.data.through,
      expectedRevision: morning.data.revision,
    });
    expect(marked.data.revision).toBe(morning.data.revision + 1);
    expect((await query("morning", {})).data.briefs).toEqual([]);
    expect(
      (await query("morning", {}, sarah)).data.briefs.some((b: { runId: string }) => b.runId === completed.id),
    ).toBe(true);
    expect(
      (await call("readMorning", { through: morning.data.through, expectedRevision: morning.data.revision })).code,
    ).toBe("PRECONDITION_FAILED");
  });
  it("attributes personal desk spend and held allocations to the owner and enforces member caps", async () => {
    const created = await call("create", { scope: "personal", name: "My digest", templateId: "overnight" });
    expect(created.code, created.message).toBeUndefined();
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: 0.1 })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerUserId)));
    // Existing seeded private spend may already exhaust the owner; a zero member limit is unambiguous.
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: 0 })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerUserId)));
    const stopped = await call("run", { deskId: created.data.id, expectedRevision: 0 });
    expect(stopped.data.status).toBe("stopped");
    expect(stopped.data.reservedUsd).toBe(0);
    await ctx.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: null })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, ownerUserId)));
    const completed = await run(created.data.id);
    expect(completed.brief!.headline).toContain("your agents");
    await ctx.db
      .update(schema.productAgentRuns)
      .set({ costUsd: 0.01 })
      .where(eq(schema.productAgentRuns.id, completed.id));
    const [spend] = await ctx.db
      .select()
      .from(schema.memberSpend)
      .where(eq(schema.memberSpend.productRunId, completed.id));
    expect(spend).toMatchObject({ ownerUserId, projectId: null, amount: 0.01 });
    expect(
      (await ctx.db.transaction((db) => monthlyBudgetRoom(db, { accountId, ownerUserId, projectId: null }))).remaining,
    ).toBe(Infinity);
  });
});

// Morning brief publication and attention have separate acknowledgement semantics.
describe("Morning brief actions", () => {
  it("publishes a brief-only project item once and guards revisions and read-only members", async () => {
    const created = await create({ routing: { to: "brief", rules: [], maxItems: 5 } });
    const completed = await run(created.id);
    const item = completed.brief!.items.find((candidate) => candidate.product.projectId)!;
    expect(item.destination).toBe("brief");
    const revision = (await desk(created.id)).revision;
    const input = {
      deskId: created.id,
      runId: completed.id,
      itemId: item.id,
      to: "tasks",
      expectedRevision: revision,
    };
    await ctx.db
      .update(schema.projectMembers)
      .set({ role: "viewer" })
      .where(and(eq(schema.projectMembers.projectId, projectId), eq(schema.projectMembers.userId, "user_sarah")));
    expect((await call("publishBriefItem", input, sarah)).status).toBe(404);
    expect((await call("publishBriefItem", { ...input, expectedRevision: revision - 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const payload = { ...input, idempotencyKey: key() };
    const first = await trpc(ctx.app, pawel, "mutation", "desks.publishBriefItem", payload);
    expect(first.status, first.message).toBe(200);
    expect(first.data.item.destination).toBe("tasks");
    expect((await trpc(ctx.app, pawel, "mutation", "desks.publishBriefItem", payload)).data.item.taskId).toBe(
      first.data.item.taskId,
    );
    const brief = (await query("brief", { deskId: created.id, runId: completed.id })).data;
    expect(brief.items.find((candidate: { id: string }) => candidate.id === item.id).taskId).toBe(
      first.data.item.taskId,
    );
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, first.data.item.taskId));
    expect(task!.extras).toMatchObject({ deskId: created.id, deskRunId: completed.id });
  });
  it("keeps unresolved urgent findings after Mark all read", async () => {
    const created = await create({ routing: { to: "brief", rules: [], maxItems: 5 } });
    const completed = await run(created.id);
    const brief = completed.brief!;
    brief.items[0]!.finding.severity = "p0";
    await ctx.db.update(schema.productAgentRuns).set({ brief }).where(eq(schema.productAgentRuns.id, completed.id));
    const morning = (await query("morning", {})).data;
    expect(morning.urgent.some((item: { id: string }) => item.id === brief.items[0]!.id)).toBe(true);
    await call("readMorning", { through: morning.through, expectedRevision: morning.revision });
    const after = (await query("morning", {})).data;
    expect(after.groups).toEqual([]);
    expect(after.urgent.some((item: { id: string }) => item.id === brief.items[0]!.id)).toBe(true);
  });
});
