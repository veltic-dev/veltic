import { runDueJobs, schema } from "@veltic/db";
import { productAgentSettings, realtimeContracts, type EventInput, type ScopeEvent } from "@veltic/shared";
import { and, eq, lte, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, type RawData } from "ws";
import { createEventSource, pruneRealtimeEvents, realtimeRetentionMs, scopeEvents } from "../src/realtime.ts";
import { createAuth, resolveAuth } from "../src/auth.ts";
import { loadConfig } from "../src/env.ts";
import { loadIds } from "./fixtures/env.ts";
import { realtimeFixtures } from "./fixtures/realtime.ts";
import { jobHandlers } from "../src/jobs.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let origin: string;
const sockets = new Set<WebSocket>();
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  origin = await ctx.app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(async () => {
  sockets.forEach((connection) => connection.terminate());
  await ctx?.stop();
});
function socket(session: Session | null, input: EventInput) {
  const ws = new WebSocket(origin.replace("http", "ws") + "/trpc", {
    headers: { ...(session ? { cookie: session.cookie } : {}), origin: WEB },
  });
  sockets.add(ws);
  const messages: Array<{
    result?: { type: string; data?: { id: string; data: ScopeEvent } };
    error?: { data: { code: string } };
  }> = [];
  ws.on("message", (data: RawData) => messages.push(JSON.parse(data.toString())));
  ws.on("open", () =>
    ws.send(JSON.stringify({ id: 1, method: "subscription", params: { path: realtimeContracts.events.name, input } })),
  );
  ws.on("error", () => {});
  return {
    ws,
    messages,
    changes: () => messages.flatMap((m) => (m.result?.type === "data" && m.result.data ? [m.result.data] : [])),
  };
}
async function ready(session: Session, input: EventInput) {
  const stream = socket(session, input);
  await expect.poll(() => stream.changes().length).toBeGreaterThan(0);
  expect(stream.changes()[0]!.data.topic).toBe("ready");
  return stream;
}
async function createTask(title: string) {
  const res = await trpc(ctx.app, sarah, "mutation", "board.createTask", {
    projectId: ids.lumen,
    title,
    repos: [],
    idempotencyKey: key(),
  });
  expect(res.status).toBe(200);
  return res.data;
}
const projectInput = (): EventInput => ({ scope: "project", projectId: ids.lumen });
const restore = async <T>(table: T, rows: unknown[]) => {
  if (rows.length)
    await ctx.db
      .insert(table as typeof schema.projectMembers)
      .values(rows as (typeof schema.projectMembers.$inferInsert)[])
      .onConflictDoNothing();
};

describe("subscription authorization", () => {
  it.each(["viewer", "guest"] as const)(
    "allows %s project and personal streams while blocking mutations",
    async (who) => {
      const session = await signIn(ctx.app, who);
      const project = await ready(session, projectInput());
      const account = await ready(session, { scope: "account" });
      try {
        expect((await trpc(ctx.app, session, "query", "board.listTasks", { projectId: ids.lumen })).status).toBe(200);
        expect(
          (
            await trpc(ctx.app, session, "mutation", "board.createTask", {
              projectId: ids.lumen,
              title: "Forbidden",
              repos: [],
              idempotencyKey: key(),
            })
          ).code,
        ).toBe("NOT_FOUND");
        expect(
          (
            await trpc(ctx.app, session, "mutation", "integrations.connect", {
              projectId: ids.lumen,
              provider: "linear",
              idempotencyKey: key(),
            })
          ).code,
        ).toBe("NOT_FOUND");
      } finally {
        project.ws.close();
        account.ws.close();
      }
    },
  );
  it("rejects signed-out upgrades", async () => {
    const stream = socket(null, projectInput());
    let status = 0;
    stream.ws.on("unexpected-response", (_req, response) => {
      status = response.statusCode ?? 0;
      response.resume();
      stream.ws.terminate();
    });
    await expect.poll(() => status).toBe(401);
  });
  it("covers registry fixtures for nonmembers and foreign accounts", async () => {
    const fixtures = await realtimeFixtures({ ...ctx, pawel, ids });
    const input = fixtures[realtimeContracts.events.name] as EventInput;
    for (const session of [sarah, olga]) {
      const stream = socket(session, input);
      await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
      expect(stream.changes()).toEqual([]);
      stream.ws.close();
    }
    for (const session of [sarah, olga]) {
      const stream = socket(session, { scope: "workspace", workspaceId: ids.pawelLumen });
      await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
      stream.ws.close();
    }
  });
  it("keeps private event content out of project and other owners' account logs", async () => {
    const project = await ready(sarah, projectInput());
    const account = await ready(sarah, { scope: "account" });
    const privateStream = await ready(pawel, { scope: "workspace", workspaceId: ids.pawelLumen });
    const before = account.changes().at(-1)!.id;
    const [workspace] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
    const sequenceRows = (
      await ctx.db.execute(
        sql`select coalesce(max(seq), 0) + 1 as seq from agent_events where workspace_id = ${ids.pawelLumen}`,
      )
    ).rows as Array<{ seq: string }>;
    const seq = sequenceRows[0]!.seq;
    await ctx.db.insert(schema.agentEvents).values({
      accountId: workspace!.accountId,
      ownerUserId: "user_pawel",
      workspaceId: ids.pawelLumen,
      seq: Number(seq),
      kind: "system",
      text: "secret prompt",
    });
    await expect.poll(() => privateStream.changes().at(-1)?.data.sourceSeq).toBe(String(seq));
    expect(project.changes()).toHaveLength(1);
    expect(account.changes().at(-1)!.id).toBe(before);
    expect(JSON.stringify(privateStream.messages)).not.toContain("secret prompt");
    [project, account, privateStream].forEach((s) => s.ws.close());
  });
});

