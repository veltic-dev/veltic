import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { INSTANCE_RUNNER_ID } from "@veltic/sandbox";
import { HOST_PROTOCOL } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { WebSocket } from "ws";
import { appHosts } from "../src/hosts/routes.ts";
import { runnerEnrollmentStore } from "../src/runner/enrollment.ts";
import { key, signIn, startApp, trpc, v1, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, member: Session, other: Session;
let directory: string, origin: string, ownerId: string;
const digest = `sha256:${"a".repeat(64)}`;
const sockets: WebSocket[] = [];
const enrollment = () => appHosts(ctx.app).hub.runnerEnrollment!;
const credential = async () => (await readFile(enrollment().file, "utf8")).trim();

beforeAll(async () => {
  ctx = await startApp();
  [owner, member, other] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.slug, "larkspur"));
  ownerId = account!.ownerUserId;
  await ctx.db.insert(schema.instanceSettings).values({ id: "instance", ownerUserId: ownerId, accountId: account!.id });
  directory = await mkdtemp(join(tmpdir(), "runner-operator-"));
  appHosts(ctx.app).hub.runnerEnrollment = await runnerEnrollmentStore(directory);
  origin = await ctx.app.listen({ host: "127.0.0.1", port: 0 });
});
beforeEach(async () => {
  appHosts(ctx.app).hub.revoke(INSTANCE_RUNNER_ID);
  await enrollment().rotate();
  await ctx.db
    .update(schema.instanceSettings)
    .set({ revision: 0, ownerUserId: ownerId })
    .where(eq(schema.instanceSettings.id, "instance"));
});
afterAll(async () => {
  for (const socket of sockets) socket.terminate();
  await ctx?.stop();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function connect(token: string) {
  const ws = new WebSocket(`${origin.replace("http:", "ws:")}/hosts/connect`, {
    headers: { authorization: `Bearer ${token}` },
  });
  sockets.push(ws);
  const welcome = once(ws, "message");
  await once(ws, "open");
  ws.send(
    JSON.stringify({
      type: "hello",
      protocol: HOST_PROTOCOL,
      hostId: INSTANCE_RUNNER_ID,
      version: "0.1.0",
      name: "Private runner name",
      os: "linux",
      arch: "x64",
      osVersion: "test",
      paused: false,
      capabilities: {
        node: null,
        git: null,
        xcode: null,
        simulators: [],
        android: null,
        clis: { claude: null, codex: null, grok: null },
        isolation: "gvisor",
        sandboxImageDigest: digest,
      },
      workspaces: [
        {
          workspaceId: randomUUID(),
          label: { name: "Private workspace name", project: "Private project" },
          state: "running",
          path: "/private",
          agentdVersion: null,
          startedAt: null,
          error: null,
        },
      ],
    }),
  );
  await welcome;
  return ws;
}

it("returns only content-free runner health, including last observed health after disconnect", async () => {
  const ws = await connect(await credential());
  const result = await trpc(ctx.app, owner, "query", "instance.get", {});
  expect(result.data.runner).toEqual({
    kind: "runner",
    scope: "instance",
    driver: "runner",
    status: "connected",
    lastSeenAt: expect.any(String),
    isolation: "gvisor",
    sandboxImageDigest: digest,
    workspaceCount: 1,
  });
  expect(JSON.stringify(result.data.runner)).not.toContain("Private");
  const closed = once(ws, "close");
  ws.close();
  await closed;
  const offline = await trpc(ctx.app, owner, "query", "instance.get", {});
  expect(offline.data.runner).toMatchObject({
    status: "offline",
    isolation: "gvisor",
    sandboxImageDigest: digest,
    workspaceCount: 1,
  });
  expect(offline.data.runner.lastSeenAt).not.toBeNull();
});

/* docker stats samples for about two seconds, so status and settings must not wait for it. */
it("returns instance status without asking the runner for memory, and memory separately", async () => {
  const ws = await connect(await credential());
  const asked: string[] = [];
  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type !== "request") return;
    asked.push(message.request.method);
    if (message.request.method !== "runner.memory") return;
    const result = {
      at: new Date().toISOString(),
      totalMb: 3809,
      availableMb: 1142,
      headroomMb: 512,
      budgetMb: 2856,
      reserveMb: 640,
      limitMb: 1536,
      sidecarLimitMb: 192,
      maxWorkspaces: 10,
      servicesMb: 770,
      workspaces: [{ workspaceId: randomUUID(), usedMb: 207 }],
      lastRefusal: null,
    };
    ws.send(JSON.stringify({ type: "response", id: message.id, ok: true, result }));
  });
  const status = await trpc(ctx.app, owner, "query", "instance.get", {});
  expect(status.data.runner.status).toBe("connected");
  expect(status.data).not.toHaveProperty("memory");
  expect(asked).toEqual([]);
  const reading = await trpc(ctx.app, owner, "query", "instance.memory", {});
  expect(asked).toEqual(["runner.memory"]);
  expect(reading.data.memory).toMatchObject({ running: 1, workspacesUsedMb: 207, availableMb: 1142 });
  for (const caller of [member, other])
    expect((await trpc(ctx.app, caller, "query", "instance.memory", {})).code).toBe("NOT_FOUND");
  expect(asked).toEqual(["runner.memory"]);
});

