import { schema } from "@veltic/db";
import { issueTicket, startLiveRunner } from "@veltic/agents";
import {
  agentdFor,
  AGENTD_VERSION,
  hostDriver,
  hostRefIds,
  registerSandboxConnector,
  registerSandboxDriver,
  sandboxConnection,
  sandboxToken,
  type SandboxDriver,
  type SandboxRef,
} from "@veltic/sandbox";
import {
  HOST_CLOSE,
  HOST_STREAM_CREDIT,
  type HostEnrollResult,
  type HostRequest,
  type HostView,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HostHub, setHostHub } from "../src/hosts/hub.ts";
import { createHostListener, hostHash } from "../src/hosts/listener.ts";
/* cleanup area */
import { startPreviewServer } from "../src/preview-server.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";
import { enrollFakeDevice, FakeHostDevice } from "./host-device.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let owner: Session, sarah: Session, olga: Session;
let hub: HostHub;
let listener: ReturnType<typeof createHostListener>;
let origin: string;
const cleanups: Array<() => void | Promise<void>> = [];
const devices: FakeHostDevice[] = [];

beforeAll(async () => {
  ctx = await startApp();
  [owner, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  hub = new HostHub(ctx.db);
  cleanups.push(setHostHub(hub));
  listener = createHostListener(ctx.db, hub);
  await listener.listen("127.0.0.1:0");
  origin = `http://127.0.0.1:${(listener.server.address() as net.AddressInfo).port}`;
  cleanups.push(
    registerSandboxConnector("host", (ref) => {
      const ids = hostRefIds(ref);
      return hub.openStream(ids.hostId, ids.workspaceId);
    }),
  );
});
afterAll(async () => {
  for (const fake of devices) fake.close();
  hub?.close();
  await listener?.close();
  for (const cleanup of cleanups.reverse()) await cleanup();
  await ctx?.stop();
});
async function pairing() {
  const res = await trpc(ctx.app, owner, "mutation", "hosts.createPairing", { idempotencyKey: key() });
  expect(res.status).toBe(200);
  return res.data as { code: string; expiresAt: string };
}
async function enroll() {
  return enrollFakeDevice(origin, (await pairing()).code);
}
async function device(enrolled: HostEnrollResult, options: ConstructorParameters<typeof FakeHostDevice>[2] = {}) {
  const fake = new FakeHostDevice(origin, enrolled, options);
  devices.push(fake);
  await fake.ready;
  return fake;
}
async function place(hostId: string) {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.slug, "email-signin"));
  /* cleanup area: placement is the one compute-target reference. */
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: sql`jsonb_set(${schema.agentWorkspaces.body}, '{computeTarget}', jsonb_build_object('kind', 'host', 'id', ${hostId}::text))`,
    })
    .where(eq(schema.agentWorkspaces.id, workspace!.id));
  return workspace!;
}
async function list(session = owner) {
  return (await trpc(ctx.app, session, "query", "hosts.list", {})).data as HostView[];
}
async function listen(server: net.Server | http.Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return (server.address() as net.AddressInfo).port;
}
const socketClose = (ws: WebSocket) =>
  new Promise<number>((resolve) => {
    ws.on("error", () => undefined);
    ws.once("close", resolve);
  });
const socketRefused = (ws: WebSocket) =>
  new Promise<string>((resolve) => ws.once("error", (error) => resolve(error.message)));