it("streams backup, restore and blocked connection progress only to their owner", async () => {
  const project = await ready(sarah, projectInput());
  const account = await ready(sarah, { scope: "account" });
  const workspace = await ready(pawel, { scope: "workspace", workspaceId: ids.pawelLumen });
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const scope = { accountId: row!.accountId, ownerUserId: "user_pawel", workspaceId: ids.pawelLumen };
  try {
    await ctx.db.insert(schema.sandboxWorkspaceSettings).values({ ...scope, allowances: ["private-api.example"] });
    const [backup] = await ctx.db.insert(schema.sandboxBackups).values(scope).returning();
    await ctx.db
      .update(schema.sandboxBackups)
      .set({ status: "succeeded" })
      .where(eq(schema.sandboxBackups.id, backup!.id));
    const [restoring] = await ctx.db
      .insert(schema.sandboxRestores)
      .values({ ...scope, backupId: backup!.id })
      .returning();
    await ctx.db
      .update(schema.sandboxRestores)
      .set({ status: "running" })
      .where(eq(schema.sandboxRestores.id, restoring!.id));
    await ctx.db
      .update(schema.sandboxRestores)
      .set({ status: "succeeded", report: { path: "private.sqlite" } })
      .where(eq(schema.sandboxRestores.id, restoring!.id));
    const sequence = await ctx.db.execute(
      sql`select coalesce(max(seq), 0) + 1 as seq from agent_events where workspace_id = ${ids.pawelLumen}`,
    );
    const seq = Number(sequence.rows[0]!.seq);
    await ctx.db.insert(schema.agentEvents).values({
      ...scope,
      seq,
      kind: "system",
      text: "blocked: secret-host.example",
      data: { egress: true, reason: "denied" },
    });
    await expect.poll(() => workspace.changes().at(-1)?.data.sourceSeq).toBe(String(seq));
    const topics = workspace.changes().map((event) => event.data.topic);
    expect(topics.filter((topic) => topic === "sandbox_backups")).toHaveLength(2);
    expect(topics.filter((topic) => topic === "sandbox_restores")).toHaveLength(3);
    expect(topics).toContain("sandbox_workspace_settings");
    expect(project.changes()).toHaveLength(1);
    expect(account.changes()).toHaveLength(1);
    expect(JSON.stringify(workspace.messages)).not.toMatch(/private-api|private.sqlite|secret-host|denied/);
    const otherLogs = await ctx.db
      .select()
      .from(schema.realtimeEvents)
      .where(
        and(
          eq(schema.realtimeEvents.scopeKey, `${row!.accountId}:project:${ids.lumen}`),
          sql`${schema.realtimeEvents.cursor} > ${BigInt(project.changes()[0]!.id)}`,
        ),
      );
    expect(otherLogs).toEqual([]);
  } finally {
    [project, account, workspace].forEach((stream) => stream.ws.close());
  }
});

it("notifies project readers about review checks, project agent runs and suggestions", async () => {
  const stream = await ready(sarah, projectInput());
  const created = await trpc(ctx.app, pawel, "mutation", "product.create", {
    projectId: ids.lumen,
    kind: "walkthrough",
    name: "Realtime walkthrough",
    settings: productAgentSettings.parse({}),
    idempotencyKey: key(),
  });
  expect(created.status, created.message).toBe(200);
  await runDueJobs(ctx.db, jobHandlers, new Date(Date.now() + 3000));
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [review] = await ctx.db
    .insert(schema.sharedChanges)
    .values({
      accountId: workspace!.accountId,
      projectId: ids.lumen,
      taskId: ids.lum24,
      authorUserId: "user_pawel",
      body: { checks: [{ name: "test", status: "running" }] },
    })
    .returning();
  await ctx.db
    .update(schema.sharedChanges)
    .set({
      body: { checks: [{ name: "test", status: "passed", output: "private check output" }] },
      revision: 1,
    })
    .where(eq(schema.sharedChanges.id, review!.id));
  try {
    await expect.poll(() => stream.changes().filter((event) => event.data.topic === "shared_changes").length).toBe(2);
    expect(stream.changes().map((event) => event.data.topic)).toEqual(
      expect.arrayContaining(["product_agents", "product_agent_runs", "product_suggestions", "product_agent_memory"]),
    );
    expect(JSON.stringify(stream.messages)).not.toContain("private check output");
  } finally {
    stream.ws.close();
  }
});

