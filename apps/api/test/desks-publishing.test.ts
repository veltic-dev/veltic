import { schema } from "@veltic/db";
import { DESK_TEMPLATES, deskDefinition, productFinding, type DeskBrief, type DeskDefinition } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextCadence } from "../src/domains/product/jobs.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>, pawel: Session, sarah: Session, olga: Session;
let accountId: string, lumen: string, ferryman: string;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  accountId = account!.id;
  const projects = await ctx.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId));
  lumen = projects.find((project) => project.key === "LUM")!.id;
  ferryman = projects.find((project) => project.key === "FRY")!.id;
});
afterAll(() => ctx?.stop());
const read = (name: string, input: object, session = pawel) => trpc(ctx.app, session, "query", `desks.${name}`, input);
const write = (name: string, input: object, session = pawel) =>
  trpc(ctx.app, session, "mutation", `desks.${name}`, { idempotencyKey: key(), ...input });

async function create(scope: "project" | "personal" | "organization" = "project", patch: Partial<DeskDefinition> = {}) {
  const definition = deskDefinition.parse({
    ...DESK_TEMPLATES.find((template) => template.id === "custom")!.definition,
    instructions: "Watch the published product for useful changes.",
    coverage: { projectIds: scope === "organization" ? [lumen, ferryman] : [lumen] },
    routing: { to: "brief" },
    ...patch,
  });
  const result = await write("create", {
    scope,
    ...(scope === "project" ? { projectId: lumen } : {}),
    name: `Publishing desk ${randomUUID().slice(0, 8)}`,
    templateId: "custom",
    definition,
  });
  expect(result.status, result.message).toBe(200);
  return { ...result.data, definition } as {
    id: string;
    activeVersionId: string;
    projectId: string | null;
    definition: DeskDefinition;
  };
}
function item(projectId: string | null = lumen, name = "Lumen") {
  const title = `A useful finding ${randomUUID().slice(0, 8)}`;
  return {
    id: randomUUID(),
    finding: productFinding.parse({
      fingerprint: title,
      title,
      problem: "People cannot finish this published flow.",
      evidence: [{ kind: "url", url: "https://example.com", note: "Verified published page" }],
      severity: "p0",
      confidence: 1,
      proposedChange: "Make the final action clear.",
      predictedMetric: "More finished flows",
    }),
    product: projectId ? { projectId, name } : { name, url: "https://example.com" },
    destination: "brief" as const,
    change: "new" as const,
  };
}
async function seedBrief(
  desk: Awaited<ReturnType<typeof create>>,
  items: DeskBrief["items"] = [item()],
  draft: string | null = null,
) {
  const runId = randomUUID();
  const brief: DeskBrief = {
    runId,
    deskId: desk.id,
    deskName: "Publishing desk",
    versionId: desk.activeVersionId,
    draft: Boolean(draft),
    label: draft ? "Draft run" : "Brief",
    headline: "A portfolio headline.",
    items,
    omitted: 0,
    checked: items.map((entry) => ({
      projectId: entry.product.projectId,
      product: entry.product.name,
      summary: "One page checked.",
      sourcesCount: 1,
    })),
    costUsd: 0.42,
    sourcesCount: items.length,
    createdAt: new Date().toISOString(),
  };
  await ctx.db.insert(schema.productAgentRuns).values({
    id: runId,
    accountId,
    projectId: desk.projectId,
    agentId: desk.id,
    versionId: desk.activeVersionId,
    draft,
    settings: desk.definition.settings,
    scheduledFor: new Date(),
    status: "succeeded",
    completedAt: new Date(),
    brief,
    costUsd: 0.42,
  });
  return brief;
}

