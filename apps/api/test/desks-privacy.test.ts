import { schema } from "@veltic/db";
import { deskDefinition, productFinding, type DeskBrief, type DeskDefinition } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deskContracts } from "../../../packages/shared/src/contracts/desks.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, pawelId: string, sarahId: string, lumen: string, ferryman: string;
let templates: Array<{ id: string; definition: DeskDefinition }>;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  pawelId = account!.ownerUserId;
  const [person] = await ctx.db
    .select()
    .from(schema.user)
    .where(sql`${schema.user.email} like 'sarah%'`);
  sarahId = person!.id;
  const projects = await ctx.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId));
  lumen = projects.find((p) => p.key === "LUM")!.id;
  ferryman = projects.find((p) => p.key === "FRY")!.id;
  templates = (await trpc(ctx.app, pawel, "query", "desks.templates", {})).data;
});
afterAll(() => ctx?.stop());
const read = (name: string, input: object, session = pawel) => trpc(ctx.app, session, "query", `desks.${name}`, input);
const call = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `desks.${name}`, { ...input, idempotencyKey: key() });
async function create(scope: "personal" | "project" | "organization", session = pawel, projectId?: string) {
  const templateId = scope === "personal" ? "overnight" : "market";
  const definition = deskDefinition.parse({ ...templates.find((t) => t.id === templateId)!.definition, triggers: [] });
  const result = await call(
    "create",
    { scope, projectId, name: `Privacy ${scope} desk`, templateId, definition },
    session,
  );
  expect(result.status, result.message).toBe(200);
  return { ...result.data, definition } as {
    id: string;
    activeVersionId: string;
    projectId: string | null;
    revision: number;
    definition: DeskDefinition;
  };
}
const contractFor = (name: string) => Object.values(deskContracts).find((c) => c.name === `desks.${name}`)!;
async function viaV1(name: string, input: Record<string, unknown>, session: Session | null) {
  const contract = contractFor(name);
  const path = contract.path.replace(/:(\w+)/g, (_, field: string) => String(input[field]));
  const rest = Object.entries(input).filter(([field]) => !contract.path.includes(`:${field}`));
  if (contract.kind === "query")
    return v1(
      ctx.app,
      session,
      "GET",
      `/v1${path}${rest.length ? `?${new URLSearchParams(rest.map(([field, value]): [string, string] => [field, String(value)]))}` : ""}`,
    );
  return v1(ctx.app, session, "POST", `/v1${path}`, {
    body: Object.fromEntries(rest.filter(([field]) => field !== "expectedRevision" && field !== "idempotencyKey")),
    headers: {
      "idempotency-key": key(),
      ...("expectedRevision" in input ? { "if-match": String(input.expectedRevision) } : {}),
    },
  });
}
async function storedRun(desk: Awaited<ReturnType<typeof create>>, brief?: DeskBrief) {
  const [row] = await ctx.db
    .insert(schema.productAgentRuns)
    .values({
      ...(brief ? { id: brief.runId } : {}),
      accountId,
      projectId: desk.projectId,
      agentId: desk.id,
      versionId: desk.activeVersionId,
      scheduledFor: new Date(),
      settings: desk.definition.settings,
      status: "succeeded",
      completedAt: new Date(),
      summary: "Owner-only activity",
      inputs: [{ kind: "private_activity", key: "private", data: { message: "PRIVATE-OWNER-CONTENT" } }],
      brief,
    })
    .returning();
  return row!;
}