it("scopes integration events through their install and keeps personal links private", async () => {
  const project = await ready(sarah, projectInput());
  const unrelated = await ready(pawel, { scope: "project", projectId: ids.ferryman });
  const owner = await ready(pawel, { scope: "account" });
  const other = await ready(sarah, { scope: "account" });
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const connected = await trpc(ctx.app, pawel, "mutation", "integrations.connect", {
    projectId: ids.lumen,
    provider: "linear",
    idempotencyKey: key(),
  });
  expect(connected.status, connected.message).toBe(200);
  const installId = connected.data.id as string;
  const common = { accountId: workspace!.accountId, installId, provider: "linear" };
  try {
    const [inbound] = await ctx.db
      .insert(schema.integrationInboundEvents)
      .values({
        ...common,
        deliveryId: key(),
        kind: "issue.updated",
        payload: { secret: "raw provider payload" },
      })
      .returning();
    await ctx.db
      .update(schema.integrationInboundEvents)
      .set({ status: "processed" })
      .where(eq(schema.integrationInboundEvents.id, inbound!.id));
    await ctx.db
      .insert(schema.integrationOutboundCalls)
      .values({ ...common, method: "issue.update", dedupeKey: key() });
    await expect
      .poll(() => project.changes().filter((event) => event.data.topic === "integration_outbound_calls").length)
      .toBe(1);
    expect(project.changes().filter((event) => event.data.topic === "integration_inbound_events")).toHaveLength(2);
    expect(project.changes().map((event) => event.data.topic)).toContain("integration_installs");
    expect(unrelated.changes()).toHaveLength(1);
    expect(JSON.stringify(project.messages)).not.toContain("raw provider payload");
    const before = project.changes().length;
    const [link] = await ctx.db
      .insert(schema.integrationAccountLinks)
      .values({
        ...common,
        userId: "user_pawel",
        externalUserId: "private-account",
        externalUserName: "Private account",
      })
      .returning();
    await ctx.db.delete(schema.integrationAccountLinks).where(eq(schema.integrationAccountLinks.id, link!.id));
    await expect
      .poll(() => owner.changes().filter((event) => event.data.topic === "integration_account_links").length)
      .toBe(2);
    expect(project.changes()).toHaveLength(before);
    expect(other.changes().some((event) => event.data.topic === "integration_account_links")).toBe(false);
    expect(JSON.stringify(owner.messages)).not.toMatch(/private-account|Private account/);
  } finally {
    [project, unrelated, owner, other].forEach((stream) => stream.ws.close());
  }
});

it("replays each committed cursor once, preserves source sequences and crosses API processes", async () => {
  const stream = await ready(pawel, projectInput());
  const cursor = stream.changes()[0]!.id;
  await createTask("Realtime first");
  await createTask("Realtime second");
  await expect.poll(() => stream.changes().filter((e) => e.data.topic === "task_events").length).toBe(2);
  const expected = stream.changes().slice(1);
  expect(expected.every((event) => event.id === event.data.cursor)).toBe(true);
  expect(
    expected.filter((event) => event.data.topic === "task_events").every((event) => event.data.sourceSeq !== null),
  ).toBe(true);
  const source = await createEventSource(ctx.db);
  const auth = createAuth(ctx.db, loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }));
  const actor = await resolveAuth(auth, ctx.db, { cookie: pawel.cookie });
  const abort = new AbortController();
  const resumed = scopeEvents(
    { db: ctx.db, auth: actor, events: source },
    { ...projectInput(), lastEventId: cursor },
    abort.signal,
  );
  const replay: ScopeEvent[] = [];
  for (let i = 0; i < expected.length; i++) replay.push((await resumed.next()).value!);
  expect(replay.map((e) => e.cursor)).toEqual(expected.map((e) => e.id));
  const next = resumed.next();
  await createTask("Realtime on another listener");
  expect((await next).value!.topic).toBe("tasks");
  abort.abort();
  await resumed.return(undefined);
  await source.close();
  stream.ws.close();
});

