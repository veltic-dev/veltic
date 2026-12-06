import { runDueJobs, schema } from "@veltic/db";
import {
  deskDefinition,
  DESK_TEMPLATES,
  productFinding,
  type DeskBriefItem,
  type ProductFinding,
} from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DeskRow } from "../src/domains/desks/access.ts";
import {
  cosine,
  deskMemories,
  matchMemory,
  MEMORY_SIMILARITY,
  noteMemorySeen,
  storeFindingMemory,
  type MemoryFinding,
} from "../src/domains/desks/memory.ts";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, ownerId: string, lumen: string, ferryman: string;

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
  const projects = await ctx.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId));
  lumen = projects.find((project) => project.key === "LUM")!.id;
  ferryman = projects.find((project) => project.key === "FRY")!.id;
});
afterAll(() => ctx?.stop());

const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `desks.${name}`, { ...input, idempotencyKey: key() });
const memory = (deskId: string, session: Session | null = pawel) =>
  trpc(ctx.app, session, "query", "desks.memory", { deskId });

async function create(scope: "project" | "personal" = "project", session = pawel, projectId = lumen) {
  const templateId = scope === "personal" ? "overnight" : "market";
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === templateId)!.definition,
    triggers: [],
    ...(scope === "project"
      ? {
          tools: ["fetch", "code_read", "board_read"],
          sources: { urls: ["https://example.com/research"] },
          coverage: { projectIds: [projectId] },
        }
      : {}),
    routing: { to: "brief", rules: [], maxItems: 5 },
  });
  const created = await call(
    "create",
    {
      scope,
      ...(scope === "project" ? { projectId } : {}),
      name: "Memory fixture",
      templateId,
      definition,
    },
    session,
  );
  expect(created.status, created.message).toBe(200);
  const [desk] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, created.data.id));
  return desk!;
}

const embedding = (x: number, y = 0) => [x, y, ...Array<number>(766).fill(0)];
const near = embedding(0.96, Math.sqrt(1 - 0.96 ** 2));
const fixtureFinding = (patch: Partial<ProductFinding> = {}) =>
  productFinding.parse({
    fingerprint: randomUUID(),
    title: "Mobile navigation hides the checkout button",
    problem: "The open menu covers checkout on the 390 pixel viewport.",
    severity: "p2",
    confidence: 0.95,
    evidence: [{ kind: "code", path: "src/navigation.tsx", note: "The menu overlays the footer." }],
    proposedChange: "Keep checkout visible when navigation is open.",
    predictedMetric: "More completed checkouts.",
    ...patch,
  });
function entry(desk: DeskRow, finding = fixtureFinding(), vector = embedding(1)): MemoryFinding {
  return {
    product: desk.projectId ? { projectId: desk.projectId, name: "Fixture product" } : { name: "Private activity" },
    finding,
    embedding: vector,
  };
}
const briefItem = (candidate: MemoryFinding): DeskBriefItem => ({
  id: randomUUID(),
  product: candidate.product,
  finding: candidate.finding,
  destination: "brief",
  change: "new",
});
async function remember(
  desk: DeskRow,
  candidate = entry(desk),
  kind: "reported" | "dismissed" | "resolved" = "reported",
) {
  await storeFindingMemory(ctx.db, desk, candidate, briefItem(candidate));
  const stored = (await deskMemories(ctx.db, desk)).find((row) => row.fingerprint === candidate.finding.fingerprint)!;
  if (kind !== "reported")
    await ctx.db.update(schema.deskMemory).set({ kind }).where(eq(schema.deskMemory.id, stored!.id));
  return (await deskMemories(ctx.db, desk)).find((row) => row.id === stored.id)!;
}

