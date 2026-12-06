import { runDueJobs, schema } from "@veltic/db";
import { secretQuestionData, type WorkspaceBody } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { ownerText } from "../../../packages/agents/src/live/messages.ts";
import { pendingRun } from "../../../packages/agents/src/live/pending.ts";
import { jobHandlers } from "../src/jobs.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
beforeAll(async () => {
  ctx = await startApp();
  pawel = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, pawel, await signIn(ctx.app, "sarah"));
});
afterAll(async () => ctx?.stop());

async function fixture(status = "stopped", live = false) {
  const [seed] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelFerryman));
  const body: WorkspaceBody = {
    ...(seed!.body as WorkspaceBody),
    product: undefined,
    question: undefined,
    pending: undefined,
    instructionQueue: [],
    answered: {},
    generation: 0,
    pauseReason: status === "paused" ? "user" : undefined,
    engine: live ? "live" : "scripted",
    live: live ? { turn: "idle", steps: 0 } : undefined,
    computeTarget: { kind: "managed", id: "managed" },
    usage: { model: 0, compute: 0, limit: 10 },
  };
  const [row] = await ctx.db
    .insert(schema.agentWorkspaces)
    .values({
      accountId: seed!.accountId,
      ownerUserId: seed!.ownerUserId,
      projectId: seed!.projectId,
      slug: `wake-${randomUUID()}`,
      name: "Wake workspace",
      model: seed!.model,
      status,
      body,
    })
    .returning();
  return row!;
}
const read = async (id: string) =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
const events = (id: string) =>
  ctx.db
    .select()
    .from(schema.agentEvents)
    .where(eq(schema.agentEvents.workspaceId, id))
    .orderBy(schema.agentEvents.seq);
const send = (id: string, extra = {}) =>
  trpc(ctx.app, pawel, "mutation", "agents.send", {
    workspaceId: id,
    message: "Get the app running",
    idempotencyKey: key(),
    ...extra,
  });
const settle = () => runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 60_000), 200);

it("wakes a stopped workspace once and delivers its queued message once after boot", async () => {
  const row = await fixture();
  const input = { expectedRevision: row.revision, idempotencyKey: key() };
  const first = await send(row.id, input);
  const replay = await send(row.id, input);
  expect(first.status, first.message).toBe(200);
  expect(first.data.status).toBe("starting");
  expect(replay.data).toEqual(first.data);
  expect((await read(row.id)).revision).toBe(row.revision + 1);
  expect(first.data.body.instructionQueue).toHaveLength(1);
  const duplicateStart = await trpc(ctx.app, pawel, "mutation", "agents.startWorkspace", {
    workspaceId: row.id,
    expectedRevision: first.data.revision,
    idempotencyKey: key(),
  });
  expect(duplicateStart.code).toBe("BAD_REQUEST");
  await settle();
  await settle();
  expect((await read(row.id)).body).toMatchObject({ instructionQueue: [] });
  expect((await events(row.id)).filter((event) => event.kind === "user")).toHaveLength(1);
  expect((await events(row.id)).filter((event) => event.text.startsWith("Workspace restored"))).toHaveLength(1);
  expect((await read(row.id)).status).not.toBe("starting");
  expect((await send(row.id, { expectedRevision: row.revision })).code).toBe("PRECONDITION_FAILED");
});