it("does not publish rolled-back changes or consume their cursor", async () => {
  const stream = await ready(pawel, projectInput());
  const cursor = BigInt(stream.changes()[0]!.id);
  await expect(
    ctx.db.transaction(async (tx) => {
      await tx.update(schema.tasks).set({ title: "Rolled back" }).where(eq(schema.tasks.id, ids.lum24));
      throw new Error("rollback");
    }),
  ).rejects.toThrow("rollback");
  await createTask("After rollback");
  await expect.poll(() => stream.changes().length).toBe(3);
  expect(stream.changes().map((e) => BigInt(e.id))).toEqual([cursor, cursor + 1n, cursor + 2n]);
  stream.ws.close();
});

it("revokes direct membership on an already-open board before any later updates", async () => {
  const inherited = await ctx.db
    .delete(schema.teamMembers)
    .where(eq(schema.teamMembers.userId, "user_sarah"))
    .returning();
  const stream = await ready(sarah, projectInput());
  let removed: (typeof schema.projectMembers.$inferSelect)[] = [];
  try {
    removed = await ctx.db
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_sarah")))
      .returning();
    await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
    await ctx.db.update(schema.tasks).set({ title: "After revocation" }).where(eq(schema.tasks.id, ids.lum24));
    expect(stream.changes()).toHaveLength(1);
  } finally {
    stream.ws.close();
    await restore(schema.projectMembers, removed);
    await restore(schema.teamMembers, inherited);
  }
});

it("revokes team-derived read access after leaving the team", async () => {
  const direct = await ctx.db
    .delete(schema.projectMembers)
    .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_sarah")))
    .returning();
  const stream = await ready(sarah, projectInput());
  let inherited: (typeof schema.teamMembers.$inferSelect)[] = [];
  try {
    inherited = await ctx.db.delete(schema.teamMembers).where(eq(schema.teamMembers.userId, "user_sarah")).returning();
    await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
  } finally {
    stream.ws.close();
    await restore(schema.projectMembers, direct);
    await restore(schema.teamMembers, inherited);
  }
});

it("preserves Viewer read access and closes streams when sessions expire", async () => {
  const stream = await ready(sarah, { scope: "workspace", workspaceId: ids.sarahLumen });
  const [member] = await ctx.db
    .select()
    .from(schema.accountMembers)
    .where(eq(schema.accountMembers.userId, "user_sarah"));
  try {
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: "viewer" })
      .where(eq(schema.accountMembers.userId, "user_sarah"));
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ name: "Still readable" })
      .where(eq(schema.agentWorkspaces.id, ids.sarahLumen));
    await expect.poll(() => stream.changes().length).toBe(2);
    expect(stream.messages.some((m) => m.error)).toBe(false);
    const organization = socket(sarah, { scope: "account" });
    await expect.poll(() => organization.changes().length).toBe(1);
    await ctx.db
      .update(schema.session)
      .set({ expiresAt: new Date(0) })
      .where(eq(schema.session.userId, "user_sarah"));
    await expect.poll(() => stream.ws.readyState).toBe(WebSocket.CLOSED);
    organization.ws.close();
  } finally {
    await ctx.db
      .update(schema.accountMembers)
      .set({ role: member!.role })
      .where(eq(schema.accountMembers.userId, "user_sarah"));
    sarah = await signIn(ctx.app, "sarah");
  }
});

it("revokes grant-bound streams as soon as a share is revoked", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [grant] = await ctx.db
    .insert(schema.previewGrants)
    .values({
      accountId: workspace!.accountId,
      projectId: ids.lumen,
      workspaceId: ids.pawelLumen,
      ownerUserId: "user_pawel",
      tokenHash: key(),
      audience: "project",
      mode: "live",
      service: "web",
      expiresAt: new Date(Date.now() + 60_000),
    })
    .returning();
  const stream = await ready(pawel, { scope: "workspace", workspaceId: ids.pawelLumen, grantId: grant!.id });
  await ctx.db
    .update(schema.previewGrants)
    .set({ revokedAt: new Date() })
    .where(eq(schema.previewGrants.id, grant!.id));
  await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
  expect(stream.changes()).toHaveLength(1);
  stream.ws.close();
});

it("closes sockets on sign-out, including other tabs using that session", async () => {
  const session = await signIn(ctx.app, "sarah");
  const first = await ready(session, projectInput());
  const second = await ready(session, { scope: "account" });
  await ctx.app.inject({ method: "POST", url: "/api/auth/sign-out", headers: { cookie: session.cookie, origin: WEB } });
  await expect.poll(() => first.ws.readyState).toBe(WebSocket.CLOSED);
  await expect.poll(() => second.ws.readyState).toBe(WebSocket.CLOSED);
});