describe("publishing a brief finding", () => {
  it("preserves the original update reason when manually publishing through an existing suggestion", async () => {
    for (const to of ["tasks", "suggestions"] as const) {
      const desk = await create();
      const updated = { ...item(), change: "updated" as const, changeReason: "severity raised" };
      await ctx.db.insert(schema.productSuggestions).values({
        ...updated.finding,
        accountId,
        projectId: lumen,
        agentId: desk.id,
        checkDate: null,
      });
      const brief = await seedBrief(desk, [updated]);
      const published = await write("publishBriefItem", {
        deskId: desk.id,
        runId: brief.runId,
        itemId: updated.id,
        to,
        expectedRevision: 0,
      });
      expect(published.status, published.message).toBe(200);
      expect(published.data.item).toMatchObject({
        change: "updated",
        changeReason: "severity raised",
        destination: to,
      });
      const stored = await read("brief", { deskId: desk.id, runId: brief.runId });
      expect(stored.data.items[0]).toMatchObject({ change: "updated", changeReason: "severity raised" });
    }
  });

  it("lets a project member add to the board once, preserves attribution and rejects stale requests", async () => {
    const desk = await create();
    const brief = await seedBrief(desk);
    const input = {
      deskId: desk.id,
      runId: brief.runId,
      itemId: brief.items[0]!.id,
      to: "tasks",
      expectedRevision: 0,
      idempotencyKey: key(),
    };
    const result = await write("publishBriefItem", input, sarah);
    expect(result.status, result.message).toBe(200);
    expect(result.data).toMatchObject({ revision: 1, item: { id: input.itemId, destination: "tasks" } });
    expect((await write("publishBriefItem", input, sarah)).data).toEqual(result.data);
    expect((await write("publishBriefItem", { ...input, idempotencyKey: key() }, sarah)).code).toBe(
      "PRECONDITION_FAILED",
    );
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, result.data.item.taskId));
    expect(task!.extras).toMatchObject({
      deskId: desk.id,
      deskRunId: brief.runId,
      deskName: expect.any(String),
      severity: "p0",
    });
    expect((await read("brief", { deskId: desk.id, runId: brief.runId }, sarah)).data.items[0].taskId).toBe(task!.id);
    const [membership] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "viewer" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")))
      .returning();
    try {
      expect((await write("publishBriefItem", input, sarah)).code).toBe("NOT_FOUND");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: membership!.role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    }
  });

  it("suggests an item on /v1 and retains the desk origin when it is accepted", async () => {
    const desk = await create("organization");
    const brief = await seedBrief(desk);
    const entry = brief.items[0]!;
    const result = await v1(
      ctx.app,
      sarah,
      "POST",
      `/v1/desks/${desk.id}/briefs/${brief.runId}/items/${entry.id}/publish`,
      {
        body: { to: "suggestions" },
        headers: { "idempotency-key": key(), "if-match": "0" },
      },
    );
    expect(result.status).toBe(200);
    const suggestionId = result.body.item.suggestionId;
    const suggestions = await trpc(ctx.app, sarah, "query", "product.suggestions", { projectId: lumen });
    expect(suggestions.data.find((suggestion: { id: string }) => suggestion.id === suggestionId)).toMatchObject({
      deskScope: "organization",
      deskRunId: brief.runId,
      deskOrganizationName: "Larkspur",
    });
    const accepted = await trpc(ctx.app, sarah, "mutation", "product.accept", {
      suggestionId,
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(accepted.status, accepted.message).toBe(200);
    const [task] = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.id, accepted.data.taskId));
    expect(task!.extras).toMatchObject({ deskId: desk.id, deskRunId: brief.runId, severity: "p0" });
  });

  it("denies another account, hidden projects, drafts, external products and private activity", async () => {
    const desk = await create("organization");
    const hidden = item(ferryman, "Ferryman");
    const external = item(null, "External");
    const brief = await seedBrief(desk, [hidden, external]);
    const request = (itemId: string) => ({
      deskId: desk.id,
      runId: brief.runId,
      itemId,
      to: "tasks",
      expectedRevision: 0,
    });
    expect((await write("publishBriefItem", request(hidden.id), sarah)).code).toBe("NOT_FOUND");
    expect((await write("publishBriefItem", request(hidden.id), olga)).code).toBe("NOT_FOUND");
    expect((await write("publishBriefItem", request(external.id))).code).toBe("NOT_FOUND");
    const projectDesk = await create();
    const draft = await seedBrief(projectDesk, [item()], "user_pawel");
    expect(
      (
        await write("publishBriefItem", {
          deskId: projectDesk.id,
          runId: draft.runId,
          itemId: draft.items[0]!.id,
          to: "tasks",
          expectedRevision: 0,
        })
      ).code,
    ).toBe("NOT_FOUND");
    const personal = await create("personal", { tools: ["private_activity"] });
    const privateBrief = await seedBrief(personal);
    expect(
      (
        await write("publishBriefItem", {
          deskId: personal.id,
          runId: privateBrief.runId,
          itemId: privateBrief.items[0]!.id,
          to: "tasks",
          expectedRevision: 0,
        })
      ).code,
    ).toBe("BAD_REQUEST");
  });
});