it.each(["limit", "host", "deletion"])("keeps a stopped message queued with one visible %s reason", async (blocker) => {
  const row = await fixture("stopped", true);
  const body = row.body as WorkspaceBody;
  if (blocker === "limit") body.usage = { model: 10, compute: 0, limit: 10 };
  if (blocker === "host") {
    const [host] = await ctx.db
      .insert(schema.hosts)
      .values({
        accountId: row.accountId,
        ownerUserId: row.ownerUserId,
        name: "Offline laptop",
        os: "linux",
        arch: "x64",
        osVersion: "test",
        version: "0.1.0",
      })
      .returning();
    body.computeTarget = { kind: "host", id: host!.id };
  }
  if (blocker === "deletion")
    await ctx.db
      .update(schema.projects)
      .set({ settings: { deletion: { jobId: randomUUID() } } })
      .where(eq(schema.projects.id, row.projectId));
  await ctx.db.update(schema.agentWorkspaces).set({ body }).where(eq(schema.agentWorkspaces.id, row.id));
  try {
    const result = await send(row.id);
    expect(result.status, result.message).toBe(200);
    expect(result.data.status).toBe("stopped");
    expect(result.data.body.live.turn).toBe("pending");
    expect(await pendingRun(ctx.db, row.id)).toBeNull();
    const history = await events(row.id);
    expect(history.filter((event) => event.kind === "user")).toHaveLength(1);
    const reasons = history.filter((event) => event.kind === "system");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]!.text).toMatch(
      blocker === "limit" ? /spending limit/ : blocker === "host" ? /offline/ : /being deleted/,
    );
    expect(reasons[0]!.data).toMatchObject({ workspaceStartBlocked: true });
    expect((await read(row.id)).body).toMatchObject({ generation: 0 });
    const limitChange = await trpc(ctx.app, pawel, "mutation", "agents.setLimit", {
      workspaceId: row.id,
      expectedRevision: result.data.revision,
      limit: 20,
      idempotencyKey: key(),
    });
    expect(limitChange.code).toBe(blocker === "deletion" ? "CONFLICT" : undefined);
  } finally {
    if (blocker === "deletion")
      await ctx.db.update(schema.projects).set({ settings: {} }).where(eq(schema.projects.id, row.projectId));
  }
});

it.each([false, true])("keeps an intentionally paused agent paused (live: %s)", async (live) => {
  const row = await fixture("paused", live);
  const result = await send(row.id);
  expect(result.data.status).toBe("paused");
  expect(result.data.body.pauseReason).toBe("user");
  await settle();
  expect((await read(row.id)).status).toBe("paused");
  expect((await events(row.id)).some((event) => /until you resume/.test(event.text))).toBe(true);
});

it.each(["stopped", "running", "paused"])("saving keys delivers the restart note while %s", async (status) => {
  const row = await fixture(status, true);
  const request = { name: `WAKE_KEY_${status.toUpperCase()}`, why: "Run the app" };
  await ctx.db.insert(schema.agentEvents).values({
    accountId: row.accountId,
    ownerUserId: row.ownerUserId,
    workspaceId: row.id,
    seq: 1,
    kind: "question",
    text: "Add the app key",
    data: secretQuestionData(request, row.id, 1),
  });
  const input = {
    questionId: `${row.id}:1`,
    expectedRevision: 1,
    items: [{ name: request.name, value: "private-test-value", mode: "app", hosts: [] }],
    idempotencyKey: key(),
  };
  const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", input);
  expect(result.status, result.message).toBe(200);
  expect((await trpc(ctx.app, pawel, "mutation", "secrets.answer", input)).data).toEqual(result.data);
  const saved = await read(row.id);
  expect(saved.status).toBe(status === "stopped" ? "starting" : status);
  expect((saved.body as WorkspaceBody).live?.turn).toBe("pending");
  const messages = (await events(row.id)).filter((event) => event.kind === "user");
  expect(messages).toHaveLength(1);
  expect(ownerText(messages[0]!)).toContain(
    `The owner added 1 keys: ${request.name}. Restart the apps that need them.`,
  );
  expect(JSON.stringify(messages)).not.toContain("private-test-value");
});

it("Skip for now does not start a stopped workspace", async () => {
  const row = await fixture("stopped", true);
  const request = { name: "SKIPPED_WAKE_KEY", why: "Optional app" };
  await ctx.db.insert(schema.agentEvents).values({
    accountId: row.accountId,
    ownerUserId: row.ownerUserId,
    workspaceId: row.id,
    seq: 1,
    kind: "question",
    text: "Add the app key",
    data: secretQuestionData(request, row.id, 1),
  });
  const result = await trpc(ctx.app, pawel, "mutation", "secrets.answer", {
    questionId: `${row.id}:1`,
    expectedRevision: 1,
    skip: true,
    idempotencyKey: key(),
  });
  expect(result.status, result.message).toBe(200);
  expect((await read(row.id)).status).toBe("stopped");
  expect(await pendingRun(ctx.db, row.id)).toBeNull();
  expect((await events(row.id)).filter((event) => event.kind === "system")).toHaveLength(0);
});