it("serves SSE with bearer authorization and Last-Event-ID replay", async () => {
  const project = await ready(pawel, projectInput());
  const cursor = project.changes()[0]!.id;
  await createTask("SSE replay");
  const abort = new AbortController();
  const response = await fetch(`${origin}/v1/events?scope=project&projectId=${ids.lumen}`, {
    headers: { authorization: `Bearer ${pawel.token}`, "last-event-id": cursor },
    signal: abort.signal,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("text/event-stream");
  const reader = response.body!.getReader();
  let received = "";
  while (!received.includes("task_events")) received += new TextDecoder().decode((await reader.read()).value);
  expect(received).toContain(`id: ${BigInt(cursor) + 1n}`);
  expect(received).not.toContain(`id: ${cursor}\n`);
  abort.abort();
  await reader.cancel().catch(() => {});
  expect(
    (
      await fetch(`${origin}/v1/events?scope=workspace&workspaceId=${ids.pawelLumen}`, {
        headers: { authorization: `Bearer ${sarah.token}` },
      })
    ).status,
  ).toBe(404);
  expect((await fetch(`${origin}/v1/events?scope=account`)).status).toBe(401);
  project.ws.close();
});

it("stops a suspended replay batch when access is revoked", async () => {
  const source = await createEventSource(ctx.db);
  const auth = createAuth(ctx.db, loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }));
  const actor = await resolveAuth(auth, ctx.db, { cookie: sarah.cookie });
  const abort = new AbortController();
  const initial = scopeEvents({ db: ctx.db, auth: actor, events: source }, projectInput(), abort.signal);
  const cursor = (await initial.next()).value!.cursor;
  await initial.return(undefined);
  await createTask("Buffered first");
  await createTask("Buffered second");
  const replay = scopeEvents(
    { db: ctx.db, auth: actor, events: source },
    { ...projectInput(), lastEventId: cursor },
    abort.signal,
  );
  expect((await replay.next()).value!.cursor).toBe(String(BigInt(cursor) + 1n));
  const notified = Promise.withResolvers<void>();
  const unwatch = source.watch((wake) => {
    if ("access" in wake) notified.resolve();
  });
  const removed = await ctx.db.transaction(async (tx) => ({
    direct: await tx
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_sarah")))
      .returning(),
    inherited: await tx.delete(schema.teamMembers).where(eq(schema.teamMembers.userId, "user_sarah")).returning(),
  }));
  try {
    await notified.promise;
    await expect(replay.next()).rejects.toMatchObject({ code: "NOT_FOUND" });
  } finally {
    abort.abort();
    unwatch();
    await replay.return(undefined);
    await source.close();
    await restore(schema.projectMembers, removed.direct);
    await restore(schema.teamMembers, removed.inherited);
  }
});

it("keeps concurrent writers in commit order without cursor gaps", async () => {
  const stream = await ready(pawel, projectInput());
  const cursor = BigInt(stream.changes()[0]!.id);
  const tasks = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, ids.lumen)).limit(4);
  await Promise.all(
    tasks.map((task, index) =>
      ctx.db.transaction((tx) =>
        tx
          .update(schema.tasks)
          .set({ title: `Concurrent writer ${index}` })
          .where(eq(schema.tasks.id, task.id)),
      ),
    ),
  );
  await expect.poll(() => stream.changes().length).toBe(tasks.length + 1);
  expect(stream.changes().map((e) => BigInt(e.id))).toEqual(
    Array.from({ length: tasks.length + 1 }, (_, i) => cursor + BigInt(i)),
  );
  stream.ws.close();
});

it("closes idle sockets after sign-out", async () => {
  const session = await signIn(ctx.app, "sarah");
  const ws = new WebSocket(origin.replace("http", "ws") + "/trpc", {
    headers: { cookie: session.cookie, origin: WEB },
  });
  sockets.add(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  await ctx.app.inject({ method: "POST", url: "/api/auth/sign-out", headers: { cookie: session.cookie, origin: WEB } });
  await expect.poll(() => ws.readyState).toBe(WebSocket.CLOSED);
});

it("closes an open SSE stream after membership revocation", async () => {
  const controller = new AbortController();
  const response = await fetch(`${origin}/v1/events?scope=project&projectId=${ids.lumen}`, {
    headers: { cookie: sarah.cookie },
    signal: controller.signal,
  });
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let text = "";
  while (!text.includes('"topic":"ready"')) text += new TextDecoder().decode((await reader.read()).value);
  const removed = await ctx.db.transaction(async (tx) => ({
    direct: await tx
      .delete(schema.projectMembers)
      .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_sarah")))
      .returning(),
    inherited: await tx.delete(schema.teamMembers).where(eq(schema.teamMembers.userId, "user_sarah")).returning(),
  }));
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    expect(text).toContain("event: revoked");
    expect(text).not.toContain('"topic":"tasks"');
  } finally {
    controller.abort();
    await reader.cancel().catch(() => {});
    await restore(schema.projectMembers, removed.direct);
    await restore(schema.teamMembers, removed.inherited);
  }
});

