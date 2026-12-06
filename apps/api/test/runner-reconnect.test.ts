import { schema } from "@veltic/db";
import { startLiveRunner } from "@veltic/agents";
import {
  AGENTD_VERSION,
  INSTANCE_RUNNER_ID,
  registerSandboxConnector,
  runnerDriver,
  runnerWorkspaceId,
  sandboxToken,
  type SandboxDriver,
} from "@veltic/sandbox";
import { HOST_PROTOCOL, type Workspace, type WorkspaceBody } from "@veltic/shared";

type Row = typeof schema.agentWorkspaces.$inferSelect;
import { eq } from "drizzle-orm";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runnerRuntime } from "../../runner/src/runtime.ts";
import { HostHub } from "../src/hosts/hub.ts";
import { createHostListener } from "../src/hosts/listener.ts";
import { runnerEnrollmentStore } from "../src/runner/enrollment.ts";
import { startApp } from "./helpers.ts";

/* `veltic update` on a self-hosted server, 2026-11-14: the API and the instance runner restart,
   and the runner stops its workspaces whenever it loses the API. Workspaces then got "Something
   went wrong: The device disconnected" and "The instance runner is revoked or disconnected",
   and one finished agent kept showing "Starting your sandbox". Here a real runner runtime and
   the real hub, runner driver and live engine run against a fake container whose agentd answers
   over the runner's tunnel; the runner disconnects in the middle of an operation and comes back. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let hub: HostHub;
let listener: ReturnType<typeof createHostListener>;
let dir: string;
let token: string;
let origin: string;
let runtime: Awaited<ReturnType<typeof runnerRuntime>>;
let socket: WebSocket | undefined;
const cleanups: Array<() => unknown> = [];
const secret = "runner-reconnect-test";
const GRACE_MS = 2500;

/* A container: alive between start and stop. Its status answer can be held to keep a runner
   request in flight when the runner disconnects. */
const container = { alive: new Set<string>(), starts: 0, hold: null as PromiseWithResolvers<void> | null };
const agentd = http.createServer((req, res) => {
  const reply = (value: unknown) => res.end(JSON.stringify(value));
  req.resume();
  req.on("end", () => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/health")
      return reply({
        ok: true,
        version: AGENTD_VERSION,
        bootedAt: Date.now(),
        root: "/workspace",
        agentdDir: "/opt/veltic",
        host: false,
        os: "linux",
        arch: "x64",
        apple: null,
        android: null,
      });
    if (req.url === "/egress/events" || req.url === "/egress/secret-events")
      return reply({ events: [], uses: [], cursor: 0, generation: "g1" });
    if (req.url === "/egress/secrets") return reply({ ok: true, intercepting: true, rejected: [] });
    if (req.url === "/proc/list") return reply([]);
    return reply({ ok: true });
  });
});

const fakeDocker = (): SandboxDriver => {
  const ref = (workspaceId: string) => ({
    driver: "docker",
    externalId: `container-${workspaceId}`,
    url: `http://127.0.0.1:${(agentd.address() as AddressInfo).port}`,
    headers: {},
  });
  return {
    name: "docker",
    create: async (scope) => {
      container.starts++;
      container.alive.add(scope.workspaceId);
      return ref(scope.workspaceId);
    },
    start: async (r) => {
      container.starts++;
      container.alive.add(r.externalId.replace("container-", ""));
      return r;
    },
    stop: async (r) => {
      container.alive.delete(r.externalId.replace("container-", ""));
    },
    destroy: async (r) => {
      container.alive.delete(r.externalId.replace("container-", ""));
    },
    status: async (r) => {
      await container.hold?.promise;
      return container.alive.has(r.externalId.replace("container-", "")) ? "running" : "stopped";
    },
  };
};

/* The runner's own reconnect loop (apps/runner/src/main.ts), one connection at a time. */
async function connectRunner() {
  const ws = new WebSocket(`${origin}/hosts/connect`, { headers: { authorization: `Bearer ${token}` } });
  const session = runtime.connect(ws);
  await new Promise<void>((resolve, reject) => {
    ws.on("error", reject);
    ws.on("open", () =>
      session.send({
        type: "hello",
        protocol: HOST_PROTOCOL,
        hostId: INSTANCE_RUNNER_ID,
        version: "0.1.0",
        name: "Instance runner",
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
          isolation: "container",
          tools: { agentd: AGENTD_VERSION },
        },
        workspaces: runtime.workspaces(),
      }),
    );
    ws.on("message", (raw, binary) => {
      if (!binary && JSON.parse(raw.toString()).type === "welcome") resolve();
    });
  });
  socket = ws;
  await until(() => hub.online(INSTANCE_RUNNER_ID));
}
async function disconnectRunner() {
  const closed = new Promise((resolve) => socket!.once("close", resolve));
  socket!.terminate();
  await closed;
  await until(() => !hub.online(INSTANCE_RUNNER_ID));
}
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
  if (!done()) throw new Error("Timed out waiting for the runner connection");
}

const read = async (id: string) =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, id)))[0]!;
const bodyOf = async (id: string) => (await read(id)).body as WorkspaceBody;
const events = async (id: string) =>
  (await ctx.db.select().from(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, id))).map((e) => e.text);
const ALARMS = /Something went wrong|device disconnected|revoked or disconnected|stopped on an error/i;

let finished: Row;
let working: Row;

