import { schema } from "@veltic/db";
import * as gateway from "@veltic/gateway";
import {
  deskDefinition,
  DESK_TEMPLATES,
  productFinding,
  type DeskDefinition,
  type ProductFinding,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { DeskRow } from "../src/domains/desks/access.ts";
import { executeDeskRun } from "../src/domains/desks/execution.ts";
import * as research from "../src/domains/product/research.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session;
let accountId: string, lumen: string, ferryman: string;
let synthesize: MockInstance<typeof research.runResearchDesk>;
const vector = (x: number, y = 0) => [x, y, ...Array<number>(766).fill(0)];
const near = vector(0.96, Math.sqrt(1 - 0.96 ** 2));
const vectors = new Map<string, number[]>();

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  const projects = await ctx.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId));
  lumen = projects.find((project) => project.key === "LUM")!.id;
  ferryman = projects.find((project) => project.key === "FRY")!.id;
});
beforeEach(() => {
  vectors.clear();
  synthesize = vi.spyOn(research, "runResearchDesk");
  vi.spyOn(gateway, "embed").mockImplementation(async (texts) =>
    texts.map((text) => vectors.get(text.split("\n")[0]!) ?? vector(1)),
  );
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => ctx?.stop());

const finding = (patch: Partial<ProductFinding> = {}) =>
  productFinding.parse({
    fingerprint: randomUUID(),
    title: "The narrow menu covers checkout",
    problem: "The expanded menu covers the checkout action at 390 pixels.",
    severity: "p2",
    confidence: 0.95,
    evidence: [{ kind: "url", url: "https://example.com/checkout", note: "Verified public checkout page." }],
    proposedChange: "Keep checkout visible while navigation is expanded.",
    predictedMetric: "More completed checkout attempts.",
    ...patch,
  });

async function create(scope: "project" | "organization" = "project", to: "brief" | "suggestions" = "suggestions") {
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "market")!.definition,
    triggers: [],
    tools: ["fetch"],
    sources: { urls: ["https://example.com/checkout"] },
    coverage: { projectIds: scope === "organization" ? [lumen, ferryman] : [lumen] },
    routing: { to, rules: [], maxItems: 5 },
  });
  const created = await trpc(ctx.app, pawel, "mutation", "desks.create", {
    scope,
    ...(scope === "project" ? { projectId: lumen } : {}),
    name: `Publication memory ${randomUUID().slice(0, 8)}`,
    templateId: "market",
    definition,
    idempotencyKey: key(),
  });
  expect(created.status, created.message).toBe(200);
  const [desk] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, created.data.id));
  return { desk: desk!, definition };
}

async function run(
  fixture: { desk: DeskRow; definition: DeskDefinition },
  findings: ProductFinding[],
  known: ProductFinding[] = [],
) {
  synthesize.mockImplementation(async (input) => {
    for (const previous of known) input.onKnownFinding?.(previous);
    return { findings, inputs: [], summary: `${findings.length} verified findings.`, costUsd: 0 };
  });
  const [queued] = await ctx.db
    .insert(schema.productAgentRuns)
    .values({
      accountId,
      agentId: fixture.desk.id,
      projectId: fixture.desk.projectId,
      versionId: fixture.desk.activeVersionId,
      scheduledFor: new Date(),
      settings: fixture.definition.settings,
      reservedUsd: 0.2,
    })
    .returning();
  await executeDeskRun(ctx.db, fixture.desk, queued!, fixture.definition);
  const [stored] = await ctx.db
    .select()
    .from(schema.productAgentRuns)
    .where(eq(schema.productAgentRuns.id, queued!.id));
  expect(stored!.status, stored!.summary).toBe("succeeded");
  return stored!;
}
const memories = (deskId: string) =>
  ctx.db.select().from(schema.deskMemory).where(eq(schema.deskMemory.deskId, deskId));
const suggestions = (deskId: string) =>
  ctx.db.select().from(schema.productSuggestions).where(eq(schema.productSuggestions.agentId, deskId));

async function addMemory(desk: DeskRow, projectId: string, title: string) {
  await ctx.db.insert(schema.deskMemory).values({
    accountId,
    deskId: desk.id,
    scope: desk.scope,
    ownerUserId: desk.ownerUserId,
    projectId,
    productKey: projectId,
    title,
    summary: "A previously reported issue remains open.",
    fingerprint: randomUUID(),
    embedding: vector(1),
    severity: "p2",
  });
}