it("projects opposite shared/private write orders without locking domain writers", async () => {
  const tasks = await ctx.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, ids.lumen)).limit(2);
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const writes = await Promise.all([
    ctx.db.transaction(async (tx) => {
      await tx.update(schema.tasks).set({ title: "Shared then private" }).where(eq(schema.tasks.id, tasks[0]!.id));
      first.resolve();
      await second.promise;
      await tx
        .update(schema.agentWorkspaces)
        .set({ name: "Shared then private" })
        .where(eq(schema.agentWorkspaces.id, ids.sarahLumen));
    }),
    ctx.db.transaction(async (tx) => {
      await tx
        .update(schema.agentWorkspaces)
        .set({ name: "Private then shared" })
        .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
      second.resolve();
      await first.promise;
      await tx.update(schema.tasks).set({ title: "Private then shared" }).where(eq(schema.tasks.id, tasks[1]!.id));
    }),
  ]);
  expect(writes).toHaveLength(2);
});

it("paginates a long replay with contiguous cursors", async () => {
  const source = await createEventSource(ctx.db);
  const actor = await resolveAuth(
    createAuth(ctx.db, loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB })),
    ctx.db,
    { cookie: pawel.cookie },
  );
  const abort = new AbortController();
  const initial = scopeEvents({ db: ctx.db, auth: actor, events: source }, projectInput(), abort.signal);
  const cursor = BigInt((await initial.next()).value!.cursor);
  await initial.return(undefined);
  await ctx.db.execute(sql`select realtime_emit(${actor!.accountId}::uuid,
    ${`${actor!.accountId}:project:${ids.lumen}`}, null, 'tasks') from generate_series(1, 300)`);
  const replay = scopeEvents(
    { db: ctx.db, auth: actor, events: source },
    { ...projectInput(), lastEventId: String(cursor) },
    abort.signal,
  );
  try {
    for (let i = 1; i <= 300; i++) expect((await replay.next()).value!.cursor).toBe(String(cursor + BigInt(i)));
  } finally {
    abort.abort();
    await replay.return(undefined);
    await source.close();
  }
});