describe("device enrollment and ownership", () => {
  it("atomically consumes a ten-minute code, returns a token once, and refuses reuse and expiry", async () => {
    const pair = await pairing();
    expect(Date.parse(pair.expiresAt) - Date.now()).toBeGreaterThan(599_000);
    const responses = await Promise.allSettled([
      enrollFakeDevice(origin, pair.code),
      enrollFakeDevice(origin, pair.code),
    ]);
    expect(responses.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const enrolled = (responses.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<HostEnrollResult>)
      .value;
    expect(enrolled.token).toMatch(/^vh_[A-Za-z0-9_-]{43}$/);
    const [row] = await ctx.db.select().from(schema.hosts).where(eq(schema.hosts.id, enrolled.hostId));
    expect(row!.tokenHash).toBe(hostHash(enrolled.token));
    const expired = await pairing();
    await ctx.db
      .update(schema.hostPairings)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.hostPairings.codeHash, hostHash(expired.code)));
    await expect(enrollFakeDevice(origin, expired.code)).rejects.toThrow("401");
    expect(await list(sarah)).toEqual([]);
    expect(await list(olga)).toEqual([]);
    expect(await fetch(`${origin}/v1/hosts`)).toHaveProperty("status", 404);
  });

  it("refuses bad and revoked tokens, replaces a connection, and closes revoked hosts within a second", async () => {
    const bad = new WebSocket(`${origin.replace("http", "ws")}/host/v1/connect`, {
      headers: { authorization: "Bearer bad" },
    });
    expect(await socketRefused(bad)).toContain("Unexpected server response: 401");
    const enrolled = await enroll();
    const first = await device(enrolled);
    const replaced = socketClose(first.ws);
    const second = await device(enrolled);
    expect(await replaced).toBe(HOST_CLOSE.replaced);
    expect(hub.online(enrolled.hostId)).toBe(true);
    const row = (await list()).find((h) => h.id === enrolled.hostId)!;
    /* Measured from the committed revocation, so a slow mutation under load doesn't count. */
    const closed = socketClose(second.ws).then((code) => ({ code, at: Date.now() }));
    const removed = await trpc(ctx.app, owner, "mutation", "hosts.remove", {
      hostId: row.id,
      expectedRevision: row.revision,
      idempotencyKey: key(),
    });
    const revokedAt = Date.now();
    expect(removed.data).toMatchObject({ status: "revoked" });
    const close = await closed;
    expect(close.code).toBe(HOST_CLOSE.unauthorized);
    expect(close.at - revokedAt).toBeLessThan(1000);
    const revoked = new WebSocket(`${origin.replace("http", "ws")}/host/v1/connect`, {
      headers: { authorization: `Bearer ${enrolled.token}` },
    });
    expect(await socketRefused(revoked)).toContain("Unexpected server response: 401");
  });

  it("validates hello and every inbound message, including method results", async () => {
    const enrolled = await enroll();
    const old = new FakeHostDevice(origin, enrolled, { version: "0.0.1" });
    devices.push(old);
    const oldClose = socketClose(old.ws);
    await expect(old.ready).rejects.toThrow("Host closed before welcome");
    expect(await oldClose).toBe(HOST_CLOSE.tooOld);
    const fake = await device(enrolled);
    const closed = socketClose(fake.ws);
    fake.send({ type: "readings", readings: { invalid: true } });
    expect(await closed).toBe(1008);
    const invalid = await device(enrolled, { request: async () => ({ wrong: true }) });
    const badResult = socketClose(invalid.ws);
    await expect(hub.request(enrolled.hostId, { method: "capabilities.refresh", params: {} })).rejects.toThrow(
      "disconnected",
    );
    expect(await badResult).toBe(1008);
  });

  it("renames with revision guards, pauses and resumes, refuses offline changes and exposes readings", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled);
    const rename = await trpc(ctx.app, owner, "mutation", "hosts.rename", {
      hostId: enrolled.hostId,
      name: "Pawel's Mac",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(rename.data).toMatchObject({ name: "Pawel's Mac", revision: 1 });
    expect(
      (
        await trpc(ctx.app, owner, "mutation", "hosts.rename", {
          hostId: enrolled.hostId,
          name: "stale",
          expectedRevision: 0,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    const paused = await trpc(ctx.app, owner, "mutation", "hosts.pause", {
      hostId: enrolled.hostId,
      expectedRevision: 1,
      idempotencyKey: key(),
    });
    expect(paused.data).toMatchObject({ status: "paused", revision: 2 });
    const resumed = await trpc(ctx.app, owner, "mutation", "hosts.resume", {
      hostId: enrolled.hostId,
      expectedRevision: 2,
      idempotencyKey: key(),
    });
    expect(resumed.data).toMatchObject({ status: "online", revision: 3 });
    const readings = {
      at: new Date().toISOString(),
      cpu: { cores: 8, usedPercent: 40, velticPercent: 10 },
      memory: { totalMb: 16000, usedMb: 8000, velticMb: 1000 },
      disk: { totalGb: 500, freeGb: 200, velticGb: 1 },
      battery: null,
      thermal: null,
    };
    fake.send({ type: "readings", readings });
    await expect.poll(async () => (await list()).find((h) => h.id === enrolled.hostId)?.readings).toEqual(readings);
    await expect
      .poll(
        async () => (await ctx.db.select().from(schema.hosts).where(eq(schema.hosts.id, enrolled.hostId)))[0]?.readings,
        { timeout: 7000 },
      )
      .toEqual(readings);
    fake.close();
    await expect.poll(() => hub.online(enrolled.hostId)).toBe(false);
    expect(
      (
        await trpc(ctx.app, owner, "mutation", "hosts.pause", {
          hostId: enrolled.hostId,
          expectedRevision: 3,
          idempotencyKey: key(),
        })
      ).message,
    ).toContain("offline");
  });

  it("records only owned non-revoked device placement while mock agents remain scripted", async () => {
    const enrolled = await enroll();
    const workspace = await place(enrolled.hostId);
    const repos = (await trpc(ctx.app, owner, "query", "repos.list", { projectId: workspace.projectId }))
      .data as Array<{ id: string }>;
    const input = {
      projectId: workspace.projectId,
      name: "On my Mac",
      prompt: "Build a page",
      source: "veltic",
      model: "GPT-6 Astra",
      repoIds: repos.map((r) => r.id),
      workMode: "build",
      limit: 10,
      target: "machine",
      hostId: enrolled.hostId,
    };
    const started = await trpc(ctx.app, owner, "mutation", "agents.start", { ...input, idempotencyKey: key() });
    expect(started.code).toBeUndefined();
    expect(started.data.body).toMatchObject({
      /* cleanup area */
      computeTarget: { kind: "host", id: enrolled.hostId },
      hostName: "Test Mac",
      pending: { step: "read" },
    });
    expect(started.data.body.engine).toBeUndefined();
    expect((await list()).find((h) => h.id === enrolled.hostId)?.workspaces.some((w) => w.id === started.data.id)).toBe(
      true,
    );
    for (const session of [sarah, olga])
      expect((await trpc(ctx.app, session, "mutation", "agents.start", { ...input, idempotencyKey: key() })).code).toBe(
        "NOT_FOUND",
      );
    expect(
      (await trpc(ctx.app, owner, "mutation", "agents.start", { ...input, target: "managed", idempotencyKey: key() }))
        .code,
    ).toBe("BAD_REQUEST");
    await ctx.db
      .update(schema.hosts)
      .set({ revokedAt: new Date(), tokenHash: null })
      .where(eq(schema.hosts.id, enrolled.hostId));
    expect((await trpc(ctx.app, owner, "mutation", "agents.start", { ...input, idempotencyKey: key() })).code).toBe(
      "NOT_FOUND",
    );
  });

  it("does not bump the owner revision twice when a device state arrives during pause", async () => {
    const enrolled = await enroll();
    let fake: FakeHostDevice;
    fake = await device(enrolled, {
      request: async () => {
        fake.send({ type: "state", paused: true });
        await new Promise((resolve) => setTimeout(resolve, 650));
        return { paused: true };
      },
    });
    const paused = await trpc(ctx.app, owner, "mutation", "hosts.pause", {
      hostId: enrolled.hostId,
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(paused.data).toMatchObject({ revision: 1, status: "paused" });
    await expect
      .poll(
        async () =>
          (await ctx.db.select().from(schema.hosts).where(eq(schema.hosts.id, enrolled.hostId)))[0]?.lastSeenAt,
      )
      .not.toBeNull();
    const [row] = await ctx.db.select().from(schema.hosts).where(eq(schema.hosts.id, enrolled.hostId));
    expect(row?.revision).toBe(1);
  });

  it("marks a silent device offline after 45 seconds", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled, { autoPong: false });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 46_000);
    try {
      await expect.poll(() => hub.online(enrolled.hostId)).toBe(false);
    } finally {
      clock.mockRestore();
      fake.close();
    }
  });
});

describe("requests and tunnel", () => {
  it("returns typed results, sends an expiry, handles expired requests and timeouts without blocking others", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled);
    const replies = await Promise.all(
      Array.from({ length: 40 }, () =>
        hub.request(enrolled.hostId, { method: "capabilities.refresh", params: {} }, 5000),
      ),
    );
    expect(replies.every((r) => r.xcode?.version === "27.0")).toBe(true);
    expect(fake.requests.every((r) => Date.parse(r.expiresAt) > Date.now() - 1000)).toBe(true);
    const expired = await device(enrolled, { clockOffsetMs: 10_000 });
    await expect(hub.request(enrolled.hostId, { method: "host.resume", params: {} }, 100)).rejects.toThrow("expired");
    expired.close();
    await device(enrolled, { ignoreRequests: true });
    await expect(hub.request(enrolled.hostId, { method: "host.resume", params: {} }, 30)).rejects.toThrow("timed out");
  });

  it("pipes a 20 MB HTTP body and response while short control requests keep working", async () => {
    const payload = Buffer.alloc(20 * 1024 * 1024, 73);
    const upstream = http.createServer((req, res) => req.pipe(res));
    const port = await listen(upstream);
    const enrolled = await enroll();
    await device(enrolled, { port });
    const workspace = await place(enrolled.hostId);
    const ref: SandboxRef = {
      driver: "host",
      externalId: `${enrolled.hostId}/${workspace.id}`,
      url: "http://host.invalid",
      headers: {},
    };
    const response = new Promise<Buffer>((resolve, reject) => {
      const req = http.request(
        ref.url,
        {
          method: "POST",
          ...sandboxConnection(ref),
          headers: { "content-length": payload.length, "x-veltic-port": "3000" },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => resolve(Buffer.concat(chunks)));
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(payload);
    });
    const short = Promise.all(
      Array.from({ length: 30 }, () =>
        hub.request(enrolled.hostId, { method: "capabilities.refresh", params: {} }, 3000),
      ),
    );
    expect((await response).equals(payload)).toBe(true);
    expect(await short).toHaveLength(30);
  });

  it("limits unread stream bytes to one credit window and resumes a slow consumer", async () => {
    const upstream = net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.end(Buffer.alloc(4 * HOST_STREAM_CREDIT, 7));
    });
    const port = await listen(upstream);
    const enrolled = await enroll();
    const fake = await device(enrolled, { port });
    const workspace = await place(enrolled.hostId);
    const stream = await hub.openStream(enrolled.hostId, workspace.id);
    await expect.poll(() => fake.bytesSent).toBe(HOST_STREAM_CREDIT);
    expect(stream.readableLength).toBeLessThanOrEqual(HOST_STREAM_CREDIT);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(Buffer.alloc(4 * HOST_STREAM_CREDIT, 7))).toBe(true);
    const canceled = await hub.openStream(enrolled.hostId, workspace.id);
    canceled.destroy();
    expect((await hub.request(enrolled.hostId, { method: "capabilities.refresh", params: {} })).xcode?.version).toBe(
      "27.0",
    );
    expect(hub.online(enrolled.hostId)).toBe(true);
  });

  it("never opens another owner's workspace and retries durable deletion on reconnect", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled);
    const workspace = await place(enrolled.hostId);
    const [foreign] = await ctx.db
      .select()
      .from(schema.agentWorkspaces)
      .where(eq(schema.agentWorkspaces.slug, "sarah-webhooks"));
    await expect(hub.openStream(enrolled.hostId, foreign!.id)).rejects.toThrow("not placed");
    const driver = hostDriver(hub, (id) => sandboxToken(id, "test"));
    const ref = await driver.create(
      {
        workspaceId: workspace.id,
        hostId: enrolled.hostId,
        accountId: workspace.accountId,
        ownerUserId: workspace.ownerUserId,
      },
      sandboxToken(workspace.id, "test"),
    );
    expect(fake.requests.at(-1)?.request.method).toBe("workspace.start");
    fake.close();
    await expect.poll(() => hub.online(enrolled.hostId)).toBe(false);
    expect(await driver.status(ref)).toBe("stopped");
    await driver.destroy(ref);
    expect(
      await ctx.db.select().from(schema.hostDeletes).where(eq(schema.hostDeletes.workspaceId, workspace.id)),
    ).toHaveLength(1);
    const reconnected = await device(enrolled);
    await expect.poll(() => reconnected.requests.some((r) => r.request.method === "workspace.destroy")).toBe(true);
    await expect
      .poll(
        async () =>
          (await ctx.db.select().from(schema.hostDeletes).where(eq(schema.hostDeletes.workspaceId, workspace.id)))
            .length,
      )
      .toBe(0);
  });
});