describe("Desk memory at finding publication", () => {
  it.each(["dismissed", "reported"] as const)(
    "suppresses a similar %s item in the run and retains its identity",
    async (kind) => {
      const fixture = await create();
      const initial = await run(fixture, [finding()]);
      const [before] = await memories(fixture.desk.id);
      if (kind === "dismissed")
        await ctx.db.update(schema.deskMemory).set({ kind }).where(eq(schema.deskMemory.id, before!.id));
      const repeated = finding({
        title: "Checkout disappears behind navigation",
        severity: kind === "dismissed" ? "p1" : "p2",
      });
      vectors.set(repeated.title, near);
      const result = await run(fixture, [repeated]);
      expect(result.brief).toMatchObject({ items: [], newCount: 0, stillOpenCount: kind === "reported" ? 1 : 0 });
      const rows = await memories(fixture.desk.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: before!.id,
        fingerprint: before!.fingerprint,
        kind,
        timesSeen: 2,
        firstSeen: before!.firstSeen,
      });
      expect(rows[0]!.lastSeen.getTime()).toBeGreaterThanOrEqual(before!.lastSeen.getTime());
      expect(await suggestions(fixture.desk.id)).toHaveLength(1);
      expect(initial.brief!.items).toHaveLength(1);
      const exact = initial.brief!.items[0]!.finding;
      const exactRepeat = await run(fixture, [], kind === "reported" ? [exact, exact] : []);
      expect(exactRepeat.brief).toMatchObject({ items: [], newCount: 0, stillOpenCount: kind === "reported" ? 1 : 0 });
      expect((await memories(fixture.desk.id))[0]).toMatchObject({
        id: before!.id,
        timesSeen: kind === "reported" ? 3 : 2,
      });
    },
  );

  it("posts a severity increase through the same suggestion and memory identity", async () => {
    const fixture = await create();
    const initial = await run(fixture, [finding()]);
    const [before] = await memories(fixture.desk.id);
    const raised = finding({ title: "Checkout disappears behind navigation", severity: "p1" });
    vectors.set(raised.title, near);
    const result = await run(fixture, [raised]);
    expect(result.brief!.items).toHaveLength(1);
    expect(result.brief!.items[0]).toMatchObject({
      change: "updated",
      changeReason: "severity raised",
      suggestionId: initial.brief!.items[0]!.suggestionId,
      finding: { severity: "p1", fingerprint: before!.fingerprint },
    });
    const rows = await memories(fixture.desk.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: before!.id,
      fingerprint: before!.fingerprint,
      firstSeen: before!.firstSeen,
      severity: "p1",
      timesSeen: 2,
      suggestionId: before!.suggestionId,
    });
    const posted = await suggestions(fixture.desk.id);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ id: before!.suggestionId, severity: "p1", title: raised.title });
  });

  it("posts a verified exact recurrence after resolution through the cheap novelty filter", async () => {
    const fixture = await create();
    const initial = await run(fixture, [finding()]);
    const [before] = await memories(fixture.desk.id);
    await ctx.db.update(schema.deskMemory).set({ kind: "resolved" }).where(eq(schema.deskMemory.id, before!.id));
    const exact = initial.brief!.items[0]!.finding;
    const result = await run(fixture, [], [exact]);
    expect(result.brief).toMatchObject({ newCount: 1, stillOpenCount: 0 });
    expect(result.brief!.items[0]).toMatchObject({
      finding: { fingerprint: exact.fingerprint },
      change: "updated",
      changeReason: "observed again after resolution",
      suggestionId: before!.suggestionId,
    });
    expect((await memories(fixture.desk.id))[0]).toMatchObject({
      id: before!.id,
      kind: "reported",
      timesSeen: 2,
      firstSeen: before!.firstSeen,
    });
    expect(await suggestions(fixture.desk.id)).toHaveLength(1);
  });

  it("posts an unrelated finding once when the same run contains two semantic duplicates", async () => {
    const fixture = await create();
    await run(fixture, [finding()]);
    const unrelated = finding({
      title: "Billing CSV files omit column headings",
      problem: "The downloaded billing CSV has no column headings.",
    });
    const duplicate = finding({
      title: "Exported billing CSV columns need headings",
      problem: "CSV billing exports do not explain their columns.",
    });
    vectors.set(unrelated.title, vector(0, 1));
    vectors.set(duplicate.title, vector(0, 1));
    const result = await run(fixture, [unrelated, duplicate]);
    expect(result.brief).toMatchObject({ newCount: 1, stillOpenCount: 1 });
    expect(result.brief!.items).toHaveLength(1);
    expect([unrelated.title, duplicate.title]).toContain(result.brief!.items[0]!.finding.title);
    expect(await suggestions(fixture.desk.id)).toHaveLength(2);
    expect(await memories(fixture.desk.id)).toHaveLength(2);
  });

  it("filters organization brief counts to the caller's projects over tRPC", async () => {
    const fixture = await create("organization", "brief");
    await addMemory(fixture.desk, lumen, "Visible older issue");
    await addMemory(fixture.desk, ferryman, "Hidden older issue one");
    await addMemory(fixture.desk, ferryman, "Hidden older issue two");
    const newFinding = finding({ title: "An unrelated new billing finding" });
    vectors.set(newFinding.title, vector(0, 1));
    const stored = await run(fixture, [newFinding]);
    expect(stored.brief).toMatchObject({ newCount: 2, stillOpenCount: 3 });
    const read = await trpc(ctx.app, sarah, "query", "desks.brief", { deskId: fixture.desk.id, runId: stored.id });
    expect(read.status, read.message).toBe(200);
    expect(read.data).toMatchObject({ newCount: 1, stillOpenCount: 1 });
    expect(read.data.items).toHaveLength(1);
    expect(read.data.items[0].product.projectId).toBe(lumen);
    expect(JSON.stringify(read.data)).not.toContain(ferryman);
    expect(JSON.stringify(read.data)).not.toContain("Hidden older issue");
    const visibleMemories = await ctx.db
      .select()
      .from(schema.deskMemory)
      .where(and(eq(schema.deskMemory.deskId, fixture.desk.id), eq(schema.deskMemory.projectId, lumen)));
    expect(visibleMemories).toHaveLength(2);
  });
});