describe("desk privacy boundaries", () => {
  it("denies every personal resource operation to another project member, another account and an org owner", async () => {
    const mine = await create("personal");
    const hers = await create("personal", sarah);
    for (const [desk, forbidden] of [
      [mine, [sarah, olga]],
      [hers, [pawel, olga]],
    ] as const) {
      const run = await storedRun(desk);
      const [memory] = await ctx.db
        .insert(schema.productAgentMemory)
        .values({ accountId, projectId: null, agentId: desk.id, key: "private-note", value: "PRIVATE-OWNER-MEMORY" })
        .returning();
      const edit = { deskId: desk.id, expectedRevision: 0 };
      const version = { ...edit, versionId: desk.activeVersionId };
      const cases: Array<[string, Record<string, unknown>]> = [
        ["versions", { deskId: desk.id }],
        ["diffVersions", { deskId: desk.id, fromVersionId: desk.activeVersionId, toVersionId: desk.activeVersionId }],
        ["runs", { deskId: desk.id }],
        ["brief", { deskId: desk.id, runId: run.id }],
        ["memory", { deskId: desk.id }],
        ["scorecard", { deskId: desk.id }],
        ["update", { ...edit, definition: desk.definition }],
        ["draftRun", version],
        ["promote", version],
        ["rollback", version],
        ["pause", edit],
        ["resume", edit],
        ["run", edit],
        ["delete", edit],
        ["forget", { ...edit, memoryId: memory!.id }],
        ["deliveryRules", { ...edit, delivery: { severities: ["p1"], channelIds: [] } }],
      ];
      for (const [name, input] of cases) {
        const contract = contractFor(name);
        for (const session of forbidden) {
          const response = await trpc(ctx.app, session, contract.kind, contract.name, {
            ...input,
            ...(contract.kind === "mutation" ? { idempotencyKey: key() } : {}),
          });
          expect(response.code, `${name} over tRPC`).toBe("NOT_FOUND");
          expect((await viaV1(name, input, session)).status, `${name} over /v1`).toBe(404);
        }
      }
    }
    expect((await read("list", { scope: "personal" }, sarah)).data.map((desk: { id: string }) => desk.id)).toEqual([
      hers.id,
    ]);
    expect((await read("list", { scope: "personal" }, pawel)).data.map((desk: { id: string }) => desk.id)).toEqual([
      mine.id,
    ]);
    expect((await read("list", { scope: "personal" }, olga)).data).toEqual([]);
  });

  it("shares project runs and briefs with members and reserves management for project admins", async () => {
    const desk = await create("project", pawel, lumen);
    const run = await storedRun(desk);
    expect(
      (await read("list", { scope: "project", projectId: lumen }, sarah)).data.some(
        (row: { id: string }) => row.id === desk.id,
      ),
    ).toBe(true);
    expect((await read("runs", { deskId: desk.id }, sarah)).data.some((row: { id: string }) => row.id === run.id)).toBe(
      true,
    );
    expect((await read("runs", { deskId: desk.id }, olga)).code).toBe("NOT_FOUND");
    expect(
      (await call("create", { scope: "project", projectId: lumen, name: "Denied", templateId: "market" }, sarah)).code,
    ).toBe("NOT_FOUND");
    for (const name of ["pause", "resume", "run", "delete"])
      expect((await call(name, { deskId: desk.id, expectedRevision: 0 }, sarah)).code, name).toBe("NOT_FOUND");
    for (const name of ["versions", "memory", "scorecard"])
      expect((await read(name, { deskId: desk.id }, sarah)).status, name).toBe(200);
    expect((await read("list", { scope: "project", projectId: ferryman }, sarah)).code).toBe("NOT_FOUND");
    expect((await call("pause", { deskId: desk.id, expectedRevision: 0 })).data).toMatchObject({
      status: "paused",
      revision: 1,
    });
  });

  it("filters organization brief items, checked products, run inputs and morning groups on the server", async () => {
    const desk = await create("organization");
    expect((await call("create", { scope: "organization", name: "Denied", templateId: "market" }, sarah)).code).toBe(
      "NOT_FOUND",
    );
    const runId = randomUUID();
    const finding = (title: string) =>
      productFinding.parse({
        fingerprint: title,
        title,
        problem: title,
        evidence: [{ kind: "code", path: "README.md", note: title }],
        severity: "p1",
        confidence: 1,
        proposedChange: "Review",
        predictedMetric: "Resolved",
      });
    const items = [
      {
        id: randomUUID(),
        finding: finding("VISIBLE-LUMEN"),
        product: { projectId: lumen, name: "Lumen" },
        destination: "brief" as const,
        change: "new" as const,
      },
      {
        id: randomUUID(),
        finding: finding("PRIVATE-FERRYMAN"),
        product: { projectId: ferryman, name: "PRIVATE-FERRYMAN" },
        destination: "brief" as const,
        change: "new" as const,
      },
      {
        id: randomUUID(),
        finding: finding("VISIBLE-EXTERNAL"),
        product: { name: "External", url: "https://example.com" },
        destination: "brief" as const,
        change: "new" as const,
      },
    ];
    const brief: DeskBrief = {
      runId,
      deskId: desk.id,
      deskName: "Portfolio desk",
      versionId: desk.activeVersionId,
      draft: false,
      label: "Brief",
      headline: "PRIVATE-FERRYMAN portfolio headline",
      items,
      omitted: 17,
      checked: items.map((item) => ({
        projectId: item.product.projectId,
        product: item.product.name,
        summary: item.finding.title,
        sourcesCount: 1,
      })),
      costUsd: 0,
      sourcesCount: 3,
      createdAt: new Date().toISOString(),
    };
    await storedRun(desk, brief);
    await ctx.db
      .update(schema.productAgentRuns)
      .set({
        summary: brief.headline,
        inputs: [
          { kind: "published_code", key: "lumen", projectId: lumen, data: "VISIBLE-LUMEN" },
          { kind: "published_code", key: "ferryman", projectId: ferryman, data: "PRIVATE-FERRYMAN" },
          { kind: "fetched_page", key: "external", product: "External", data: "VISIBLE-EXTERNAL" },
        ],
      })
      .where(eq(schema.productAgentRuns.id, runId));
    const visible = await read("brief", { deskId: desk.id, runId }, sarah);
    expect(visible.data.items.map((item: { finding: { title: string } }) => item.finding.title)).toEqual([
      "VISIBLE-LUMEN",
      "VISIBLE-EXTERNAL",
    ]);
    expect(visible.data.sourcesCount).toBe(2);
    expect(visible.data.headline).toBe("2 new findings about External and Lumen.");
    expect(visible.data.omitted).toBe(0);
    for (const result of [visible, await read("runs", { deskId: desk.id }, sarah), await read("morning", {}, sarah)])
      expect(JSON.stringify(result.data)).not.toContain("PRIVATE-FERRYMAN");
    expect((await read("brief", { deskId: desk.id, runId })).data.items).toHaveLength(3);
    expect((await read("brief", { deskId: desk.id, runId }, olga)).code).toBe("NOT_FOUND");
    expect((await read("versions", { deskId: desk.id }, sarah)).code).toBe("NOT_FOUND");
  });

  it("hides draft runs and brief bodies from another project editor", async () => {
    for (const [editorId, editor, other] of [
      [pawelId, pawel, sarah],
      [sarahId, sarah, pawel],
    ] as const) {
      const desk = await create("project", pawel, lumen);
      const run = await storedRun(desk);
      await ctx.db
        .update(schema.productAgentRuns)
        .set({ draft: editorId })
        .where(eq(schema.productAgentRuns.id, run.id));
      expect((await read("runs", { deskId: desk.id }, other)).data).toEqual([]);
      expect((await read("brief", { deskId: desk.id, runId: run.id }, other)).code).toBe("NOT_FOUND");
      expect(JSON.stringify((await read("morning", {}, other)).data)).not.toContain("PRIVATE-OWNER-CONTENT");
      expect((await read("runs", { deskId: desk.id }, editor)).data).toHaveLength(1);
      for (const name of ["runs", "scorecard"]) {
        const result = await trpc(ctx.app, other, "query", `product.${name}`, { agentId: desk.id });
        expect(name === "runs" ? result.data : result.data.runs).toEqual([]);
        const own = await trpc(ctx.app, editor, "query", `product.${name}`, { agentId: desk.id });
        expect(name === "runs" ? own.data : own.data.runs).toHaveLength(1);
      }
      const shotId = randomUUID();
      await ctx.db.insert(schema.productShots).values({
        id: shotId,
        accountId,
        projectId: lumen,
        runId: run.id,
        path: "/",
        viewport: 390,
        mimeType: "image/svg+xml",
        data: "PRIVATE-DRAFT-SHOT",
      });
      expect((await trpc(ctx.app, other, "query", "product.shot", { shotId })).code).toBe("NOT_FOUND");
      expect((await v1(ctx.app, other, "GET", `/v1/product-shots/${shotId}`)).status).toBe(404);
      expect((await trpc(ctx.app, editor, "query", "product.shot", { shotId })).data.data).toBe("PRIVATE-DRAFT-SHOT");
      expect((await v1(ctx.app, editor, "GET", `/v1/product-shots/${shotId}`)).status).toBe(200);
    }
  });

  it("reauthorizes an idempotent result after personal ownership, project membership or org admin permission is revoked", async () => {
    const personal = await create("personal", sarah);
    const personalInput = { deskId: personal.id, expectedRevision: 0, idempotencyKey: key() };
    expect((await trpc(ctx.app, sarah, "mutation", "desks.pause", personalInput)).status).toBe(200);
    await ctx.db
      .update(schema.productAgents)
      .set({ ownerUserId: pawelId })
      .where(eq(schema.productAgents.id, personal.id));
    expect((await trpc(ctx.app, sarah, "mutation", "desks.pause", personalInput)).code).toBe("NOT_FOUND");
    const [project] = await ctx.db
      .insert(schema.projects)
      .values({ accountId, name: "Revoked", slug: `desk-revoked-${randomUUID()}`, key: "DRV" })
      .returning();
    await ctx.db
      .insert(schema.projectMembers)
      .values({ accountId, projectId: project!.id, userId: pawelId, role: "admin" });
    const projectDesk = await create("project", pawel, project!.id);
    const projectInput = { deskId: projectDesk.id, expectedRevision: 0, idempotencyKey: key() };
    expect((await trpc(ctx.app, pawel, "mutation", "desks.pause", projectInput)).status).toBe(200);
    await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, project!.id), eq(schema.projectMembers.userId, pawelId)));
    expect((await trpc(ctx.app, pawel, "mutation", "desks.pause", projectInput)).code).toBe("NOT_FOUND");
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    try {
      const orgDesk = await create("organization", sarah);
      const orgInput = { deskId: orgDesk.id, expectedRevision: 0, idempotencyKey: key() };
      expect((await trpc(ctx.app, sarah, "mutation", "desks.pause", orgInput)).status).toBe(200);
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: "member" })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
      expect((await trpc(ctx.app, sarah, "mutation", "desks.pause", orgInput)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: "member" })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, sarahId)));
    }
  });
});
