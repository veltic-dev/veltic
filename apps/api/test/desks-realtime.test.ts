import { randomUUID } from "node:crypto";
import { schema } from "@veltic/db";
import { deskDefinition, productAgentSettings } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installRealtime } from "../../../packages/db/src/realtime-install.ts";
import { cloneDatabase } from "./database.ts";

let ctx: Awaited<ReturnType<typeof cloneDatabase>>;
beforeAll(async () => {
  ctx = await cloneDatabase();
  await installRealtime(ctx.db);
});
afterAll(() => ctx?.drop());

async function fixture() {
  const unique = randomUUID();
  const marker = `sensitive-content-${randomUUID()}`;
  const members = {
    owner: "user_pawel",
    editor: "user_sarah",
    member: `desk-member-${unique}`,
    guest: `desk-guest-${unique}`,
  };
  await ctx.db
    .insert(schema.user)
    .values([members.member, members.guest].map((id) => ({ id, name: id, email: `${id}@example.invalid` })));
  const [account] = await ctx.db
    .insert(schema.accounts)
    .values({ name: "Realtime desks", slug: `desk-realtime-${unique}`, ownerUserId: members.owner })
    .returning();
  const accountId = account!.id;
  await ctx.db.insert(schema.accountMembers).values(
    Object.entries(members).map(([role, userId]) => ({
      accountId,
      userId,
      role: role === "owner" ? ("owner" as const) : ("member" as const),
      guest: role === "guest",
    })),
  );
  const [project] = await ctx.db
    .insert(schema.projects)
    .values({
      accountId,
      name: "Realtime desk project",
      slug: `desk-project-${unique}`,
      key: unique.slice(0, 8).toUpperCase(),
    })
    .returning();
  await ctx.db.insert(schema.projectMembers).values(
    [members.owner, members.editor, members.guest].map((userId) => ({
      accountId,
      projectId: project!.id,
      userId,
      role: "member" as const,
    })),
  );
  const accountScope = (userId: string) => `${accountId}:account:${userId}`;
  const projectScope = `${accountId}:project:${project!.id}`;
  const definition = deskDefinition.parse({
    template: "custom",
    engine: "research",
    instructions: `private configuration marker ${marker}`,
    tools: ["fetch"],
    coverage: { projectIds: [project!.id] },
    settings: productAgentSettings.parse({}),
  });
  const desk = async (scope: "personal" | "project" | "organization") => {
    const serviceUserId = `desk-service-${randomUUID()}`;
    await ctx.db
      .insert(schema.user)
      .values({ id: serviceUserId, name: "Desk service", email: `${serviceUserId}@service.invalid` });
    const [row] = await ctx.db
      .insert(schema.productAgents)
      .values({
        accountId,
        projectId: scope === "project" ? project!.id : null,
        ownerUserId: scope === "personal" ? members.editor : null,
        scope,
        serviceUserId,
        kind: "market",
        name: `private desk name ${marker}`,
        settings: definition.settings,
      })
      .returning();
    const [version] = await ctx.db
      .insert(schema.deskVersions)
      .values({ accountId, deskId: row!.id, number: 1, definition, authorUserId: members.editor })
      .returning();
    await ctx.db
      .update(schema.productAgents)
      .set({ activeVersionId: version!.id })
      .where(eq(schema.productAgents.id, row!.id));
    return { ...row!, activeVersionId: version!.id };
  };
  const run = async (agent: Awaited<ReturnType<typeof desk>>, draft = false) => {
    const [row] = await ctx.db
      .insert(schema.productAgentRuns)
      .values({
        accountId,
        projectId: agent.projectId,
        agentId: agent.id,
        versionId: agent.activeVersionId,
        draft: draft ? members.editor : null,
        settings: agent.settings,
        scheduledFor: new Date(),
        inputs: [{ kind: "fixture", key: "private", data: { text: `private run input ${marker}` } }],
        summary: `private brief headline ${marker}`,
      })
      .returning();
    return row!;
  };
  return { accountId, members, project: project!, definition, accountScope, projectScope, desk, run, marker };
}
const clear = () => ctx.db.delete(schema.realtimePending);
const pending = () => ctx.db.select().from(schema.realtimePending);
const scopes = async () => new Set((await pending()).map((row) => row.scopeKey));
const serialized = (value: unknown) =>
  JSON.stringify(value, (_key, entry: unknown) => (typeof entry === "bigint" ? String(entry) : entry));