describe("Desk semantic finding memory", () => {
  it("drops a semantically similar dismissed finding even when its severity increases", async () => {
    const desk = await create();
    const stored = await remember(desk, entry(desk), "dismissed");
    const candidate = fixtureFinding({ title: "Checkout is obscured by the small-screen menu", severity: "p1" });
    expect(cosine(near, stored.embedding)).toBeCloseTo(0.96, 6);
    expect(matchMemory(candidate, near, [stored])).toMatchObject({ match: { id: stored.id }, post: false });
    expect(await deskMemories(ctx.db, desk)).toHaveLength(1);
  });

  it("updates a reported match's recency and count without posting another memory", async () => {
    const desk = await create();
    const stored = await remember(desk);
    const candidate = fixtureFinding({ title: "Checkout is obscured by the small-screen menu" });
    const decision = matchMemory(candidate, near, [stored]);
    expect(decision).toMatchObject({ post: false, severityRaised: false, match: { id: stored.id } });
    const seen = new Date(stored.lastSeen.getTime() + 60_000);
    await noteMemorySeen(ctx.db, decision.match!, seen);
    const rows = await deskMemories(ctx.db, desk);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: stored.id, timesSeen: 2, lastSeen: seen, firstSeen: stored.firstSeen });
  });

  it("posts a material severity increase and retains the existing memory identity", async () => {
    const desk = await create();
    const stored = await remember(desk);
    const candidate = entry(
      desk,
      fixtureFinding({ title: "Checkout is obscured by the small-screen menu", severity: "p1" }),
      near,
    );
    const decision = matchMemory(candidate.finding, near, [stored]);
    expect(decision).toMatchObject({ post: true, severityRaised: true });
    await storeFindingMemory(ctx.db, desk, candidate, briefItem(candidate), decision.match);
    const rows = await deskMemories(ctx.db, desk);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: stored.id,
      firstSeen: stored.firstSeen,
      timesSeen: 2,
      severity: "p1",
      title: candidate.finding.title,
    });
  });

  it("posts unrelated findings and calibrates pairs on both sides of the similarity threshold", async () => {
    const desk = await create();
    const stored = await remember(desk);
    const finding = fixtureFinding({
      title: "The newsletter consent box needs a label",
      problem: "The signup form has an unnamed checkbox.",
    });
    const below = embedding(0.879, Math.sqrt(1 - 0.879 ** 2));
    const above = embedding(0.881, Math.sqrt(1 - 0.881 ** 2));
    expect(cosine(below, stored.embedding)).toBeLessThan(MEMORY_SIMILARITY);
    expect(matchMemory(finding, below, [stored]).post).toBe(true);
    expect(matchMemory(finding, above, [stored]).post).toBe(false);
    const candidate = entry(desk, finding, embedding(0, 1));
    expect(matchMemory(finding, candidate.embedding, [stored])).toMatchObject({ post: true, severityRaised: false });
    await storeFindingMemory(ctx.db, desk, candidate, briefItem(candidate));
    expect(await deskMemories(ctx.db, desk)).toHaveLength(2);
  });

  it("checks exact fingerprints and normalized titles before vector similarity", async () => {
    const desk = await create();
    const stored = await remember(desk);
    expect(
      matchMemory(fixtureFinding({ fingerprint: stored.fingerprint, title: "Different title" }), embedding(0, 1), [
        stored,
      ]).post,
    ).toBe(false);
    expect(matchMemory(fixtureFinding({ title: `  ${stored.title.toUpperCase()}  ` }), [], [stored]).post).toBe(false);
  });

  it("persists real mock-run findings once and exposes only new items in the following brief", async () => {
    const [project] = await ctx.db
      .insert(schema.projects)
      .values({
        accountId,
        name: "Memory run fixture",
        slug: `memory-${randomUUID()}`,
        key: `M${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning();
    await ctx.db
      .insert(schema.projectMembers)
      .values({ accountId, projectId: project!.id, userId: ownerId, role: "admin" });
    const desk = await create("project", pawel, project!.id);
    async function run() {
      const [current] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, desk.id));
      const queued = await call("run", { deskId: desk.id, expectedRevision: current!.revision });
      expect(queued.status, queued.message).toBe(200);
      await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 2000));
      const [stored] = await ctx.db
        .select()
        .from(schema.productAgentRuns)
        .where(eq(schema.productAgentRuns.id, queued.data.id));
      expect(stored!.status, stored!.summary).toBe("succeeded");
      return stored!;
    }
    const first = await run();
    expect(first.brief!.items.length).toBeGreaterThan(0);
    const reported = await deskMemories(ctx.db, desk);
    expect(reported).toHaveLength(first.brief!.items.length);
    expect(reported.every((row) => row.embedding.length === 768 && row.timesSeen === 1)).toBe(true);
    const open = await remember(desk, entry(desk, fixtureFinding({ title: "An older finding still needs attention" })));
    await remember(desk, entry(desk, fixtureFinding({ title: "An intentionally dismissed finding" })), "dismissed");
    await remember(
      desk,
      entry(desk, fixtureFinding({ title: "A finding that has already been resolved" })),
      "resolved",
    );
    const second = await run();
    expect(second.brief).toMatchObject({ items: [], newCount: 0, stillOpenCount: reported.length + 1 });
    const morning = await trpc(ctx.app, pawel, "query", "desks.morning", {});
    expect(morning.status, morning.message).toBe(200);
    expect(morning.data.deskCounts).toContainEqual({
      deskId: desk.id,
      deskName: desk.name,
      newCount: first.brief!.items.length,
      stillOpenCount: 1,
    });
    const listed = morning.data.groups
      .flatMap((group: { items: Array<{ deskId: string; finding: ProductFinding }> }) => group.items)
      .filter((item: { deskId: string }) => item.deskId === desk.id);
    expect(listed.map((item: { finding: ProductFinding }) => item.finding.fingerprint).sort()).toEqual(
      first.brief!.items.map((item) => item.finding.fingerprint).sort(),
    );
    expect(listed.some((item: { finding: ProductFinding }) => item.finding.fingerprint === open.fingerprint)).toBe(
      false,
    );
  });

  it("updates linked memory when a suggestion is dismissed or a task is resolved and reopened", async () => {
    const desk = await create();
    const candidate = entry(desk);
    const { fingerprint, title, problem, evidence, severity, confidence, proposedChange, predictedMetric } =
      candidate.finding;
    const [suggestion] = await ctx.db
      .insert(schema.productSuggestions)
      .values({
        accountId,
        projectId: desk.projectId!,
        agentId: desk.id,
        fingerprint,
        title,
        problem,
        evidence,
        severity,
        confidence,
        proposedChange,
        predictedMetric,
      })
      .returning();
    await storeFindingMemory(ctx.db, desk, candidate, { ...briefItem(candidate), suggestionId: suggestion!.id });
    const rejected = await trpc(ctx.app, pawel, "mutation", "product.reject", {
      suggestionId: suggestion!.id,
      expectedRevision: 0,
      reason: "This behavior is intentional.",
      idempotencyKey: key(),
    });
    expect(rejected.status, rejected.message).toBe(200);
    expect((await deskMemories(ctx.db, desk)).find((row) => row.suggestionId === suggestion!.id)?.kind).toBe(
      "dismissed",
    );

    const created = await trpc(ctx.app, pawel, "mutation", "board.createTask", {
      projectId: desk.projectId,
      title: "Resolve the remembered issue",
      repos: [],
      idempotencyKey: key(),
    });
    expect(created.status, created.message).toBe(200);
    const taskEntry = entry(desk, fixtureFinding({ title: "A separate task finding" }));
    await storeFindingMemory(ctx.db, desk, taskEntry, { ...briefItem(taskEntry), taskId: created.data.id });
    const done = await trpc(ctx.app, pawel, "mutation", "board.moveTask", {
      taskId: created.data.id,
      to: "done",
      expectedRevision: created.data.revision,
      idempotencyKey: key(),
    });
    expect(done.status, done.message).toBe(200);
    expect((await deskMemories(ctx.db, desk)).find((row) => row.taskId === created.data.id)?.kind).toBe("resolved");
    const reopened = await trpc(ctx.app, pawel, "mutation", "board.moveTask", {
      taskId: created.data.id,
      to: "todo",
      expectedRevision: done.data.revision,
      idempotencyKey: key(),
    });
    expect(reopened.status, reopened.message).toBe(200);
    expect((await deskMemories(ctx.db, desk)).find((row) => row.taskId === created.data.id)?.kind).toBe("reported");
  });
});

describe("Desk memory access", () => {
  it("keeps a personal Desk's memory private from an organization owner and other accounts", async () => {
    const desk = await create("personal", sarah);
    const stored = await remember(desk);
    await ctx.db.insert(schema.deskMemory).values({
      accountId,
      deskId: desk.id,
      scope: "personal",
      ownerUserId: ownerId,
      productKey: "foreign-owner",
      title: "Another owner's memory",
      summary: "Private",
      fingerprint: randomUUID(),
      severity: "p2",
      embedding: embedding(1),
    });
    const own = await memory(desk.id, sarah);
    expect(own.status, own.message).toBe(200);
    expect(own.data).toEqual([
      expect.objectContaining({
        id: stored.id,
        value: expect.objectContaining({ title: stored.title, kind: "reported" }),
      }),
    ]);
    expect(JSON.stringify(own.data)).not.toContain("embedding");
    expect(JSON.stringify(own.data)).not.toContain("Another owner's memory");
    for (const session of [pawel, olga]) expect((await memory(desk.id, session)).code).toBe("NOT_FOUND");
    expect((await memory(desk.id, null)).code).toBe("UNAUTHORIZED");
  });

  it("shares project memory only with project members and rechecks membership on every read", async () => {
    const [project] = await ctx.db
      .insert(schema.projects)
      .values({
        accountId,
        name: "Memory privacy fixture",
        slug: `memory-access-${randomUUID()}`,
        key: `P${randomUUID().slice(0, 6).toUpperCase()}`,
      })
      .returning();
    await ctx.db.insert(schema.projectMembers).values([
      { accountId, projectId: project!.id, userId: ownerId, role: "admin" },
      { accountId, projectId: project!.id, userId: "user_sarah", role: "member" },
    ]);
    const desk = await create("project", pawel, project!.id);
    const stored = await remember(desk);
    const member = await memory(desk.id, sarah);
    expect(member.status, member.message).toBe(200);
    expect(member.data.some((row: { id: string }) => row.id === stored.id)).toBe(true);
    expect((await memory(desk.id, olga)).code).toBe("NOT_FOUND");
    const privateProject = await create("project", pawel, ferryman);
    await remember(privateProject);
    expect((await memory(privateProject.id, sarah)).code).toBe("NOT_FOUND");
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, project!.id), eq(schema.projectMembers.userId, "user_sarah")));
    expect((await memory(desk.id, sarah)).code).toBe("NOT_FOUND");
  });
});