describe("desk presentation and definitions", () => {
  it("filters organization managers' list and History counts without hiding their configuration or aggregate spend", async () => {
    const desk = await create("organization");
    const visibleItem = item(lumen, "Lumen");
    const hiddenItem = item(ferryman, "PRIVATE-FERRYMAN");
    const brief = await seedBrief(desk, [visibleItem, hiddenItem]);
    const published = await write("publishBriefItem", {
      deskId: desk.id,
      runId: brief.runId,
      itemId: hiddenItem.id,
      to: "tasks",
      expectedRevision: 0,
    });
    expect(published.status, published.message).toBe(200);
    const shipped = await trpc(ctx.app, pawel, "mutation", "board.moveTask", {
      taskId: published.data.item.taskId,
      to: "done",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(shipped.status, shipped.message).toBe(200);
    const [membership] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    try {
      const listed = await read("list", { scope: "organization" }, sarah);
      const visible = listed.data.find((candidate: { id: string }) => candidate.id === desk.id);
      expect(visible).toMatchObject({
        canManage: true,
        findings: 1,
        used: 0,
        definition: { instructions: desk.definition.instructions },
        stats: {
          findings: 1,
          used: 0,
          shipped: 0,
          costPerUsed: null,
          spentUsd: 0.42,
          monthlyCap: desk.definition.settings.monthlyCap,
        },
      });
      expect(visible.coverage.projectIds).toContain(ferryman);
      const history = await read("versions", { deskId: desk.id }, sarah);
      expect(history.data[0]).toMatchObject({ findingCount: 1, usedCount: 0 });
      const ownerList = await read("list", { scope: "organization" });
      expect(ownerList.data.find((candidate: { id: string }) => candidate.id === desk.id).stats).toMatchObject({
        findings: 2,
        used: 1,
        shipped: 1,
        costPerUsed: 0.42,
      });
      const ownerHistory = await read("versions", { deskId: desk.id });
      expect(ownerHistory.data[0]).toMatchObject({ findingCount: 2, usedCount: 1 });
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: membership!.role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    }
  });

  it("projects draft destinations from the pinned version after the active routing changes", async () => {
    const desk = await create();
    const draftDefinition = deskDefinition.parse({
      ...desk.definition,
      routing: {
        to: "suggestions",
        rules: [{ when: { severityAtLeast: "p1" }, to: "tasks" }],
        maxItems: 5,
      },
    });
    const draftVersion = await write("update", {
      deskId: desk.id,
      expectedRevision: 0,
      definition: draftDefinition,
      promote: false,
    });
    expect(draftVersion.status, draftVersion.message).toBe(200);
    const urgent = item();
    const medium = { ...item(), finding: { ...item().finding, severity: "p2" as const } };
    const external = item(null, "External");
    const brief = await seedBrief(
      { ...desk, activeVersionId: draftVersion.data.version.id, definition: draftDefinition },
      [urgent, medium, external],
      "user_pawel",
    );
    const activeVersion = await write("update", {
      deskId: desk.id,
      expectedRevision: 1,
      definition: { ...desk.definition, routing: { to: "brief" } },
    });
    expect(activeVersion.status, activeVersion.message).toBe(200);
    const projected = await read("brief", { deskId: desk.id, runId: brief.runId });
    expect(projected.data.versionNumber).toBe(2);
    expect(projected.data.items.map((finding: { wouldDestination: string }) => finding.wouldDestination)).toEqual([
      "tasks",
      "suggestions",
      "brief",
    ]);
    expect(
      projected.data.items.every(
        (finding: { destination: string; taskId?: string; suggestionId?: string }) =>
          finding.destination === "brief" && !finding.taskId && !finding.suggestionId,
      ),
    ).toBe(true);
  });

  it("computes run change counts only from findings the organization member can see", async () => {
    const desk = await create("organization");
    const brief = await seedBrief(desk, [
      item(),
      { ...item(), change: "updated" },
      { ...item(null, "External"), change: "repeated" },
      item(ferryman, "PRIVATE-FERRYMAN"),
      { ...item(ferryman, "PRIVATE-FERRYMAN"), change: "updated" },
      { ...item(ferryman, "PRIVATE-FERRYMAN"), change: "repeated" },
    ]);
    const visible = await read("runs", { deskId: desk.id }, sarah);
    expect(visible.data.find((run: { id: string }) => run.id === brief.runId)).toMatchObject({
      newCount: 1,
      updatedCount: 1,
      seenCount: 1,
    });
    const owner = await read("runs", { deskId: desk.id });
    expect(owner.data.find((run: { id: string }) => run.id === brief.runId)).toMatchObject({
      newCount: 2,
      updatedCount: 2,
      seenCount: 2,
    });
    expect(JSON.stringify(visible.data)).not.toContain("PRIVATE-FERRYMAN");
  });

  it("keeps organization managers' captured inputs within their project membership while preserving spend", async () => {
    const desk = await create("organization");
    const brief = await seedBrief(desk, [item(lumen, "Lumen"), item(ferryman, "PRIVATE-FERRYMAN")]);
    const fetchedAt = new Date().toISOString();
    await ctx.db
      .update(schema.productAgentRuns)
      .set({
        reservedUsd: 0.5,
        inputs: [
          { kind: "model_request", key: "global-prompt", data: { messages: "PRIVATE-FERRYMAN-MODEL-CONTEXT" } },
          {
            kind: "model_response",
            key: "global-response",
            data: { message: "PRIVATE-FERRYMAN-MODEL-CONTEXT", costUsd: 0.42 },
          },
          {
            kind: "research_definition",
            key: "global-definition",
            data: { instructions: "PRIVATE-FERRYMAN-MODEL-CONTEXT" },
          },
          {
            kind: "fetched_page",
            key: "visible-page",
            projectId: lumen,
            product: "Lumen",
            data: { url: "https://example.com/lumen", fetchedAt, status: 200, text: "RAW-PAGE-CONTENT" },
          },
          {
            kind: "fetched_page",
            key: "PRIVATE-FERRYMAN-PAGE",
            projectId: ferryman,
            product: "PRIVATE-FERRYMAN",
            data: { url: "https://example.com/PRIVATE-FERRYMAN", fetchedAt, status: 200 },
          },
          {
            kind: "fetched_page",
            key: "external-page",
            product: "External",
            data: { url: "https://example.com/external", fetchedAt, status: 200, text: "RAW-PAGE-CONTENT" },
          },
          {
            kind: "desk_run_reason",
            key: "manual",
            data: { reason: "Run by Pawel", context: "PRIVATE-FERRYMAN-MODEL-CONTEXT" },
          },
        ],
      })
      .where(eq(schema.productAgentRuns.id, brief.runId));
    const [membership] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "admin" })
      .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    try {
      const runs = await read("runs", { deskId: desk.id }, sarah);
      expect(runs.status, runs.message).toBe(200);
      expect(runs.data[0]).toMatchObject({ costUsd: 0.42, reservedUsd: 0.5, reason: "Run by Pawel" });
      expect(runs.data[0].inputs).toEqual([
        {
          kind: "fetched_page",
          key: "visible-page",
          projectId: lumen,
          product: "Lumen",
          data: { url: "https://example.com/lumen", fetchedAt, status: 200 },
        },
        {
          kind: "fetched_page",
          key: "external-page",
          product: "External",
          data: { url: "https://example.com/external", fetchedAt, status: 200 },
        },
        { kind: "desk_run_reason", key: "manual", data: { reason: "Run by Pawel" } },
      ]);
      expect(JSON.stringify(runs.data)).not.toContain("PRIVATE-FERRYMAN");
      expect(JSON.stringify(runs.data)).not.toContain("RAW-PAGE-CONTENT");
      const filtered = await read("brief", { deskId: desk.id, runId: brief.runId }, sarah);
      expect(filtered.data.items.map((finding: { product: { name: string } }) => finding.product.name)).toEqual([
        "Lumen",
      ]);
      expect(filtered.data.costUsd).toBe(0.42);
      expect(JSON.stringify(filtered.data)).not.toContain("PRIVATE-FERRYMAN");
    } finally {
      await ctx.db
        .update(schema.accountMembers)
        .set({ role: membership!.role })
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_sarah")));
    }
  });

  it("returns project readers the setup and organization members only safe About data and filtered counts", async () => {
    const projectDesk = await create();
    const projectList = await read("list", { scope: "project", projectId: lumen }, sarah);
    expect(projectList.data.find((desk: { id: string }) => desk.id === projectDesk.id)).toMatchObject({
      canManage: false,
      canAct: true,
      activeVersionNumber: 1,
      definition: { instructions: projectDesk.definition.instructions },
    });
    const orgDesk = await create("organization", { instructions: "PRIVATE-DESK-INSTRUCTIONS" });
    const brief = await seedBrief(orgDesk, [item(lumen, "Lumen"), item(ferryman, "PRIVATE-FERRYMAN")]);
    await ctx.db
      .update(schema.productAgentRuns)
      .set({
        inputs: [
          {
            kind: "research_definition",
            key: "definition",
            projectId: lumen,
            data: { instructions: "PRIVATE-DESK-INSTRUCTIONS" },
          },
          { kind: "model_request", key: "prompt", projectId: lumen, data: { messages: "PRIVATE-DESK-INSTRUCTIONS" } },
          { kind: "model_response", key: "response", projectId: lumen, data: { costUsd: 0.42 } },
        ],
      })
      .where(eq(schema.productAgentRuns.id, brief.runId));
    const orgList = await read("list", { scope: "organization" }, sarah);
    const visible = orgList.data.find((desk: { id: string }) => desk.id === orgDesk.id);
    expect(visible).toMatchObject({ canManage: false, definition: null, coverage: null, stats: null, findings: 1 });
    expect(visible.about.settings).not.toHaveProperty("perRun");
    expect(visible.about.settings).not.toHaveProperty("monthlyCap");
    expect(JSON.stringify(visible)).not.toContain("PRIVATE-DESK-INSTRUCTIONS");
    const filtered = await read("brief", { deskId: orgDesk.id, runId: brief.runId }, sarah);
    expect(filtered.data).toMatchObject({
      headline: "1 new finding about Lumen. 1 is urgent.",
      costUsd: 0,
      sourcesCount: 1,
    });
    expect(JSON.stringify(filtered.data)).not.toContain("PRIVATE-FERRYMAN");
    const runs = await read("runs", { deskId: orgDesk.id }, sarah);
    expect(runs.data[0].inputs).toEqual([]);
    expect(JSON.stringify(runs.data)).not.toContain("PRIVATE-DESK-INSTRUCTIONS");
    expect((await read("list", { scope: "organization", projectId: ferryman }, sarah)).code).toBe("NOT_FOUND");
  });

  it("strips legacy channel IDs, rejects credentials and provides the Custom template", async () => {
    const definition = deskDefinition.parse({
      ...DESK_TEMPLATES[0]!.definition,
      delivery: { severities: ["p0"], channelIds: [randomUUID()] },
    });
    expect(definition.delivery).toEqual({ severities: ["p0"] });
    const desk = await create("project", definition);
    const [legacy] = await ctx.db
      .insert(schema.deskVersions)
      .values({
        accountId,
        deskId: desk.id,
        number: 2,
        authorUserId: "user_pawel",
        definition: {
          ...definition,
          delivery: { ...definition.delivery, channelIds: [randomUUID()] },
        } as DeskDefinition,
      })
      .returning();
    const versions = await read("versions", { deskId: desk.id });
    expect(versions.data.find((version: { id: string }) => version.id === legacy!.id).definition.delivery).toEqual({
      severities: ["p0"],
    });
    const bad = await write("update", {
      deskId: desk.id,
      expectedRevision: 0,
      definition: { ...definition, instructions: "api_key=private-value-1234567890" },
    });
    expect(bad.message).toContain("Looks like a credential. Desks don't need keys");
    expect((await read("templates", {})).data.some((template: { id: string }) => template.id === "custom")).toBe(true);
  });

  it("records using and rolling back versions in History and the organization audit", async () => {
    const desk = await create();
    const changed = await write("update", {
      deskId: desk.id,
      expectedRevision: 0,
      definition: { ...desk.definition, instructions: "Watch the next published release." },
    });
    expect(changed.status, changed.message).toBe(200);
    const rolledBack = await write("rollback", {
      deskId: desk.id,
      expectedRevision: 1,
      versionId: desk.activeVersionId,
    });
    expect(rolledBack.status).toBe(200);
    const history = await read("versions", { deskId: desk.id }, sarah);
    expect(history.data[0]).toMatchObject({
      authorName: "Pawel",
      activationEvents: [expect.objectContaining({ kind: "use" })],
    });
    expect(history.data[1].activationEvents).toEqual([expect.objectContaining({ kind: "rollback" })]);
    const audit = await trpc(ctx.app, pawel, "query", "teams.audit", { limit: 100 });
    expect(audit.data.items.map((event: { kind: string }) => event.kind)).toContain("desks.rollback");
  });

  it("schedules a weekdays desk for Monday after Friday and preserves its timezone", async () => {
    const desk = await create("project", {
      settings: {
        ...DESK_TEMPLATES[0]!.definition.settings,
        cadence: "weekdays",
        time: "07:00",
        timezone: "Europe/Warsaw",
      },
    });
    const [stored] = await ctx.db.select().from(schema.productAgents).where(eq(schema.productAgents.id, desk.id));
    expect(nextCadence(stored!, new Date("2026-10-23T07:00:00Z")).toISOString()).toBe("2026-10-26T06:00:00.000Z");
  });
});