it("keeps a wake queued at the member monthly limit instead of changing stopped into paused", async () => {
  const row = await fixture("stopped", true);
  const memberScope = and(
    eq(schema.accountMembers.accountId, row.accountId),
    eq(schema.accountMembers.userId, row.ownerUserId),
  );
  const [before] = await ctx.db.select().from(schema.accountMembers).where(memberScope);
  await ctx.db.update(schema.accountMembers).set({ monthlyLimit: 0 }).where(memberScope);
  try {
    const result = await send(row.id);
    expect(result.status, result.message).toBe(200);
    expect(result.data.status).toBe("stopped");
    expect(result.data.body.live.turn).toBe("pending");
    expect((await events(row.id)).filter((event) => event.kind === "system").map((event) => event.text)).toEqual([
      "Your message is queued. Member monthly budget reached.",
    ]);
    const start = await trpc(ctx.app, pawel, "mutation", "agents.startWorkspace", {
      workspaceId: row.id,
      expectedRevision: result.data.revision,
      idempotencyKey: key(),
    });
    expect(start.code).toBe("BAD_REQUEST");
  } finally {
    await ctx.db.update(schema.accountMembers).set({ monthlyLimit: before!.monthlyLimit }).where(memberScope);
  }
});

it.each([false, true])(
  "a stopped message queues and wakes without answering an open keys question (live: %s)",
  async (live) => {
    const row = await fixture("stopped", live);
    const request = { name: "STILL_REQUESTED_KEY", why: "Configure the app" };
    await ctx.db.insert(schema.agentEvents).values({
      accountId: row.accountId,
      ownerUserId: row.ownerUserId,
      workspaceId: row.id,
      seq: 1,
      kind: "question",
      text: "Add the app key",
      data: secretQuestionData(request, row.id, 1),
    });
    const result = await send(row.id);
    expect(result.status, result.message).toBe(200);
    expect(result.data.status).toBe("starting");
    expect(result.data.body.answered["1"]).toBeUndefined();
    expect((await events(row.id)).filter((event) => event.kind === "user")[0]?.data).not.toHaveProperty("answers");
  },
);

it.each([false, true])("paused messages preserve both the pause and an open keys question (live: %s)", async (live) => {
  const row = await fixture("paused", live);
  const request = { name: "PAUSED_REQUESTED_KEY", why: "Configure the app" };
  await ctx.db.insert(schema.agentEvents).values({
    accountId: row.accountId,
    ownerUserId: row.ownerUserId,
    workspaceId: row.id,
    seq: 1,
    kind: "question",
    text: "Add the app key",
    data: secretQuestionData(request, row.id, 1),
  });
  const result = await send(row.id);
  expect(result.status, result.message).toBe(200);
  expect(result.data.status).toBe("paused");
  expect(result.data.body.answered["1"]).toBeUndefined();
});

it.each([false, true])(
  "a stopped answer to an ordinary question delivers after boot, or keeps only the blocked reason (blocked: %s)",
  async (blocked) => {
    const row = await fixture();
    if (blocked)
      await ctx.db
        .update(schema.agentWorkspaces)
        .set({ body: { ...(row.body as WorkspaceBody), usage: { model: 10, compute: 0, limit: 10 } } })
        .where(eq(schema.agentWorkspaces.id, row.id));
    await ctx.db.insert(schema.agentEvents).values({
      accountId: row.accountId,
      ownerUserId: row.ownerUserId,
      workspaceId: row.id,
      seq: 1,
      kind: "question",
      text: "Which app should start?",
      data: { options: ["Site", "API"] },
    });
    const result = await send(row.id);
    expect(result.status, result.message).toBe(200);
    expect(result.data.status).toBe(blocked ? "stopped" : "starting");
    expect(result.data.body.instructionQueue).toHaveLength(1);
    expect((await events(row.id)).filter((event) => event.kind === "agent")).toHaveLength(0);
    expect((await events(row.id)).filter((event) => event.kind === "system")).toHaveLength(blocked ? 1 : 0);
    await settle();
    expect(((await read(row.id)).body as WorkspaceBody).instructionQueue).toHaveLength(blocked ? 1 : 0);
  },
);