it("runs real agentd exec, files, health, HTTP previews and WebSocket upgrades through the host driver", async () => {
  const root = await mkdtemp(join(tmpdir(), "vh-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const probe = net.createServer();
  const port = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const enrolled = await enroll();
  const workspace = await place(enrolled.hostId);
  const secret = "host-integration-test";
  let child: ChildProcess | undefined;
  cleanups.push(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await once(child, "exit");
    }
  });
  const deviceOptions = {
    port,
    request: async (request: HostRequest) => {
      if (request.method === "workspace.start" && (!child || child.exitCode !== null || child.signalCode !== null)) {
        const agentdDir = join(root, "bundle");
        await mkdir(agentdDir, { recursive: true });
        await Promise.all(
          Object.entries(request.params.agentd.files).map(([name, source]) => writeFile(join(agentdDir, name), source)),
        );
        child = spawn(process.execPath, [join(agentdDir, "agentd.mjs")], {
          env: {
            ...process.env,
            VELTIC_ROOT: root,
            VELTIC_AGENTD_PORT: String(port),
            VELTIC_AGENTD_TOKEN: request.params.token,
            VELTIC_AGENTD_SOCKET: join(root, "agentd.sock"),
          },
          stdio: "ignore",
        });
      }
      if (request.method === "workspace.stop" && child && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        await once(child, "exit");
      }
      return {
        workspaceId: workspace.id,
        state: child && child.exitCode === null && child.signalCode === null ? "running" : "stopped",
        path: root,
        agentdVersion: AGENTD_VERSION,
        startedAt: new Date().toISOString(),
        error: null,
      };
    },
  };
  const fake = await device(enrolled, deviceOptions);
  const driver = hostDriver(hub, (id) => sandboxToken(id, secret));
  const ref = await driver.create(
    {
      workspaceId: workspace.id,
      hostId: enrolled.hostId,
      accountId: workspace.accountId,
      ownerUserId: workspace.ownerUserId,
    },
    sandboxToken(workspace.id, secret),
  );
  const agentd = agentdFor(ref, workspace.id, secret);
  await agentd.ready();
  expect(await agentd.health()).toMatchObject({ ok: true, version: AGENTD_VERSION });
  await agentd.writeFiles({ "hello.txt": "hello through the tunnel" });
  expect(await agentd.readFile("hello.txt")).toMatchObject({ content: "hello through the tunnel" });
  expect(await agentd.exec("cat hello.txt")).toMatchObject({ code: 0, stdout: "hello through the tunnel" });
  expect(fake.requests[0]?.request).toMatchObject({
    method: "workspace.start",
    params: { agentd: { version: AGENTD_VERSION } },
  });
  const app = http.createServer((req, res) => {
    expect(req.headers["x-veltic-port"]).toBeUndefined();
    if (req.url === "/bulk") {
      req.pipe(res);
      return;
    }
    res.end("preview through agentd");
  });
  const wss = new WebSocketServer({ server: app });
  wss.on("connection", (ws) => ws.on("message", (value) => ws.send(value)));
  cleanups.push(() => {
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
  const appPort = await listen(app);
  const text = await new Promise<string>((resolve, reject) => {
    const req = http.get(
      agentd.url,
      { ...agentd.connectionOptions, headers: { ...agentd.headers, "x-veltic-port": String(appPort) } },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString();
        });
        res.on("end", () => resolve(data));
      },
    );
    req.on("error", reject);
  });
  expect(text).toBe("preview through agentd");
  const ws = new WebSocket("ws://host.invalid/hmr", {
    ...agentd.connectionOptions,
    headers: { ...agentd.headers, "x-veltic-port": String(appPort) },
  });
  cleanups.push(() => ws.terminate());
  await once(ws, "open");
  const echoed = once(ws, "message");
  ws.send("hmr through the tunnel");
  expect(String((await echoed)[0])).toBe("hmr through the tunnel");
  ws.close();

  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: workspace.id,
    accountId: workspace.accountId,
    ownerUserId: workspace.ownerUserId,
    driver: ref.driver,
    externalId: ref.externalId,
    url: ref.url,
    headers: {},
    state: "running",
  });
  const preview = startPreviewServer(ctx.db, secret, 0);
  await once(preview, "listening");
  cleanups.push(() => {
    preview.closeAllConnections();
    return new Promise<void>((resolve) => preview.close(() => resolve()));
  });
  const previewPort = (preview.address() as net.AddressInfo).port;
  const sessionResponse = await ctx.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie: owner.cookie },
  });
  const session = sessionResponse.json().session as { id: string };
  const ticket = issueTicket(secret, {
    w: workspace.id,
    u: workspace.ownerUserId,
    s: session.id,
    p: appPort,
    e: Date.now() + 60_000,
  });
  const headers = { host: `${workspace.id}.preview.localhost`, cookie: `__Host-veltic_pv=${ticket}` };
  const proxyText = await new Promise<string>((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${previewPort}/`, { headers }, (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => {
          body += chunk.toString();
        });
        res.on("end", () => resolve(body));
      })
      .on("error", reject);
  });
  expect(proxyText).toBe("preview through agentd");
  const bulk = Buffer.alloc(20 * 1024 * 1024, 81);
  const bulkResponse = await new Promise<Buffer>((resolve, reject) => {
    const request = http.request(
      `http://127.0.0.1:${previewPort}/bulk`,
      { method: "POST", headers: { ...headers, "content-length": bulk.length } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () => resolve(Buffer.concat(chunks)));
      },
    );
    request.on("error", reject);
    request.end(bulk);
  });
  expect(bulkResponse.equals(bulk)).toBe(true);
  const proxyWs = new WebSocket(`ws://127.0.0.1:${previewPort}/hmr`, { headers });
  cleanups.push(() => proxyWs.terminate());
  await once(proxyWs, "open");
  const proxyEcho = once(proxyWs, "message");
  proxyWs.send("preview proxy hmr");
  expect(String((await proxyEcho)[0])).toBe("preview proxy hmr");
  const memberships = await ctx.db
    .delete(schema.projectMembers)
    .where(
      and(
        eq(schema.projectMembers.accountId, workspace.accountId),
        eq(schema.projectMembers.projectId, workspace.projectId),
        eq(schema.projectMembers.userId, workspace.ownerUserId),
      ),
    )
    .returning();
  const teams = await ctx.db
    .delete(schema.teamMembers)
    .where(
      and(eq(schema.teamMembers.accountId, workspace.accountId), eq(schema.teamMembers.userId, workspace.ownerUserId)),
    )
    .returning();
  try {
    await expect.poll(() => proxyWs.readyState, { timeout: 5000 }).toBe(WebSocket.CLOSED);
    const denied = await new Promise<number>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${previewPort}/`, { headers }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        })
        .on("error", reject);
    });
    expect(denied).toBe(404);
    const deniedWs = new WebSocket(`ws://127.0.0.1:${previewPort}/hmr`, { headers });
    cleanups.push(() => deniedWs.terminate());
    await expect(once(deniedWs, "open")).rejects.toThrow(/socket hang up|closed|reset/i);
  } finally {
    if (memberships.length) await ctx.db.insert(schema.projectMembers).values(memberships);
    if (teams.length) await ctx.db.insert(schema.teamMembers).values(teams);
  }
  const expiringWs = new WebSocket(`ws://127.0.0.1:${previewPort}/hmr`, {
    headers: {
      ...headers,
      cookie: `__Host-veltic_pv=${issueTicket(secret, {
        w: workspace.id,
        u: workspace.ownerUserId,
        s: session.id,
        p: appPort,
        e: Date.now() + 1500,
      })}`,
    },
  });
  cleanups.push(() => expiringWs.terminate());
  await once(expiringWs, "open");
  await expect.poll(() => expiringWs.readyState, { timeout: 5000 }).toBe(WebSocket.CLOSED);

  const signingOut = await signIn(ctx.app, "pawel");
  const revokedResponse = await ctx.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie: signingOut.cookie },
  });
  const revoked = revokedResponse.json().session as { id: string };
  const revokedHeaders = {
    ...headers,
    cookie: `__Host-veltic_pv=${issueTicket(secret, {
      w: workspace.id,
      u: workspace.ownerUserId,
      s: revoked.id,
      p: appPort,
      e: Date.now() + 60_000,
    })}`,
  };
  const signingOutWs = new WebSocket(`ws://127.0.0.1:${previewPort}/hmr`, { headers: revokedHeaders });
  cleanups.push(() => signingOutWs.terminate());
  await once(signingOutWs, "open");
  const signedOut = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/sign-out",
    headers: { cookie: signingOut.cookie, origin: WEB },
  });
  expect(signedOut.statusCode).toBe(200);
  await expect.poll(() => signingOutWs.readyState, { timeout: 5000 }).toBe(WebSocket.CLOSED);
  const deniedAfterLogout = await new Promise<number>((resolve, reject) => {
    http
      .get(`http://127.0.0.1:${previewPort}/`, { headers: revokedHeaders }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      })
      .on("error", reject);
  });
  expect(deniedAfterLogout).toBe(401);
  const deniedAfterLogoutWs = new WebSocket(`ws://127.0.0.1:${previewPort}/hmr`, { headers: revokedHeaders });
  cleanups.push(() => deniedAfterLogoutWs.terminate());
  await expect(once(deniedAfterLogoutWs, "open")).rejects.toThrow(/socket hang up|closed|reset/i);

  const body = workspace.body as WorkspaceBody;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "done",
      body: {
        ...body,
        /* cleanup area */
        computeTarget: { kind: "host", id: enrolled.hostId },
        hostName: "Test Mac",
        engine: "live",
        idle: "keep",
        live: { turn: "idle", steps: 0 },
      },
    })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  cleanups.push(registerSandboxDriver(driver));
  const fallback: SandboxDriver = {
    name: "test-fallback",
    create: async () => {
      throw new Error("Wrong driver");
    },
    start: async () => {
      throw new Error("Wrong driver");
    },
    stop: async () => {
      throw new Error("Wrong driver");
    },
    destroy: async () => {
      throw new Error("Wrong driver");
    },
    status: async () => "missing",
  };
  const runner = startLiveRunner(ctx.db, {
    driver: fallback,
    secret,
    gatewayUrl: "http://127.0.0.1:1",
    hostState: (id) => ({ online: hub.online(id), paused: hub.state(id)?.paused ?? false }),
    intervalMs: 50,
    log: () => undefined,
  });
  cleanups.push(runner.stop);
  fake.close();
  await expect
    .poll(
      async () =>
        (
          (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id)))[0]
            ?.body as WorkspaceBody
        )?.live?.hostWait,
    )
    .toContain("offline");
  await device(enrolled, deviceOptions);
  await expect
    .poll(
      async () =>
        (
          (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, workspace.id)))[0]
            ?.body as WorkspaceBody
        )?.live?.hostWait,
    )
    .toBeUndefined();
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ status: "stopped" })
    .where(eq(schema.agentWorkspaces.id, workspace.id));
  await expect
    .poll(
      async () =>
        (await ctx.db.select().from(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, workspace.id)))[0]?.state,
    )
    .toBe("stopped");
  runner.stop();
  /* agentd stops its own processes on SIGTERM and exits cleanly. */
  await expect.poll(() => Boolean(child && (child.exitCode !== null || child.signalCode !== null))).toBe(true);
});
