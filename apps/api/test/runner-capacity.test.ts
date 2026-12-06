import { schema } from "@veltic/db";
import { startLiveRunner } from "@veltic/agents";
import { registerSandboxDriver, SandboxCapacityError, type SandboxDriver, type SandboxRef } from "@veltic/sandbox";
import type { CapacityView, RunnerMemory, Workspace, WorkspaceBody } from "@veltic/shared";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* A start the instance runner refuses for lack of memory (the founder's 4 GB server,
   2026-11-13): the workspace is stopped with the reason, not Done; nothing else is stopped for
   it; the owner sees their own running workspaces by name and other members' only as a count;
   and one mutation stops the chosen workspace and starts this one once that stop finishes. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let sarah: Session;
let mockups: Workspace;
let budgeting: Workspace;
let hers: Workspace;
const cleanups: Array<() => unknown> = [];
let room = false;
let creates = 0;
const previousDriver = process.env.SANDBOX_DRIVER;

const read = async (id: string) =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
const events = async (id: string) =>
  (await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, id))).map((e) => e.text);
const boxState = async (id: string) =>
  (await ctx.db.select().from(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, id)))[0]?.state;

beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  sarah = await signIn(ctx.app, "sarah");
  const mine = (await trpc(ctx.app, pawel, "query", "agents.listMine", {})).data as Workspace[];
  mockups = mine.find((w) => w.slug === "email-signin")!;
  budgeting = mine.find((w) => w.slug === "csv-import")!;
  hers = ((await trpc(ctx.app, sarah, "query", "agents.listMine", {})).data as Workspace[]).find(
    (w) => w.slug === "sarah-webhooks",
  )!;
  await ctx.db
    .delete(schema.sandboxes)
    .where(inArray(schema.sandboxes.workspaceId, [mockups.id, budgeting.id, hers.id]));
  /* The finished agents keep their compute. Their fake agentd is unreachable, which the live loop
     records as an error without touching their compute. */
  for (const w of [mockups, hers]) {
    const current = (await read(w.id)).body as WorkspaceBody;
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ status: "done", body: { ...current, engine: "live", idle: "60", live: { turn: "idle", steps: 0 } } })
      .where(eq(schema.agentWorkspaces.id, w.id));
    await ctx.db.insert(schema.sandboxes).values({
      workspaceId: w.id,
      accountId: (await read(w.id)).accountId,
      ownerUserId: (await read(w.id)).ownerUserId,
      driver: "runner",
      externalId: `runner/${w.id}`,
      url: "http://runner.invalid",
      state: "running",
      activeAt: new Date(Date.now() - 40 * 60_000),
    });
  }
  const opened = new Date(Date.now() - 3 * 60_000);
  await ctx.db.insert(schema.previewGrants).values({
    accountId: (await read(mockups.id)).accountId,
    projectId: mockups.projectId,
    workspaceId: mockups.id,
    ownerUserId: (await read(mockups.id)).ownerUserId,
    tokenHash: `capacity-test-${key()}`,
    audience: "public",
    mode: "live",
    service: "web",
    expiresAt: new Date(Date.now() + 3_600_000),
    lastOpenedAt: opened,
  });
  const body = (await read(budgeting.id)).body as WorkspaceBody;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "starting",
      name: "Build monthly budgeting app",
      body: { ...body, engine: "live", idle: "60", live: { turn: "pending", steps: 0 } },
    })
    .where(eq(schema.agentWorkspaces.id, budgeting.id));
  const memory = (): RunnerMemory => ({
    at: new Date().toISOString(),
    totalMb: 3809,
    availableMb: 900,
    headroomMb: 512,
    budgetMb: 2856,
    reserveMb: 640,
    limitMb: 1536,
    sidecarLimitMb: 192,
    maxWorkspaces: 10,
    servicesMb: 760,
    workspaces: [
      { workspaceId: mockups.id, usedMb: 174 },
      { workspaceId: hers.id, usedMb: 300 },
    ],
    lastRefusal: null,
  });
  const runner: SandboxDriver = {
    name: "runner",
    create: async (): Promise<SandboxRef> => {
      creates++;
      if (!room)
        throw new SandboxCapacityError("This server doesn't have enough free memory to start another workspace");
      throw new Error(
        "runner create failed: docker: Error response from daemon: driver failed programming external connectivity on endpoint veltic-ws (172.30.212.141): Bind for 0.0.0.0:7070 failed",
      );
    },
    start: async (ref) => ref,
    stop: async () => undefined,
    destroy: async () => undefined,
    status: async () => "running",
    memory: async () => memory(),
  };
  process.env.SANDBOX_DRIVER = "runner";
  cleanups.push(registerSandboxDriver(runner));
  const live = startLiveRunner(ctx.db, {
    driver: runner,
    secret: "capacity-test",
    gatewayUrl: "http://127.0.0.1:1",
    intervalMs: 50,
    log: () => undefined,
  });
  cleanups.push(live.stop);
});

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  if (previousDriver === undefined) delete process.env.SANDBOX_DRIVER;
  else process.env.SANDBOX_DRIVER = previousDriver;
  await ctx?.stop();
});

