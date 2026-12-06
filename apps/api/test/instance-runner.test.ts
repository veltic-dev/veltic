import { afterAll, beforeAll, expect, it } from "vitest";
import { schema } from "@veltic/db";
import {
  AGENTD_VERSION,
  INSTANCE_RUNNER_ID,
  registerSandboxConnector,
  runnerDriver,
  runnerWorkspaceId,
  sandboxConnection,
  type SandboxDriver,
} from "@veltic/sandbox";
import { HOST_PROTOCOL, type WorkspaceBody } from "@veltic/shared";
import { eq } from "drizzle-orm";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import { WebSocket } from "ws";
import { HostHub } from "../src/hosts/hub.ts";
import { createHostListener } from "../src/hosts/listener.ts";
import { runnerEnrollmentStore } from "../src/runner/enrollment.ts";
import { registerPreviewTls } from "../src/runner/preview-tls.ts";
import { runnerRuntime } from "../../runner/src/runtime.ts";
import { startApp } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>,
  hub: HostHub,
  listener: ReturnType<typeof createHostListener>,
  dir: string,
  ws: WebSocket,
  token: string;
let runtime: Awaited<ReturnType<typeof runnerRuntime>>;
let origin: string;
const served = http.createServer((req, res) => {
  res.end(req.headers["x-workspace-token"] === "scoped-token" ? "scoped" : "refused");
});
const tls = Fastify();
let clearConnector: () => void;
beforeAll(async () => {
  ctx = await startApp();
  dir = await mkdtemp(join(tmpdir(), "instance-runner-"));
  hub = new HostHub(ctx.db);
  hub.runnerEnrollment = await runnerEnrollmentStore(dir);
  token = (await readFile(hub.runnerEnrollment.file, "utf8")).trim();
  listener = createHostListener(ctx.db, hub);
  await listener.listen("127.0.0.1:0");
  origin = `ws://127.0.0.1:${(listener.server.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => served.listen(0, "127.0.0.1", resolve));
  const fakeDocker: SandboxDriver = {
    name: "docker",
    create: async () => ({
      driver: "docker",
      externalId: "fake-proxy",
      url: `http://127.0.0.1:${(served.address() as AddressInfo).port}`,
      headers: { "x-workspace-token": "scoped-token" },
    }),
    start: async (ref) => ref,
    stop: async () => {},
    destroy: async () => {},
    status: async () => "running",
  };
  runtime = await runnerRuntime(fakeDocker, join(dir, "state.json"));
  ws = new WebSocket(`${origin}/hosts/connect`, { headers: { authorization: `Bearer ${token}` } });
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
        workspaces: [],
      }),
    );
    ws.on("message", (raw, binary) => {
      if (!binary && JSON.parse(raw.toString()).type === "welcome") resolve();
    });
  });
  clearConnector = registerSandboxConnector("runner", (ref) =>
    hub.openStream(INSTANCE_RUNNER_ID, runnerWorkspaceId(ref)),
  );
  registerPreviewTls(tls, ctx.db, "https://{id}.preview.instance.example");
});
afterAll(async () => {
  clearConnector?.();
  ws?.terminate();
  hub?.close();
  await listener?.close();
  await tls.close();
  served.closeAllConnections();
  await new Promise<void>((resolve) => served.close(() => resolve()));
  await ctx?.stop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

it("accepts instance capacity across owners and accounts while refusing personal placements and unknown IDs", async () => {
  const rows = await ctx.db.select().from(schema.agentWorkspaces);
  const owners = new Set<string>();
  const accounts = new Set<string>();
  const driver = runnerDriver(hub, () => "workspace-scoped-token");
  for (const row of rows) {
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: { ...(row.body as WorkspaceBody), computeTarget: { kind: "managed", id: "managed" } } })
      .where(eq(schema.agentWorkspaces.id, row.id));
    const ref = await driver.create(
      { workspaceId: row.id, accountId: row.accountId, ownerUserId: row.ownerUserId },
      "workspace-scoped-token",
    );
    owners.add(row.ownerUserId);
    accounts.add(row.accountId);
    const body = await new Promise<string>((resolve, reject) => {
      const req = http.get(new URL("/health", ref.url), { ...sandboxConnection(ref), headers: ref.headers }, (res) => {
        let text = "";
        res.on("data", (chunk) => (text += String(chunk)));
        res.on("end", () => resolve(text));
      });
      req.on("error", reject);
    });
    expect(body).toBe("scoped");
  }
  expect(owners.size).toBeGreaterThan(1);
  expect(accounts.size).toBeGreaterThan(1);
  await expect(hub.authorizeWorkspace(INSTANCE_RUNNER_ID, randomUUID())).rejects.toThrow("not placed");
  const row = rows[0]!;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row.body as WorkspaceBody), computeTarget: { kind: "host", id: randomUUID() } } })
    .where(eq(schema.agentWorkspaces.id, row.id));
  await expect(hub.authorizeWorkspace(INSTANCE_RUNNER_ID, row.id)).rejects.toThrow("not placed");
});
it("answers TLS ask only for undeleted live workspace hosts and rate limits the endpoint", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row!.body as WorkspaceBody), engine: "live" } })
    .where(eq(schema.agentWorkspaces.id, row!.id));
  const ask = (domain: string) => tls.inject({ url: `/internal/preview-tls/ask?domain=${encodeURIComponent(domain)}` });
  expect((await ask(`${row!.id}.preview.instance.example`)).statusCode).toBe(200);
  expect((await ask(`${row!.id}.preview.evil.example`)).statusCode).toBe(404);
  expect((await ask(`${randomUUID()}.preview.instance.example`)).statusCode).toBe(404);
  expect((await ask(`instance.example`)).statusCode).toBe(404);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(row!.body as WorkspaceBody), engine: "live", projectDeletion: true } })
    .where(eq(schema.agentWorkspaces.id, row!.id));
  expect((await ask(`${row!.id}.preview.instance.example`)).statusCode).toBe(404);
  for (let i = 0; i < 120; i++) await ask(`${randomUUID()}.preview.instance.example`);
  expect((await ask(`${randomUUID()}.preview.instance.example`)).statusCode).toBe(429);
  expect((await ask("invalid.example")).statusCode).toBe(404);
});
it("requires expiring review grants and permits teardown from persisted sandbox provenance", async () => {
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).limit(1);
  const scope = {
    workspaceId: randomUUID(),
    accountId: row!.accountId,
    ownerUserId: row!.ownerUserId,
    projectId: row!.projectId,
    purpose: "review" as const,
    expiresAt: Date.now() + 60_000,
  };
  const driver = runnerDriver(hub, () => "workspace-scoped-token");
  await expect(driver.create({ ...scope, purpose: undefined }, "workspace-scoped-token")).rejects.toThrow("not placed");
  const ref = await driver.create(scope, "workspace-scoped-token");
  expect(await hub.scopeFor(scope.workspaceId)).toMatchObject({ purpose: "review", ownerUserId: row!.ownerUserId });
  await driver.destroy(ref);
  const orphanId = randomUUID();
  const orphan = {
    driver: "runner",
    externalId: `${INSTANCE_RUNNER_ID}/${orphanId}`,
    url: "http://runner.invalid",
    headers: {},
  };
  await ctx.db
    .insert(schema.sandboxes)
    .values({ ...orphan, workspaceId: orphanId, accountId: row!.accountId, ownerUserId: row!.ownerUserId });
  await expect(hub.authorizeWorkspace(INSTANCE_RUNNER_ID, orphanId)).rejects.toThrow("not placed");
  await expect(driver.destroy(orphan)).resolves.toBeUndefined();
});
it("revokes active streams and rejects reenrollment with the old instance credential", async () => {
  const closed = new Promise<void>((resolve) => ws.once("close", () => resolve()));
  await hub.runnerEnrollment!.revoke();
  await closed;
  expect(hub.online(INSTANCE_RUNNER_ID)).toBe(false);
  await expect(hub.openStream(INSTANCE_RUNNER_ID, randomUUID())).rejects.toThrow("revoked or disconnected");
  const rejected = new WebSocket(`${origin}/hosts/connect`, { headers: { authorization: `Bearer ${token}` } });
  const status = await new Promise<number>((resolve) => {
    rejected.on("unexpected-response", (_req, res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    rejected.on("error", () => {});
  });
  expect(status).toBe(401);
  rejected.terminate();
});
