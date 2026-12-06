import { randomUUID } from "node:crypto";
import { schema } from "@veltic/db";
import { deskDefinition, productAgentSettings, type DeskDefinition } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fireTrigger } from "../src/domains/automation-scheduler.ts";
import { fireDeskTrigger } from "../src/domains/desks/triggers.ts";
import { fireProductRelease, productJobs } from "../src/domains/product/jobs.ts";
import { cloneDatabase } from "./database.ts";

let context: Awaited<ReturnType<typeof cloneDatabase>>;
let ownerUserId: string;
beforeAll(async () => {
  context = await cloneDatabase();
  const [account] = await context.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  ownerUserId = account!.ownerUserId;
});
afterAll(() => context?.drop());

async function fixture() {
  const unique = randomUUID();
  const [account] = await context.db
    .insert(schema.accounts)
    .values({ name: "Desk trigger test", slug: `desk-trigger-${unique}`, ownerUserId })
    .returning();
  await context.db.insert(schema.accountMembers).values({ accountId: account!.id, userId: ownerUserId, role: "owner" });
  const project = async (member = true) => {
    const uniqueProject = randomUUID();
    const [row] = await context.db
      .insert(schema.projects)
      .values({
        accountId: account!.id,
        name: "Covered product",
        slug: `project-${uniqueProject}`,
        key: uniqueProject.slice(0, 8).toUpperCase(),
      })
      .returning();
    if (member)
      await context.db
        .insert(schema.projectMembers)
        .values({ accountId: account!.id, projectId: row!.id, userId: ownerUserId, role: "admin" });
    return row!;
  };
  const first = await project();
  const desk = async (
    options: {
      scope?: "personal" | "project" | "organization";
      definition?: Partial<DeskDefinition>;
      status?: "active" | "paused";
      deleted?: boolean;
    } = {},
  ) => {
    const serviceUserId = `desk-trigger-${randomUUID()}`;
    await context.db
      .insert(schema.user)
      .values({ id: serviceUserId, name: "Research service", email: `${serviceUserId}@service.veltic.invalid` });
    const definition = deskDefinition.parse({
      template: "custom",
      engine: "research",
      instructions: "Find material verified product changes.",
      tools: ["fetch"],
      coverage: { projectIds: [first.id] },
      settings: productAgentSettings.parse({ perRun: 0.2, monthlyCap: 10 }),
      triggers: ["main_merge"],
      ...options.definition,
    });
    const scope = options.scope ?? "project";
    const [row] = await context.db
      .insert(schema.productAgents)
      .values({
        accountId: account!.id,
        projectId: scope === "project" ? first.id : null,
        ownerUserId: scope === "personal" ? ownerUserId : null,
        scope,
        serviceUserId,
        kind: definition.engine === "walkthrough" ? "walkthrough" : "market",
        name: "Changes desk",
        settings: definition.settings,
        coverage: definition.coverage,
        status: options.status ?? "active",
        deletedAt: options.deleted ? new Date() : null,
      })
      .returning();
    const [version] = await context.db
      .insert(schema.deskVersions)
      .values({ accountId: account!.id, deskId: row!.id, number: 1, definition, authorUserId: ownerUserId })
      .returning();
    await context.db
      .update(schema.productAgents)
      .set({ activeVersionId: version!.id })
      .where(eq(schema.productAgents.id, row!.id));
    return { ...row!, activeVersionId: version!.id, definition, version: version! };
  };
  return { accountId: account!.id, first, project, desk };
}
const runs = (deskId: string) =>
  context.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.agentId, deskId));