async function flush(accountId: string) {
  await ctx.db.execute(sql`select realtime_flush()`);
  return ctx.db.select().from(schema.realtimeEvents).where(eq(schema.realtimeEvents.accountId, accountId));
}

describe("desk realtime scopes", () => {
  it.each(["personal", "project", "organization"] as const)(
    "keeps semantic %s memory updates within the Desk audience without content",
    async (scope) => {
      const f = await fixture();
      const desk = await f.desk(scope);
      await clear();
      await ctx.db.insert(schema.deskMemory).values({
        accountId: f.accountId,
        deskId: desk.id,
        scope,
        ownerUserId: desk.ownerUserId,
        projectId: f.project.id,
        productKey: f.project.id,
        title: f.marker,
        summary: f.marker,
        fingerprint: randomUUID(),
        embedding: [1, ...Array<number>(767).fill(0)],
        severity: "p2",
      });
      const expected =
        scope === "personal"
          ? [f.accountScope(f.members.editor)]
          : scope === "organization"
            ? [f.members.owner, f.members.editor, f.members.member].map(f.accountScope)
            : [f.projectScope, ...[f.members.owner, f.members.editor, f.members.guest].map(f.accountScope)];
      expect(await scopes()).toEqual(new Set(expected));
      expect(serialized(await pending())).not.toContain(f.marker);
    },
  );

  it("keeps personal desk definitions, versions, memory and runs exclusively on their owner's account", async () => {
    const f = await fixture();
    await clear();
    const desk = await f.desk("personal");
    await ctx.db.insert(schema.productAgentMemory).values({
      accountId: f.accountId,
      agentId: desk.id,
      key: "private-memory",
      value: { text: `private memory ${f.marker}` },
    });
    await f.run(desk);
    expect(await scopes()).toEqual(new Set([f.accountScope(f.members.editor)]));
    const events = await pending();
    expect(events.every((row) => row.topic === "desks" && row.ownerUserId === f.members.editor)).toBe(true);
    expect(events.some((row) => row.scopeKey === f.accountScope(f.members.owner))).toBe(false);
    expect(serialized(events)).not.toContain(f.marker);
    const retained = await flush(f.accountId);
    expect(new Set(retained.map((row) => row.scopeKey))).toEqual(new Set([f.accountScope(f.members.editor)]));
    expect(serialized(retained)).not.toContain(f.marker);
  });

  it.each(["project", "organization"] as const)(
    "sends draft %s runs and screenshot wakeups only to their editor",
    async (scope) => {
      const f = await fixture();
      const desk = await f.desk(scope);
      await clear();
      const run = await f.run(desk, true);
      await ctx.db
        .update(schema.productAgentRuns)
        .set({ summary: `updated draft brief ${f.marker}` })
        .where(eq(schema.productAgentRuns.id, run.id));
      await ctx.db.insert(schema.productShots).values({
        id: randomUUID(),
        accountId: f.accountId,
        projectId: f.project.id,
        runId: run.id,
        path: "/",
        viewport: 390,
        mimeType: "image/png",
        data: `private screenshot ${f.marker}`,
      });
      expect(await scopes()).toEqual(new Set([f.accountScope(f.members.editor)]));
      expect((await pending()).every((row) => row.topic === "desks" && row.ownerUserId === f.members.editor)).toBe(
        true,
      );
      const retained = await flush(f.accountId);
      expect(new Set(retained.map((row) => row.scopeKey))).toEqual(new Set([f.accountScope(f.members.editor)]));
      expect(serialized(retained)).not.toContain(f.marker);
    },
  );

  it("preserves project topics and wakes only effective project members for project desks", async () => {
    const f = await fixture();
    const [team] = await ctx.db
      .insert(schema.teams)
      .values({ accountId: f.accountId, name: "Inherited project access" })
      .returning();
    await ctx.db
      .insert(schema.teamMembers)
      .values({ accountId: f.accountId, teamId: team!.id, userId: f.members.member });
    await ctx.db
      .insert(schema.teamProjects)
      .values({ accountId: f.accountId, teamId: team!.id, projectId: f.project.id, role: "member" });
    await clear();
    const desk = await f.desk("project");
    const run = await f.run(desk);
    await ctx.db.insert(schema.productAgentMemory).values({
      accountId: f.accountId,
      projectId: f.project.id,
      agentId: desk.id,
      key: "shared-memory",
      value: { text: `shared source ${f.marker}` },
    });
    await ctx.db.insert(schema.productShots).values({
      id: randomUUID(),
      accountId: f.accountId,
      projectId: f.project.id,
      runId: run.id,
      path: "/",
      viewport: 390,
      mimeType: "image/png",
      data: `shared screenshot ${f.marker}`,
    });
    expect(await scopes()).toEqual(new Set([f.projectScope, ...Object.values(f.members).map(f.accountScope)]));
    const events = await pending();
    expect(events.filter((row) => row.scopeKey === f.projectScope).map((row) => row.topic)).toEqual(
      expect.arrayContaining([
        "product_agents",
        "product_agent_runs",
        "product_agent_memory",
        "desk_versions",
        "product_shots",
      ]),
    );
    expect(events.filter((row) => row.scopeKey !== f.projectScope).every((row) => row.topic === "desks")).toBe(true);
    expect(serialized(events)).not.toContain(f.marker);
  });

  it("limits organization desk updates to non-guest account streams without project pulses", async () => {
    const f = await fixture();
    await clear();
    const desk = await f.desk("organization");
    await f.run(desk);
    await ctx.db.insert(schema.productAgentMemory).values({
      accountId: f.accountId,
      agentId: desk.id,
      key: "org-memory",
      value: { text: `organization source ${f.marker}` },
    });
    const expected = new Set([f.members.owner, f.members.editor, f.members.member].map(f.accountScope));
    expect(await scopes()).toEqual(expected);
    const retained = await flush(f.accountId);
    expect(new Set(retained.map((row) => row.scopeKey))).toEqual(expected);
    expect(retained.every((row) => row.topic === "desks" && row.accountId === f.accountId)).toBe(true);
    expect(serialized(retained)).not.toContain(f.marker);
  });

  it("keeps channels, delivery preferences, outbox, inbox and read state owner scoped", async () => {
    const f = await fixture();
    const desk = await f.desk("project");
    const run = await f.run(desk);
    await clear();
    const [channel] = await ctx.db
      .insert(schema.notificationChannels)
      .values({
        accountId: f.accountId,
        ownerUserId: f.members.editor,
        kind: "in_app",
        name: `private channel ${f.marker}`,
        config: {},
      })
      .returning();
    await ctx.db.insert(schema.deskDeliveryPreferences).values({
      accountId: f.accountId,
      ownerUserId: f.members.editor,
      settings: { timeZone: "UTC", digestTime: "07:00", quietHours: null },
    });
    const payload = {
      deskName: `private payload ${f.marker}`,
      product: "Covered product",
      title: "A material finding",
      severity: "p1" as const,
      link: "/desks/fixture",
    };
    const [delivery] = await ctx.db
      .insert(schema.deskDeliveries)
      .values({
        accountId: f.accountId,
        ownerUserId: f.members.editor,
        channelId: channel!.id,
        deskId: desk.id,
        runId: run.id,
        itemId: "fixture",
        projectId: f.project.id,
        payload,
      })
      .returning();
    await ctx.db.insert(schema.deskInbox).values({
      accountId: f.accountId,
      ownerUserId: f.members.editor,
      deliveryId: delivery!.id,
      deskId: desk.id,
      runId: run.id,
      projectId: f.project.id,
      payload,
    });
    await ctx.db
      .update(schema.deskDeliveries)
      .set({ attempts: 1, status: "succeeded" })
      .where(eq(schema.deskDeliveries.id, delivery!.id));
    await ctx.db
      .insert(schema.deskReadStates)
      .values({ accountId: f.accountId, ownerUserId: f.members.editor, readThrough: new Date() });
    expect(await scopes()).toEqual(new Set([f.accountScope(f.members.editor)]));
    const events = await pending();
    expect(events.filter((row) => row.topic === "deskDelivery")).toHaveLength(5);
    expect(events.filter((row) => row.topic === "desks")).toHaveLength(1);
    expect(serialized(events)).not.toContain(f.marker);
    const retained = await flush(f.accountId);
    expect(
      retained.every(
        (row) => row.scopeKey === f.accountScope(f.members.editor) && row.ownerUserId === f.members.editor,
      ),
    ).toBe(true);
    expect(serialized(retained)).not.toContain(f.marker);
  });

  it("emits personal deletes only to their owner without revealing content", async () => {
    const f = await fixture();
    const desk = await f.desk("personal");
    await clear();
    await ctx.db.delete(schema.productAgents).where(eq(schema.productAgents.id, desk.id));
    expect(await scopes()).toEqual(new Set([f.accountScope(f.members.editor)]));
    expect(serialized(await pending())).not.toContain(f.marker);
  });
});