describe("realtime retention", () => {
  let source: Awaited<ReturnType<typeof createEventSource>>;
  let actor: NonNullable<Awaited<ReturnType<typeof resolveAuth>>>;
  let input: EventInput;
  let scopeKey: string;
  let cursor: bigint;
  let abort: AbortController;
  const streams = new Set<AsyncGenerator<ScopeEvent>>();
  const stream = (lastEventId?: bigint) => {
    const events = scopeEvents(
      { db: ctx.db, auth: actor, events: source },
      { ...input, ...(lastEventId !== undefined ? { lastEventId: String(lastEventId) } : {}) },
      abort.signal,
    );
    streams.add(events);
    return events;
  };
  const emit = async (count = 1) => {
    await ctx.db.execute(sql`select realtime_emit(${actor.accountId}::uuid,
      ${scopeKey}, null, 'tasks') from generate_series(1, ${count})`);
    await source.flush();
  };
  const age = (through: bigint) =>
    ctx.db
      .update(schema.realtimeEvents)
      .set({ createdAt: new Date(Date.now() - realtimeRetentionMs - 60_000) })
      .where(and(eq(schema.realtimeEvents.scopeKey, scopeKey), lte(schema.realtimeEvents.cursor, through)));
  const rows = () => ctx.db.select().from(schema.realtimeEvents).where(eq(schema.realtimeEvents.scopeKey, scopeKey));

  beforeEach(async () => {
    abort = new AbortController();
    source = await createEventSource(ctx.db);
    actor = (await resolveAuth(
      createAuth(ctx.db, loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB })),
      ctx.db,
      { cookie: pawel.cookie },
    ))!;
    const [project] = await ctx.db
      .insert(schema.projects)
      .values({ accountId: actor.accountId, slug: key(), key: key(), name: "Retention" })
      .returning();
    await ctx.db
      .insert(schema.projectMembers)
      .values({ accountId: actor.accountId, projectId: project!.id, userId: actor.userId, role: "admin" });
    input = { scope: "project", projectId: project!.id };
    scopeKey = `${actor.accountId}:project:${project!.id}`;
    const initial = stream();
    cursor = BigInt((await initial.next()).value!.cursor);
    await initial.return(undefined);
  });
  afterEach(async () => {
    abort.abort();
    for (const events of streams) await events.return(undefined);
    streams.clear();
    await source?.close();
  });

  it("prunes seven-day event prefixes while preserving counters and fresh scopes", async () => {
    await emit(2);
    await age(cursor + 1n);
    const before = await ctx.db.select().from(schema.realtimeScopes).where(eq(schema.realtimeScopes.key, scopeKey));
    const unrelated = await ctx.db
      .select()
      .from(schema.realtimeEvents)
      .where(eq(schema.realtimeEvents.scopeKey, `${actor.accountId}:project:${ids.lumen}`));
    expect(await pruneRealtimeEvents(ctx.db)).toBe(Number(cursor + 1n));
    expect((await rows()).map((row) => row.cursor)).toEqual([cursor + 2n]);
    expect(await ctx.db.select().from(schema.realtimeScopes).where(eq(schema.realtimeScopes.key, scopeKey))).toEqual(
      before,
    );
    expect(
      await ctx.db
        .select()
        .from(schema.realtimeEvents)
        .where(eq(schema.realtimeEvents.scopeKey, `${actor.accountId}:project:${ids.lumen}`)),
    ).toEqual(unrelated);
    expect(await pruneRealtimeEvents(ctx.db)).toBe(0);
  });

  it("sends a resync checkpoint before continuing above a stale cursor", async () => {
    await emit(3);
    await age(cursor + 2n);
    await pruneRealtimeEvents(ctx.db);
    const stale = stream(cursor);
    expect((await stale.next()).value).toEqual({ cursor: String(cursor + 3n), topic: "resync", sourceSeq: null });
    await emit();
    expect((await stale.next()).value).toEqual({ cursor: String(cursor + 4n), topic: "tasks", sourceSeq: null });
  });

  it("prunes complete prefixes when an older timestamp follows a recent cursor", async () => {
    await emit(3);
    await ctx.db
      .update(schema.realtimeEvents)
      .set({ createdAt: new Date(Date.now() - realtimeRetentionMs - 60_000) })
      .where(and(eq(schema.realtimeEvents.scopeKey, scopeKey), eq(schema.realtimeEvents.cursor, cursor + 2n)));
    await pruneRealtimeEvents(ctx.db);
    expect((await rows()).map((row) => row.cursor)).toEqual([cursor + 3n]);
    expect((await stream(cursor).next()).value!.topic).toBe("resync");
  });

  it("replays from the exact retained boundary without requiring resync", async () => {
    await emit(3);
    await age(cursor + 2n);
    await pruneRealtimeEvents(ctx.db);
    expect((await stream(cursor + 2n).next()).value).toEqual({
      cursor: String(cursor + 3n),
      topic: "tasks",
      sourceSeq: null,
    });
  });

  it("keeps a resync boundary when an entire scope has expired", async () => {
    await emit();
    await age(cursor + 1n);
    await pruneRealtimeEvents(ctx.db);
    expect(await rows()).toEqual([]);
    expect((await stream(0n).next()).value).toEqual({ cursor: String(cursor + 1n), topic: "resync", sourceSeq: null });
    expect((await stream().next()).value).toEqual({ cursor: String(cursor + 1n), topic: "ready", sourceSeq: null });
    await expect(stream(cursor + 2n).next()).rejects.toMatchObject({ code: "NOT_FOUND" });
    await emit();
    expect((await rows()).map((row) => row.cursor)).toEqual([cursor + 2n]);
  });

  it("resyncs a slow replay when pruning overtakes the next batch", async () => {
    await emit(300);
    const replay = stream(cursor);
    expect((await replay.next()).value!.cursor).toBe(String(cursor + 1n));
    await age(cursor + 300n);
    await pruneRealtimeEvents(ctx.db);
    for (let i = 2; i <= 256; i++) expect((await replay.next()).value!.cursor).toBe(String(cursor + BigInt(i)));
    expect((await replay.next()).value).toEqual({ cursor: String(cursor + 300n), topic: "resync", sourceSeq: null });
  });

  it("authorizes stale cursor requests before revealing a resync boundary", async () => {
    await age(cursor);
    await pruneRealtimeEvents(ctx.db);
    for (const session of [sarah, olga]) {
      const denied = socket(session, { ...input, lastEventId: "0" });
      await expect.poll(() => denied.messages.find((message) => message.error)?.error?.data.code).toBe("NOT_FOUND");
      expect(denied.changes()).toEqual([]);
      denied.ws.close();
    }
  });

  it("returns resync checkpoints over WebSocket and SSE with a resumable current ID", async () => {
    await emit();
    await age(cursor + 1n);
    await pruneRealtimeEvents(ctx.db);
    const websocket = socket(pawel, { ...input, lastEventId: "0" });
    await expect.poll(() => websocket.changes()[0]?.data.topic).toBe("resync");
    expect(websocket.changes()[0]!.id).toBe(String(cursor + 1n));
    websocket.ws.close();
    const sseAbort = new AbortController();
    const response = await fetch(`${origin}/v1/events?scope=project&projectId=${input.projectId}`, {
      headers: { authorization: `Bearer ${pawel.token}`, "last-event-id": "0" },
      signal: sseAbort.signal,
    });
    const reader = response.body!.getReader();
    try {
      let text = "";
      while (!text.includes('"topic":"resync"')) text += new TextDecoder().decode((await reader.read()).value);
      expect(text).toContain(`id: ${cursor + 1n}\n`);
      expect(text).not.toContain('"topic":"tasks"');
    } finally {
      sseAbort.abort();
      await reader.cancel().catch(() => {});
    }
  });

  it("prunes expired events when an API event source starts", async () => {
    await age(cursor);
    const started = await createEventSource(ctx.db);
    try {
      expect(await rows()).toEqual([]);
    } finally {
      await started.close();
    }
  });
});