it("stops a refused start truthfully and stops nothing else for it", async () => {
  await expect.poll(async () => (await read(budgeting.id)).status, { timeout: 10_000 }).toBe("stopped");
  const row = await read(budgeting.id);
  const body = row.body as WorkspaceBody;
  expect(body.live?.capacity).toMatchObject({ reason: "memory", needMb: 640 });
  expect(body.live?.turn).toBe("pending");
  expect(body.progress).toBe("Not enough memory on this server to start");
  const texts = await events(budgeting.id);
  expect(texts.filter((t) => t.startsWith("Couldn't start: this server doesn't have enough free memory"))).toHaveLength(
    1,
  );
  expect(texts.join("\n")).not.toMatch(/\.\.|Something went wrong/);
  /* No silent retries: a stopped workspace is not provisioned again until someone starts it. */
  const attempts = creates;
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(creates).toBe(attempts);
  expect((await read(mockups.id)).status).toBe("done");
  expect(await boxState(mockups.id)).toBe("running");
});

it("names only the owner's workspaces and counts other members' without content", async () => {
  const view = (await trpc(ctx.app, pawel, "query", "agents.capacity", { workspaceId: budgeting.id }))
    .data as CapacityView;
  expect(view.server).toMatchObject({ totalMb: 3809, availableMb: 900, servicesMb: 760, admit: false });
  expect(view.blocked).toMatchObject({ reason: "memory" });
  expect(view.mine).toEqual([
    expect.objectContaining({
      workspaceId: mockups.id,
      name: mockups.name,
      working: false,
      activeLinks: 1,
      usedMb: 174,
      releasesMb: 640,
      idlePolicy: expect.any(String),
    }),
  ]);
  expect(view.mine[0]!.linkOpenedAt).not.toBeNull();
  expect(view.others).toEqual({ count: 1, usedMb: 300 });
  expect(JSON.stringify(view)).not.toContain(hers.id);
  expect(JSON.stringify(view)).not.toContain(hers.name);
  const denied = await trpc(ctx.app, sarah, "query", "agents.capacity", { workspaceId: budgeting.id });
  expect(denied.code).toBe("NOT_FOUND");
  const foreign = await trpc(ctx.app, pawel, "mutation", "agents.startAfterStopping", {
    workspaceId: budgeting.id,
    expectedRevision: (await read(budgeting.id)).revision,
    stop: [{ workspaceId: hers.id, expectedRevision: (await read(hers.id)).revision }],
    idempotencyKey: key(),
  });
  expect(foreign.code).toBe("NOT_FOUND");
  expect((await read(hers.id)).status).toBe("done");
});

it("stops the chosen workspace and starts this one only after that stop finishes", async () => {
  const before = creates;
  const started = await trpc(ctx.app, pawel, "mutation", "agents.startAfterStopping", {
    workspaceId: budgeting.id,
    expectedRevision: (await read(budgeting.id)).revision,
    stop: [{ workspaceId: mockups.id, expectedRevision: (await read(mockups.id)).revision }],
    idempotencyKey: key(),
  });
  expect(started.status, started.message).toBe(200);
  expect((await read(mockups.id)).status).toBe("stopped");
  expect(await events(mockups.id)).toContainEqual(
    expect.stringMatching(/^You stopped this workspace's compute to make room for Build monthly budgeting app\./),
  );
  const waiting = await read(budgeting.id);
  expect(waiting.status).toBe("starting");
  expect((waiting.body as WorkspaceBody).live?.capacityWait?.stopping).toEqual([mockups.id]);
  expect((waiting.body as WorkspaceBody).live?.capacity).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(creates).toBe(before);
  /* The runner confirms the stop; the start goes ahead. */
  room = true;
  await ctx.db.update(schema.sandboxes).set({ state: "stopped" }).where(eq(schema.sandboxes.workspaceId, mockups.id));
  await expect.poll(async () => (await read(budgeting.id)).status, { timeout: 10_000 }).toBe("stopped");
  expect(creates).toBeGreaterThan(before);
  const failed = await read(budgeting.id);
  const body = failed.body as WorkspaceBody;
  /* The runner's raw error stays in the server log; the owner reads what happened and what to do. */
  expect(body.live?.error).toBe("this server couldn't start the workspace");
  expect(body.live?.turn).toBe("pending");
  expect(body.progress).toBe("Couldn't start the sandbox: this server couldn't start the workspace");
  expect((await events(budgeting.id)).at(-1)).toBe(
    "Couldn't start the sandbox: this server couldn't start the workspace. Files and app data are kept, and so is your request. Start the workspace or send a message to try again. If it keeps happening, whoever runs this Veltic server can find the details in its logs.",
  );
  const shown = JSON.stringify({ live: body.live, progress: body.progress, terminals: body.terminals });
  expect(`${shown}\n${(await events(budgeting.id)).join("\n")}`).not.toMatch(/172\.30|0\.0\.0\.0|docker|daemon/);
});