/* A live workspace on instance capacity whose container the runner started. */
async function placed(slug: string, status: Workspace["status"], live: WorkspaceBody["live"]) {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, slug));
  const body = row!.body as WorkspaceBody;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status,
      body: {
        ...body,
        engine: "live",
        idle: "keep",
        computeTarget: { kind: "managed", id: "managed" },
        progress: "Ready for your next instruction",
        live,
      },
    })
    .where(eq(schema.agentWorkspaces.id, row!.id));
  await ctx.db.delete(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, row!.id));
  await ctx.db
    .insert(schema.agentTranscripts)
    .values({ workspaceId: row!.id, accountId: row!.accountId, ownerUserId: row!.ownerUserId })
    .onConflictDoNothing();
  const driver = runnerDriver(hub, (id) => sandboxToken(id, secret));
  const ref = await driver.create(
    { workspaceId: row!.id, accountId: row!.accountId, ownerUserId: row!.ownerUserId },
    sandboxToken(row!.id, secret),
  );
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: row!.id,
    accountId: row!.accountId,
    ownerUserId: row!.ownerUserId,
    driver: "runner",
    externalId: ref.externalId,
    url: ref.url,
    headers: ref.headers,
    state: "running",
  });
  return read(row!.id);
}

beforeAll(async () => {
  ctx = await startApp();
  dir = await mkdtemp(join(tmpdir(), "runner-reconnect-"));
  hub = new HostHub(ctx.db);
  hub.runnerEnrollment = await runnerEnrollmentStore(dir);
  token = (await readFile(hub.runnerEnrollment.file, "utf8")).trim();
  listener = createHostListener(ctx.db, hub);
  await listener.listen("127.0.0.1:0");
  origin = `ws://127.0.0.1:${(listener.server.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => agentd.listen(0, "127.0.0.1", resolve));
  runtime = await runnerRuntime(fakeDocker(), join(dir, "state.json"));
  cleanups.push(
    registerSandboxConnector("runner", (ref) => hub.openStream(INSTANCE_RUNNER_ID, runnerWorkspaceId(ref))),
  );
  await connectRunner();
  finished = await placed("email-signin", "done", { turn: "idle", steps: 3 });
  working = await placed("csv-import", "done", { turn: "idle", steps: 1 });
  const live = startLiveRunner(ctx.db, {
    driver: runnerDriver(hub, (id) => sandboxToken(id, secret)),
    secret,
    gatewayUrl: "http://127.0.0.1:1",
    intervalMs: 50,
    reconnectGraceMs: GRACE_MS,
    log: () => undefined,
  });
  cleanups.push(live.stop);
  /* The live engine has reconciled both workspaces with their running containers. */
  await new Promise((resolve) => setTimeout(resolve, 500));
});

afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  socket?.terminate();
  hub?.close();
  await listener?.close();
  agentd.closeAllConnections();
  await new Promise<void>((resolve) => agentd.close(() => resolve()));
  await ctx?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it("waits through a brief runner reconnect, restarts the stopped containers and leaves no alarms or stale progress", async () => {
  const before = { finished: (await events(finished.id)).length, starts: container.starts };
  /* A reconciliation is waiting on the runner when it disconnects, as during an update. */
  container.hold = Promise.withResolvers<void>();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await disconnectRunner();
  container.hold.resolve();
  container.hold = null;
  /* The runner stopped every container when it lost the API (runtime.connect's close). */
  await expect.poll(() => container.alive.size).toBe(0);
  /* Several reconciliation ticks run while the runner is away. */
  await new Promise((resolve) => setTimeout(resolve, 600));
  await connectRunner();
  await expect.poll(() => container.alive.has(finished.id), { timeout: 10_000 }).toBe(true);
  await expect.poll(async () => (await read(finished.id)).status).toBe("done");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = await bodyOf(finished.id);
  expect((await events(finished.id)).slice(before.finished)).not.toContainEqual(expect.stringMatching(ALARMS));
  expect(container.starts).toBeGreaterThan(before.starts);
  expect((await read(finished.id)).status).toBe("done");
  expect(after.progress).toBe("Ready for your next instruction");
  expect(after.live?.error).toBeUndefined();
});

it("stops work that waited past the grace period with one plain sentence, and only once", async () => {
  await disconnectRunner();
  /* The agent was asked to work while this server was restarting. */
  const row = await read(working.id);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "running", body: { ...(row.body as WorkspaceBody), live: { turn: "pending", steps: 1 } } })
    .where(eq(schema.agentWorkspaces.id, working.id));
  await expect.poll(async () => (await bodyOf(working.id)).progress).toBe("Waiting for this server to finish restarting");
  expect((await read(working.id)).status).toBe("running");
  await expect.poll(async () => (await read(working.id)).status, { timeout: GRACE_MS + 5000 }).toBe("done");
  const body = await bodyOf(working.id);
  expect(body.progress).toBe("Stopped: this server's runner isn't connected · send a message to retry");
  expect(body.live?.turn).toBe("idle");
  const notes = (await events(working.id)).filter((text) => text.startsWith("This server restarted"));
  expect(notes).toEqual([
    expect.stringMatching(
      /^This server restarted while the workspace was working, and its runner hasn't reconnected in 1 minute\. Your files, changes and request are kept\. Send a message to try again/,
    ),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await connectRunner();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect((await events(working.id)).filter((text) => text.startsWith("This server restarted"))).toHaveLength(1);
  expect(await events(working.id)).not.toContainEqual(expect.stringMatching(ALARMS));
});