it("removes destroyed workspaces from the reported count", async () => {
  const ws = await connect(await credential());
  ws.on("message", (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === "request")
      ws.send(JSON.stringify({ type: "response", id: message.id, ok: true, result: { ok: true } }));
  });
  const workspaceId = randomUUID();
  ws.send(
    JSON.stringify({
      type: "workspace",
      workspace: {
        workspaceId,
        state: "stopped",
        path: "/private",
        agentdVersion: null,
        startedAt: null,
        error: null,
      },
    }),
  );
  const hub = appHosts(ctx.app).hub;
  await expect.poll(() => hub.runnerStatus()?.workspaceCount).toBe(2);
  await hub.request(INSTANCE_RUNNER_ID, { method: "workspace.destroy", params: { workspaceId } });
  expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.runner.workspaceCount).toBe(1);
});

for (const [name, path] of [
  ["instance.revokeRunner", "/v1/instance/runner/revoke"],
  ["instance.rotateEnrollment", "/v1/instance/runner/rotate-enrollment"],
] as const) {
  it(`${name} checks operator access and revisions, closes the runner and replays once on both transports`, async () => {
    const old = await credential();
    const ws = await connect(old);
    const input = { expectedRevision: 0, idempotencyKey: key() };
    for (const caller of [member, other]) {
      expect((await trpc(ctx.app, caller, "mutation", name, input)).code).toBe("NOT_FOUND");
      expect(
        (await v1(ctx.app, caller, "POST", path, { body: {}, headers: { "if-match": "0", "idempotency-key": key() } }))
          .status,
      ).toBe(404);
    }
    expect((await trpc(ctx.app, null, "mutation", name, input)).code).toBe("UNAUTHORIZED");
    expect((await trpc(ctx.app, owner, "mutation", name, { ...input, expectedRevision: 1 })).code).toBe(
      "PRECONDITION_FAILED",
    );
    expect(await credential()).toBe(old);
    const closed = once(ws, "close");
    const first = await trpc(ctx.app, owner, "mutation", name, input);
    expect(first.data).toMatchObject({ revision: 1, runner: { status: "offline" } });
    await closed;
    const replacement = await credential();
    expect(replacement).not.toBe(old);
    expect(await enrollment().authenticate(old)).toBe(false);
    expect((await trpc(ctx.app, owner, "mutation", name, input)).data).toEqual(first.data);
    const replay = await v1(ctx.app, owner, "POST", path, {
      body: {},
      headers: { "if-match": "0", "idempotency-key": input.idempotencyKey },
    });
    expect(replay.status).toBe(200);
    expect(await credential()).toBe(replacement);
    expect((await trpc(ctx.app, owner, "mutation", name, { ...input, idempotencyKey: key() })).code).toBe(
      "PRECONDITION_FAILED",
    );
    const rejected = new WebSocket(`${origin.replace("http:", "ws:")}/hosts/connect`, {
      headers: { authorization: `Bearer ${old}` },
    });
    sockets.push(rejected);
    rejected.on("error", () => {});
    const [, response] = await once(rejected, "unexpected-response");
    response.resume();
    expect(response.statusCode).toBe(401);
    await connect(replacement);
    const operations = await ctx.db.select().from(schema.operations).where(eq(schema.operations.name, name));
    expect(operations).toHaveLength(1);
    expect(JSON.stringify(operations)).not.toContain(replacement);
    await ctx.db
      .update(schema.instanceSettings)
      .set({ ownerUserId: SEED_USERS.olga.id })
      .where(eq(schema.instanceSettings.id, "instance"));
    expect((await trpc(ctx.app, owner, "mutation", name, input)).code).toBe("NOT_FOUND");
  });
}

