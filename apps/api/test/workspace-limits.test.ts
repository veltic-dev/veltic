import {
  admitWorkspaceStart,
  runDueJobs,
  defaultComputeLimits,
  effectiveComputeLimits,
  requireWorkspaceCapacity,
  schema,
  workspaceIdleMinutes,
} from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneDatabase } from "./database.ts";
import { sandboxOps } from "../src/domains/sandboxes.ts";
import { runLiveReviewChecks } from "@veltic/gitsvc";
import type { ReviewCheckDependencies } from "../../../packages/gitsvc/src/review-checks.ts";
import { jobHandlers } from "../src/jobs.ts";

let f: Awaited<ReturnType<typeof cloneDatabase>>;
let accountId: string, ownerUserId: string, member: string, projectId: string;
beforeAll(async () => {
  f = await cloneDatabase();
  const people = await f.db.select().from(schema.user);
  ownerUserId = people.find((u) => u.email === SEED_USERS.pawel.email)!.id;
  member = people.find((u) => u.email === SEED_USERS.sarah.email)!.id;
  accountId = (await f.db.select().from(schema.accounts).where(eq(schema.accounts.ownerUserId, ownerUserId)))[0]!.id;
  projectId = (await f.db.select().from(schema.projects).where(eq(schema.projects.accountId, accountId)))[0]!.id;
});
beforeEach(async () => {
  await f.db
    .update(schema.agentWorkspaces)
    .set({ status: "stopped" })
    .where(eq(schema.agentWorkspaces.accountId, accountId));
  await f.db.delete(schema.workspaceAdmissions);
  await f.db.update(schema.accounts).set({ settings: {} }).where(eq(schema.accounts.id, accountId));
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => f?.drop());
const scope = () => ({ accountId, ownerUserId });
const create = (owner = ownerUserId) =>
  f.db.transaction(async (tx) => {
    await admitWorkspaceStart(tx, { accountId, ownerUserId: owner }, true);
    const [row] = await tx
      .insert(schema.agentWorkspaces)
      .values({
        accountId,
        ownerUserId: owner,
        projectId,
        slug: `quota-${randomUUID()}`,
        name: "Quota test",
        model: "GPT-6 Astra",
        status: "starting",
        body: { computeTarget: { kind: "managed", id: "managed" } },
      })
      .returning();
    return row!;
  });
const limits = async (value: object) =>
  f.db
    .update(schema.accounts)
    .set({ settings: { compute: { limits: value } } })
    .where(eq(schema.accounts.id, accountId));

describe("workspace admission defaults (H2, M8)", () => {
  it("defaults to three per member, ten per organization, twenty retained workspaces and two idle hours", () => {
    expect(defaultComputeLimits({})).toEqual({
      runningPerMember: 3,
      runningPerOrganization: 10,
      startsPerMemberPerHour: 30,
      startsPerOrganizationPerHour: 100,
      workspacesPerMember: 20,
      managedIdleMinutes: 120,
    });
  });
  it("serializes concurrent starts so only one receives the last member slot", async () => {
    await create();
    await create();
    const result = await Promise.allSettled([create(), create()]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((result.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain(
      "running workspace limit",
    );
  });
  it("caps the organization across owners and includes paused agents and app-only workspaces", async () => {
    await limits({ runningPerOrganization: 2 });
    const first = await create();
    await f.db.update(schema.agentWorkspaces).set({ status: "paused" }).where(eq(schema.agentWorkspaces.id, first.id));
    const second = await create(member);
    await f.db.update(schema.agentWorkspaces).set({ status: "done" }).where(eq(schema.agentWorkspaces.id, second.id));
    await expect(create()).rejects.toThrow("organization's running workspace limit");
  });
  it("counts disposable review and walkthrough sandboxes against the same member and organization slots", async () => {
    const workspaceId = randomUUID();
    await limits({ runningPerMember: 1, runningPerOrganization: 2 });
    await f.db.insert(schema.reviewSandboxes).values({
      workspaceId,
      accountId,
      ownerUserId,
      projectId,
      driver: "docker",
      externalId: "ephemeral-test",
      url: "http://test",
    });
    try {
      await expect(create()).rejects.toThrow("running workspace limit");
      await create(member);
      await expect(create(member)).rejects.toThrow("organization's running workspace limit");
    } finally {
      await f.db.delete(schema.reviewSandboxes).where(eq(schema.reviewSandboxes.workspaceId, workspaceId));
    }
  });

  it("refuses review compute before calling its provider when the hourly start budget is exhausted", async () => {
    await limits({ startsPerMemberPerHour: 1 });
    await create();
    const driver = {
      name: "test",
      create: vi.fn<ReviewCheckDependencies["driver"]["create"]>(),
      start: vi.fn<ReviewCheckDependencies["driver"]["start"]>(),
      stop: vi.fn<ReviewCheckDependencies["driver"]["stop"]>(),
      destroy: vi.fn<ReviewCheckDependencies["driver"]["destroy"]>(),
      status: vi.fn<ReviewCheckDependencies["driver"]["status"]>(),
    };
    const dependencies = {
      driver,
      client: vi.fn<ReviewCheckDependencies["client"]>(),
      bundle: vi.fn<ReviewCheckDependencies["bundle"]>(),
      commands: vi.fn<ReviewCheckDependencies["commands"]>(),
      now: Date.now,
    } as ReviewCheckDependencies;
    const results = await runLiveReviewChecks(
      f.db,
      {
        accountId,
        projectId,
        ownerUserId,
        candidate: "candidate",
        snapshots: {
          test: {
            repoId: randomUUID(),
            workspaceId: randomUUID(),
            sha: "a".repeat(40),
            base: "b".repeat(40),
            ref: "refs/reviews/test",
          },
        },
      },
      dependencies,
      f.db,
    );
    expect(driver.create).not.toHaveBeenCalled();
    expect(results).toEqual([
      expect.objectContaining({ status: "failed", output: expect.stringContaining("hourly workspace start limit") }),
    ]);
  });

  it("keeps stopping compute in its slot, but excludes the workspace being resumed", async () => {
    await limits({ runningPerMember: 1 });
    const row = await create();
    await f.db.update(schema.agentWorkspaces).set({ status: "stopped" }).where(eq(schema.agentWorkspaces.id, row.id));
    await f.db.insert(schema.sandboxes).values({
      workspaceId: row.id,
      accountId,
      ownerUserId,
      driver: "docker",
      externalId: "test",
      url: "http://test",
      headers: {},
      state: "running",
    });
    await expect(create()).rejects.toThrow("running workspace limit");
    await expect(
      f.db.transaction((tx) => requireWorkspaceCapacity(tx, { ...scope(), workspaceId: row.id })),
    ).resolves.toBeDefined();
    await f.db.delete(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, row.id));
  });
  it("retains hourly admissions after deleting a workspace and recovers as the window expires", async () => {
    await limits({ startsPerMemberPerHour: 1 });
    const row = await create();
    await f.db.delete(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, row.id));
    await expect(create()).rejects.toThrow("hourly workspace start limit");
    await f.db.update(schema.workspaceAdmissions).set({ createdAt: new Date(Date.now() - 3_601_000) });
    await expect(create()).resolves.toBeDefined();
  });
  it("limits all retained member workspaces independently of running compute", async () => {
    const [count] = await f.db
      .select({ value: sql<number>`count(*)::int` })
      .from(schema.agentWorkspaces)
      .where(and(eq(schema.agentWorkspaces.accountId, accountId), eq(schema.agentWorkspaces.ownerUserId, ownerUserId)));
    await limits({ workspacesPerMember: count!.value });
    await expect(create()).rejects.toThrow("workspace limit is reached. Delete");
    await expect(create(member)).resolves.toBeDefined();
  });
  it("charges stopped-workspace restores to the same hourly start budget before queuing compute", async () => {
    await limits({ startsPerMemberPerHour: 2 });
    const row = await create();
    await f.db.update(schema.agentWorkspaces).set({ status: "stopped" }).where(eq(schema.agentWorkspaces.id, row.id));
    const restore = () =>
      f.db.transaction((tx) =>
        sandboxOps.restore.run(
          { db: tx, accountId, userId: ownerUserId },
          { workspaceId: row.id, expectedRevision: row.revision },
        ),
      );
    const intent = await restore();
    expect(intent.status).toBe("pending");
    await f.db
      .update(schema.sandboxRestores)
      .set({ status: "succeeded" })
      .where(eq(schema.sandboxRestores.id, intent.id));
    await f.db
      .update(schema.agentWorkspaces)
      .set({ revision: row.revision })
      .where(eq(schema.agentWorkspaces.id, row.id));
    await expect(restore()).rejects.toThrow("hourly workspace start limit");
    expect(
      await f.db.select().from(schema.sandboxRestores).where(eq(schema.sandboxRestores.workspaceId, row.id)),
    ).toHaveLength(1);
  });

  it("rechecks a queued restore before compute starts when another member has taken the last slot", async () => {
    await limits({ runningPerOrganization: 1 });
    const row = await create();
    await f.db.update(schema.agentWorkspaces).set({ status: "stopped" }).where(eq(schema.agentWorkspaces.id, row.id));
    const intent = await f.db.transaction((tx) =>
      sandboxOps.restore.run(
        { db: tx, accountId, userId: ownerUserId },
        { workspaceId: row.id, expectedRevision: row.revision },
      ),
    );
    await create(member);
    await runDueJobs(f.db, jobHandlers, new Date(Date.now() + 1000));
    const [restore] = await f.db.select().from(schema.sandboxRestores).where(eq(schema.sandboxRestores.id, intent.id));
    expect(restore).toMatchObject({ status: "failed", error: expect.stringContaining("running workspace limit") });
    const [current] = await f.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, row.id));
    expect(current!.status).toBe("stopped");
  });

  it("uses explicit organization values over instance defaults and validates operator configuration", async () => {
    vi.stubEnv("VELTIC_DEFAULT_RUNNING_PER_MEMBER", "7");
    expect((await effectiveComputeLimits(f.db, accountId)).runningPerMember).toBe(7);
    await limits({ runningPerMember: 2 });
    expect((await effectiveComputeLimits(f.db, accountId)).runningPerMember).toBe(2);
    expect(() => defaultComputeLimits({ VELTIC_DEFAULT_RUNNING_PER_MEMBER: "0" })).toThrow("positive integer");
  });
  it("bounds keep and longer idle policies on managed capacity while leaving customer targets alone", async () => {
    const managed = { accountId, body: { computeTarget: { kind: "managed", id: "managed" } } };
    expect(await workspaceIdleMinutes(f.db, managed, null)).toBe(120);
    expect(await workspaceIdleMinutes(f.db, managed, 1440)).toBe(120);
    expect(await workspaceIdleMinutes(f.db, managed, 30)).toBe(30);
    expect(
      await workspaceIdleMinutes(
        f.db,
        { accountId, body: { computeTarget: { kind: "host", id: randomUUID() } } },
        null,
      ),
    ).toBeNull();
  });
});