describe("durable desk event triggers", () => {
  it("uses active immutable version settings and atomically reserves one event run under concurrency", async () => {
    const f = await fixture();
    const desk = await f.desk();
    const now = new Date();
    const events = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        fireDeskTrigger(
          context.db,
          { accountId: f.accountId, projectId: f.first.id, kind: "main_merge", sourceEventId: `merge-${i}` },
          now,
        ),
      ),
    );
    expect(events.reduce((sum, row) => sum + row.enqueued, 0)).toBe(1);
    expect(events.reduce((sum, row) => sum + row.debounced, 0)).toBe(3);
    const queued = await runs(desk.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      versionId: desk.activeVersionId,
      status: "queued",
      reservedUsd: 0.2,
      settings: desk.definition.settings,
    });
    const jobs = await context.db
      .select()
      .from(schema.jobs)
      .where(and(eq(schema.jobs.accountId, f.accountId), eq(schema.jobs.kind, "product.execute")));
    expect(jobs).toHaveLength(1);
  });

  it("debounces across event kinds for ten minutes and never replays a seen source later", async () => {
    const f = await fixture();
    const desk = await f.desk({
      definition: { engine: "security", tools: ["code_read"], triggers: ["main_merge", "lockfile_change"] },
    });
    const event = { accountId: f.accountId, projectId: f.first.id, kind: "main_merge", sourceEventId: "merge-1" };
    const now = new Date();
    expect(await fireDeskTrigger(context.db, event, now)).toMatchObject({ enqueued: 1 });
    expect(
      await fireDeskTrigger(
        context.db,
        { ...event, kind: "lockfile_change", sourceEventId: "lockfile-1" },
        new Date(now.getTime() + 599_999),
      ),
    ).toMatchObject({ enqueued: 0, debounced: 1 });
    expect(
      await fireDeskTrigger(context.db, { ...event, sourceEventId: "merge-2" }, new Date(now.getTime() + 600_000)),
    ).toMatchObject({ enqueued: 1 });
    expect(await fireDeskTrigger(context.db, event, new Date(now.getTime() + 1_200_000))).toMatchObject({
      enqueued: 0,
      debounced: 0,
    });
    expect(
      await fireDeskTrigger(
        context.db,
        { ...event, kind: "lockfile_change", sourceEventId: "lockfile-1" },
        new Date(now.getTime() + 1_200_001),
      ),
    ).toMatchObject({ enqueued: 0, debounced: 0 });
    expect(await runs(desk.id)).toHaveLength(2);
  });

  it("resolves all-projects organization coverage at event arrival, including projects created later", async () => {
    const f = await fixture();
    const desk = await f.desk({
      scope: "organization",
      definition: { coverage: { allProjects: true, projectIds: [], externalProducts: [] } },
    });
    const later = await f.project(false);
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: later.id,
        kind: "main_merge",
        sourceEventId: "new-project-merge",
      }),
    ).toMatchObject({ enqueued: 1 });
    expect((await runs(desk.id))[0]).toMatchObject({ projectId: null, versionId: desk.activeVersionId });
  });

  it("limits project desks to their project and org desks to immutable version coverage", async () => {
    const f = await fixture();
    const projectDesk = await f.desk();
    const organizationDesk = await f.desk({ scope: "organization" });
    await context.db
      .update(schema.productAgents)
      .set({ coverage: { allProjects: true, projectIds: [], externalProducts: [] } })
      .where(eq(schema.productAgents.id, organizationDesk.id));
    const other = await f.project();
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: other.id,
        kind: "main_merge",
        sourceEventId: "uncovered-merge",
      }),
    ).toMatchObject({ enqueued: 0 });
    expect(await runs(projectDesk.id)).toEqual([]);
    expect(await runs(organizationDesk.id)).toEqual([]);
    const foreign = await fixture();
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: foreign.first.id,
        kind: "main_merge",
        sourceEventId: "wrong-account-project",
      }),
    ).toMatchObject({ enqueued: 0 });
  });

  it("rechecks a personal owner's effective membership after access is revoked", async () => {
    const f = await fixture();
    const desk = await f.desk({
      scope: "personal",
      definition: { coverage: { allProjects: true, projectIds: [], externalProducts: [] } },
    });
    await context.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, f.first.id), eq(schema.projectMembers.userId, ownerUserId)));
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: f.first.id,
        kind: "main_merge",
        sourceEventId: "revoked-project",
      }),
    ).toMatchObject({ enqueued: 0 });
    await context.db
      .insert(schema.projectMembers)
      .values({ accountId: f.accountId, projectId: f.first.id, userId: ownerUserId, role: "member" });
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: f.first.id,
        kind: "main_merge",
        sourceEventId: "restored-project",
      }),
    ).toMatchObject({ enqueued: 1 });
    expect(await runs(desk.id)).toHaveLength(1);
  });

  it("recognizes inherited team access for a personal desk without adding a direct membership", async () => {
    const f = await fixture();
    const desk = await f.desk({ scope: "personal" });
    await context.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, f.first.id), eq(schema.projectMembers.userId, ownerUserId)));
    const [team] = await context.db
      .insert(schema.teams)
      .values({ accountId: f.accountId, name: "Product owners" })
      .returning();
    await context.db
      .insert(schema.teamMembers)
      .values({ accountId: f.accountId, teamId: team!.id, userId: ownerUserId });
    await context.db
      .insert(schema.teamProjects)
      .values({ accountId: f.accountId, teamId: team!.id, projectId: f.first.id, role: "member" });
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: f.first.id,
        kind: "main_merge",
        sourceEventId: "team-merge",
      }),
    ).toMatchObject({ enqueued: 1 });
    expect(await runs(desk.id)).toHaveLength(1);
  });

  it("uses a promoted active version and ignores unpromoted draft trigger edits", async () => {
    const f = await fixture();
    const desk = await f.desk({ definition: { triggers: ["schedule"] } });
    const [draft] = await context.db
      .insert(schema.deskVersions)
      .values({
        accountId: f.accountId,
        deskId: desk.id,
        number: 2,
        definition: { ...desk.definition, triggers: ["main_merge"] },
        authorUserId: ownerUserId,
      })
      .returning();
    const event = {
      accountId: f.accountId,
      projectId: f.first.id,
      kind: "main_merge",
      sourceEventId: "promoted-version",
    };
    expect(await fireDeskTrigger(context.db, event)).toMatchObject({ enqueued: 0 });
    await context.db
      .update(schema.productAgents)
      .set({ activeVersionId: draft!.id })
      .where(eq(schema.productAgents.id, desk.id));
    expect(await fireDeskTrigger(context.db, event)).toMatchObject({ enqueued: 1 });
    expect((await runs(desk.id))[0]?.versionId).toBe(draft!.id);
  });

  it("ignores paused, deleted and non-security lockfile desks", async () => {
    const f = await fixture();
    await f.desk({ status: "paused" });
    await f.desk({ deleted: true });
    await f.desk({ definition: { triggers: ["lockfile_change"] } });
    const event = { accountId: f.accountId, projectId: f.first.id, sourceEventId: "ignored" };
    expect(await fireDeskTrigger(context.db, { ...event, kind: "main_merge" })).toMatchObject({ enqueued: 0 });
    expect(await fireDeskTrigger(context.db, { ...event, kind: "lockfile_change" })).toMatchObject({ enqueued: 0 });
    expect(await fireDeskTrigger(context.db, { ...event, kind: "release_tag" })).toMatchObject({ enqueued: 0 });
  });

  it("shares release debounce between legacy scheduling and automation event entrypoints", async () => {
    const f = await fixture();
    const desk = await f.desk({
      definition: {
        engine: "walkthrough",
        legacyKind: "walkthrough",
        tools: [],
        settings: productAgentSettings.parse({ onRelease: true }),
        triggers: ["release_tag"],
      },
    });
    const first = {
      accountId: f.accountId,
      projectId: f.first.id,
      kind: "release_tag",
      sourceEventId: "shared-release-1",
    };
    expect(await fireTrigger(context.db, first)).toEqual({ enqueued: 1 });
    const second = {
      accountId: f.accountId,
      projectId: f.first.id,
      sourceEventId: "shared-release-2",
      releasedAt: new Date().toISOString(),
    };
    await fireProductRelease(context.db, second);
    expect(await runs(desk.id)).toHaveLength(1);
    await context.db.transaction((tx) =>
      productJobs["product.release"]!(tx, { accountId: f.accountId, payload: second }),
    );
    expect(await runs(desk.id)).toHaveLength(1);
    expect(await fireTrigger(context.db, { ...first, sourceEventId: second.sourceEventId })).toEqual({ enqueued: 0 });
    const memory = await context.db
      .select()
      .from(schema.productAgentMemory)
      .where(eq(schema.productAgentMemory.agentId, desk.id));
    expect(memory.some((entry) => (entry.value as { debounced?: boolean }).debounced === true)).toBe(true);
  });

  it("queues release tags for new desks without storing untrusted event variables", async () => {
    const f = await fixture();
    const desk = await f.desk({ definition: { triggers: ["release_tag"] } });
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: f.first.id,
        kind: "release_tag",
        sourceEventId: "release-v1",
        releasedAt: "2020-01-01T00:00:00Z",
        variables: { "private-prompt": "never-persist-this-content" },
      }),
    ).toMatchObject({ enqueued: 1 });
    const memory = await context.db
      .select()
      .from(schema.productAgentMemory)
      .where(eq(schema.productAgentMemory.agentId, desk.id));
    expect(JSON.stringify(memory)).not.toContain("never-persist-this-content");
    expect((await runs(desk.id))[0]!.scheduledFor.getTime()).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
  });

  it("routes recognized events through existing automation fireTrigger and ignores unrelated events", async () => {
    const f = await fixture();
    const desk = await f.desk();
    const event = { accountId: f.accountId, projectId: f.first.id, sourceEventId: "automation-main-merge" };
    expect(await fireTrigger(context.db, { ...event, kind: "main_merge" })).toEqual({ enqueued: 1 });
    expect(await fireTrigger(context.db, { ...event, kind: "github-issue" })).toEqual({ enqueued: 0 });
    expect(await fireTrigger(context.db, { ...event, kind: "main_merge" })).toEqual({ enqueued: 0 });
    expect(await runs(desk.id)).toHaveLength(1);
  });

  it("respects shared member budget reservations before queuing personal event work", async () => {
    const f = await fixture();
    const desk = await f.desk({ scope: "personal" });
    await context.db
      .update(schema.accountMembers)
      .set({ monthlyLimit: 0 })
      .where(and(eq(schema.accountMembers.accountId, f.accountId), eq(schema.accountMembers.userId, ownerUserId)));
    expect(
      await fireDeskTrigger(context.db, {
        accountId: f.accountId,
        projectId: f.first.id,
        kind: "main_merge",
        sourceEventId: "no-budget",
      }),
    ).toMatchObject({ enqueued: 0 });
    expect((await runs(desk.id))[0]).toMatchObject({ status: "stopped", reservedUsd: 0 });
  });
});