it("refuses actions when the runner is not configured without changing settings", async () => {
  const hub = appHosts(ctx.app).hub;
  const store = hub.runnerEnrollment;
  hub.runnerEnrollment = undefined;
  try {
    for (const name of ["instance.revokeRunner", "instance.rotateEnrollment"]) {
      expect((await trpc(ctx.app, owner, "mutation", name, { expectedRevision: 0, idempotencyKey: key() })).code).toBe(
        "BAD_REQUEST",
      );
    }
    expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data).toMatchObject({
      runner: { status: "not_configured" },
      settings: { revision: 0 },
    });
  } finally {
    hub.runnerEnrollment = store;
  }
});

it("retries a rolled-back revoke without rotating again or disconnecting its replacement runner", async () => {
  const original = await connect(await credential());
  const closed = once(original, "close");
  const input = { expectedRevision: 0, idempotencyKey: key() };
  let replacement = "";
  let restarted: WebSocket | undefined;
  await ctx.db.execute(
    sql`CREATE FUNCTION reject_instance_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected revision failure'; END; $$`,
  );
  await ctx.db.execute(
    sql`CREATE TRIGGER reject_instance_change BEFORE UPDATE ON instance_settings FOR EACH ROW EXECUTE FUNCTION reject_instance_change()`,
  );
  try {
    expect((await trpc(ctx.app, owner, "mutation", "instance.revokeRunner", input)).code).toBe("INTERNAL_SERVER_ERROR");
    await closed;
    const staged = await credential();
    const onStaged = await connect(staged);
    const stagedClosed = once(onStaged, "close");
    expect(
      (await trpc(ctx.app, owner, "mutation", "instance.rotateEnrollment", { ...input, idempotencyKey: key() })).code,
    ).toBe("INTERNAL_SERVER_ERROR");
    await stagedClosed;
    expect(await credential()).not.toBe(staged);
    const beforeFreshRevoke = await credential();
    const onRotated = await connect(beforeFreshRevoke);
    const rotatedClosed = once(onRotated, "close");
    expect(
      (await trpc(ctx.app, owner, "mutation", "instance.revokeRunner", { ...input, idempotencyKey: key() })).code,
    ).toBe("INTERNAL_SERVER_ERROR");
    await rotatedClosed;
    replacement = await credential();
    expect(replacement).not.toBe(beforeFreshRevoke);
    restarted = await connect(replacement);
    expect((await trpc(ctx.app, owner, "mutation", "instance.revokeRunner", input)).code).toBe("INTERNAL_SERVER_ERROR");
    expect(await credential()).toBe(replacement);
    expect(restarted.readyState).toBe(WebSocket.OPEN);
  } finally {
    await ctx.db.execute(sql`DROP TRIGGER reject_instance_change ON instance_settings`);
    await ctx.db.execute(sql`DROP FUNCTION reject_instance_change()`);
  }
  expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.settings.revision).toBe(0);
  expect((await trpc(ctx.app, owner, "mutation", "instance.revokeRunner", input)).data.revision).toBe(1);
  expect(await credential()).toBe(replacement);
  expect(restarted?.readyState).toBe(WebSocket.OPEN);
  expect((await trpc(ctx.app, owner, "query", "instance.get", {})).data.runner.status).toBe("connected");
});