it("expires grant-bound WS and SSE streams without a new database change", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [grant] = await ctx.db
    .insert(schema.previewGrants)
    .values({
      accountId: workspace!.accountId,
      projectId: ids.lumen,
      workspaceId: ids.pawelLumen,
      ownerUserId: "user_pawel",
      tokenHash: key(),
      audience: "project",
      mode: "live",
      service: "web",
      expiresAt: new Date(Date.now() + 1500),
    })
    .returning();
  const stream = await ready(pawel, { scope: "workspace", workspaceId: ids.pawelLumen, grantId: grant!.id });
  const controller = new AbortController();
  const response = await fetch(
    `${origin}/v1/events?scope=workspace&workspaceId=${ids.pawelLumen}&grantId=${grant!.id}`,
    { headers: { cookie: pawel.cookie }, signal: controller.signal },
  );
  expect(response.status).toBe(200);
  const reader = response.body!.getReader();
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    expect(text).toContain("event: revoked");
    await expect.poll(() => stream.messages.find((m) => m.error)?.error?.data.code).toBe("NOT_FOUND");
  } finally {
    stream.ws.close();
    controller.abort();
    await reader.cancel().catch(() => {});
  }
});

it("documents SSE and Last-Event-ID in OpenAPI", async () => {
  const response = await ctx.app.inject({ method: "GET", url: "/v1/openapi.json" });
  const operation = response.json().paths["/v1/events"].get;
  expect(operation.responses["200"].content["text/event-stream"].schema.type).toBe("string");
  expect(
    operation.parameters.some(
      (parameter: { in: string; name: string }) => parameter.in === "header" && parameter.name === "last-event-id",
    ),
  ).toBe(true);
});

it("keeps summary drafts private and sends handoff wakeups only to their participants", async () => {
  const owner = await ready(pawel, { scope: "account" });
  const recipient = await ready(sarah, { scope: "account" });
  const project = await ready(sarah, projectInput());
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const [summary] = await ctx.db
    .insert(schema.runSummaries)
    .values({
      accountId: workspace!.accountId,
      projectId: ids.lumen,
      ownerUserId: "user_pawel",
      workspaceId: ids.pawelLumen,
      workspaceRevision: workspace!.revision,
      content: { plan: ["private draft marker"] },
    })
    .returning();
  try {
    await expect.poll(() => owner.changes().filter((event) => event.data.topic === "run_summaries").length).toBe(1);
    expect(recipient.changes().some((event) => event.data.topic === "run_summaries")).toBe(false);
    expect(project.changes().some((event) => event.data.topic === "run_summaries")).toBe(false);
    const [share] = await ctx.db
      .insert(schema.sharedChanges)
      .values({
        accountId: workspace!.accountId,
        projectId: ids.lumen,
        taskId: ids.lum24,
        authorUserId: "user_pawel",
        body: {},
      })
      .returning();
    await ctx.db
      .update(schema.runSummaries)
      .set({ shareId: share!.id, candidate: "published", approvedAt: new Date() })
      .where(eq(schema.runSummaries.id, summary!.id));
    await expect.poll(() => project.changes().filter((event) => event.data.topic === "run_summaries").length).toBe(1);
    await ctx.db
      .insert(schema.teammateHandoffs)
      .values({
        accountId: workspace!.accountId,
        projectId: ids.lumen,
        senderUserId: "user_pawel",
        recipientUserId: "user_sarah",
        shareId: share!.id,
        candidate: "published",
        changes: [],
        summary: { plan: ["approved"] },
      });
    await expect
      .poll(() => recipient.changes().filter((event) => event.data.topic === "teammate_handoffs").length)
      .toBe(1);
    await expect.poll(() => owner.changes().filter((event) => event.data.topic === "teammate_handoffs").length).toBe(1);
    const notifications = await ctx.db
      .select()
      .from(schema.realtimeEvents)
      .where(eq(schema.realtimeEvents.topic, "teammate_handoffs"));
    expect(new Set(notifications.map((event) => event.scopeKey))).toEqual(
      new Set([`${workspace!.accountId}:account:user_pawel`, `${workspace!.accountId}:account:user_sarah`]),
    );
    expect(JSON.stringify([...owner.messages, ...recipient.messages, ...project.messages])).not.toContain(
      "private draft marker",
    );
  } finally {
    owner.ws.close();
    recipient.ws.close();
    project.ws.close();
  }
});
