import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import { HOST_CLOSE, HOST_STREAM_CREDIT, type HostEnrollResult } from "@veltic/shared";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { once } from "node:events";
import http from "node:http";
import type net from "node:net";
import { WebSocket } from "ws";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig, type ApiConfig } from "../src/env.ts";
import { getHostHub, type HostHub } from "../src/hosts/hub.ts";
import { hostHash } from "../src/hosts/listener.ts";
import { cloneDatabase } from "./database.ts";
import { key, signIn, trpc, v1, WEB, type Session } from "./helpers.ts";
import { enrollFakeDevice, FakeHostDevice } from "./host-device.ts";

const SERVER_ADDRESS = "https://app.veltic.dev";
const CONNECT_PATH = "/hosts/connect";
const config = () => loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: SERVER_ADDRESS, VELTIC_HOSTS: "on" });
let database: Awaited<ReturnType<typeof cloneDatabase>>;
let app: FastifyInstance;
let origin: string;
let owner: Session;
let hub: HostHub;
const devices: FakeHostDevice[] = [];

beforeAll(async () => {
  database = await cloneDatabase();
  app = await buildApp({ db: database.db, config: config() });
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
  owner = await signIn(app, "pawel");
  hub = getHostHub()!;
});

afterAll(async () => {
  for (const fake of devices) fake.close();
  await app?.close();
  await database?.drop();
});

async function pairing() {
  const result = await trpc(app, owner, "mutation", "hosts.createPairing", { idempotencyKey: key() });
  expect(result.status, result.message).toBe(200);
  return result.data as { code: string; expiresAt: string };
}

async function enroll() {
  return enrollFakeDevice(origin, (await pairing()).code);
}

async function device(enrolled: HostEnrollResult, options: ConstructorParameters<typeof FakeHostDevice>[2] = {}) {
  const fake = new FakeHostDevice(origin, enrolled, { ...options, connectPath: CONNECT_PATH });
  devices.push(fake);
  await fake.ready;
  return fake;
}

async function workspace(slug: string) {
  const [row] = await database.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.slug, slug));
  expect(row).toBeDefined();
  return row!;
}

async function place(workspaceId: string, hostId: string) {
  await database.db
    .update(schema.agentWorkspaces)
    .set({
      body: sql`jsonb_set(${schema.agentWorkspaces.body}, '{computeTarget}', jsonb_build_object('kind', 'host', 'id', ${hostId}::text))`,
    })
    .where(eq(schema.agentWorkspaces.id, workspaceId));
}

function refusedUpgrade(address: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; upgraded: boolean }>((resolve, reject) => {
    let upgraded = false;
    const socket = new WebSocket(`${address.replace(/^http/, "ws")}${CONNECT_PATH}`, {
      headers,
      handshakeTimeout: 3000,
    });
    socket.once("error", reject);
    socket.once("open", () => {
      upgraded = true;
      socket.terminate();
      reject(new Error("The device socket upgraded before rejecting the request."));
    });
    socket.once("unexpected-response", (_request, response) => {
      response.resume();
      socket.terminate();
      resolve({ status: response.statusCode!, upgraded });
    });
    socket.once("close", () => {
      if (!upgraded) reject(new Error("The device socket closed without an HTTP rejection."));
    });
  });
}

async function temporaryApp(
  overrides: Partial<ApiConfig>,
  run: (testApp: FastifyInstance, address: string) => Promise<void>,
) {
  const testApp = await buildApp({ db: database.db, config: { ...config(), ...overrides } });
  try {
    const address = await testApp.listen({ host: "127.0.0.1", port: 0 });
    await run(testApp, address);
  } finally {
    await testApp.close();
  }
}

describe("devices on the main API origin", () => {
  it("exposes the configured server address for pairing", async () => {
    expect((await trpc(app, owner, "query", "hosts.connection", {})).data).toEqual({
      enabled: true,
      serverAddress: SERVER_ADDRESS,
    });
    expect((await fetch(`${origin}/health`)).status).toBe(200);
  });

  it("only enrolls from a single-use ten-minute code belonging to an account and owner", async () => {
    const pair = await pairing();
    expect(Date.parse(pair.expiresAt) - Date.now()).toBeGreaterThan(599_000);
    expect(Date.parse(pair.expiresAt) - Date.now()).toBeLessThanOrEqual(600_000);
    const attempts = await Promise.allSettled([
      enrollFakeDevice(origin, pair.code),
      enrollFakeDevice(origin, pair.code),
    ]);
    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === "rejected")).toHaveLength(1);
    const enrolled = (
      attempts.find((attempt) => attempt.status === "fulfilled") as PromiseFulfilledResult<HostEnrollResult>
    ).value;
    const [row] = await database.db.select().from(schema.hosts).where(eq(schema.hosts.id, enrolled.hostId));
    const [account] = await database.db
      .select()
      .from(schema.accounts)
      .where(eq(schema.accounts.ownerUserId, SEED_USERS.pawel.id));
    expect(row).toMatchObject({
      ownerUserId: SEED_USERS.pawel.id,
      accountId: account!.id,
      tokenHash: hostHash(enrolled.token),
      revokedAt: null,
    });
    const fake = await device(enrolled);
    expect(hub.online(enrolled.hostId)).toBe(true);
    fake.close();

    const expired = await pairing();
    await database.db
      .update(schema.hostPairings)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.hostPairings.codeHash, hostHash(expired.code)));
    await expect(enrollFakeDevice(origin, expired.code)).rejects.toThrow("401");
  });

  it("rejects missing, unpaired and web-session credentials before the WebSocket upgrade", async () => {
    const credentials: Array<Record<string, string>> = [
      {},
      { authorization: "Bearer bad" },
      { authorization: `Bearer vh_${"a".repeat(43)}` },
      { cookie: owner.cookie },
      { authorization: `Bearer ${owner.token}` },
    ];
    for (const headers of credentials)
      expect(await refusedUpgrade(origin, headers)).toEqual({ status: 401, upgraded: false });
  });

  it("never accepts a device token for authenticated web routes", async () => {
    const enrolled = await enroll();
    const response = await app.inject({
      method: "GET",
      url: "/trpc/hosts.list?input=%7B%7D",
      headers: { authorization: `Bearer ${enrolled.token}` },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.data.code).toBe("UNAUTHORIZED");
    expect((await v1(app, { token: enrolled.token }, "GET", "/v1/hosts")).status).toBe(401);
    expect((await trpc(app, owner, "query", "hosts.list", {})).status).toBe(200);
  });

  it("rejects every browser Origin before upgrade even with valid device credentials", async () => {
    const enrolled = await enroll();
    for (const browserOrigin of [SERVER_ADDRESS, WEB, "https://attacker.example", "null"])
      expect(
        await refusedUpgrade(origin, {
          authorization: `Bearer ${enrolled.token}`,
          cookie: owner.cookie,
          origin: browserOrigin,
        }),
      ).toEqual({ status: 403, upgraded: false });
    const fake = await device(enrolled);
    expect(hub.online(enrolled.hostId)).toBe(true);
    fake.close();
  });

  it("closes a revoked device and refuses reconnect before upgrade", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled);
    const closed = once(fake.ws, "close");
    const removed = await trpc(app, owner, "mutation", "hosts.remove", {
      hostId: enrolled.hostId,
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(removed.status, removed.message).toBe(200);
    expect((await closed)[0]).toBe(HOST_CLOSE.unauthorized);
    expect(hub.online(enrolled.hostId)).toBe(false);
    expect(await refusedUpgrade(origin, { authorization: `Bearer ${enrolled.token}` })).toEqual({
      status: 401,
      upgraded: false,
    });
    const revoked = await enroll();
    await database.db.update(schema.hosts).set({ revokedAt: new Date() }).where(eq(schema.hosts.id, revoked.hostId));
    expect(await refusedUpgrade(origin, { authorization: `Bearer ${revoked.token}` })).toEqual({
      status: 401,
      upgraded: false,
    });
  });

  it("only opens streams to the device owner's own placed workspaces in the same account", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled);
    const own = await workspace("email-signin");
    const sameAccount = await workspace("sarah-webhooks");
    const otherAccount = await workspace("orbit-agent");
    await expect(hub.openStream(enrolled.hostId, own.id)).rejects.toThrow("not placed");
    const otherDevice = await enroll();
    await place(own.id, otherDevice.hostId);
    await expect(hub.openStream(enrolled.hostId, own.id)).rejects.toThrow("not placed");
    for (const foreign of [sameAccount, otherAccount]) {
      await place(foreign.id, enrolled.hostId);
      await expect(hub.openStream(enrolled.hostId, foreign.id)).rejects.toThrow("not placed");
    }
    expect(fake.messages.filter((message) => message.type === "open")).toEqual([]);
    fake.close();
  });

  it("carries a placed workspace's HTTP stream with credit and simultaneous control messages", async () => {
    const upstream = http.createServer((request, response) => request.pipe(response));
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const enrolled = await enroll();
    const fake = await device(enrolled, { port: (upstream.address() as net.AddressInfo).port });
    try {
      const placed = await workspace("email-signin");
      await place(placed.id, enrolled.hostId);
      const stream = await hub.openStream(enrolled.hostId, placed.id);
      const payload = Buffer.alloc(HOST_STREAM_CREDIT * 4, 73);
      const echoed = new Promise<Buffer>((resolve, reject) => {
        const request = http.request(
          "http://host.invalid/echo",
          {
            method: "POST",
            createConnection: () => stream,
            headers: { "content-length": payload.length },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => resolve(Buffer.concat(chunks)));
          },
        );
        request.on("error", reject);
        request.end(payload);
      });
      const control = hub.request(enrolled.hostId, { method: "capabilities.refresh", params: {} });
      expect((await echoed).equals(payload)).toBe(true);
      expect((await control).xcode?.licenseAccepted).toBe(true);
      expect(fake.messages).toContainEqual(expect.objectContaining({ type: "open", workspaceId: placed.id }));
      expect(fake.bytesSent).toBeGreaterThan(HOST_STREAM_CREDIT);
      expect(hub.online(enrolled.hostId)).toBe(true);
    } finally {
      fake.close();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("pings at 25 seconds and fences a silent device after 45 seconds", async () => {
    const enrolled = await enroll();
    const fake = await device(enrolled, { autoPong: false });
    let pings = 0;
    fake.ws.on("ping", () => pings++);
    const started = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(started + 24_000);
    try {
      await new Promise((resolve) => setTimeout(resolve, 650));
      expect(pings).toBe(0);
      clock.mockReturnValue(started + 25_100);
      await expect.poll(() => pings).toBe(1);
      expect(hub.online(enrolled.hostId)).toBe(true);
      clock.mockReturnValue(started + 44_000);
      await new Promise((resolve) => setTimeout(resolve, 650));
      expect(hub.online(enrolled.hostId)).toBe(true);
      clock.mockReturnValue(started + 45_100);
      await expect.poll(() => fake.ws.readyState).toBe(WebSocket.CLOSED);
      expect(hub.online(enrolled.hostId)).toBe(false);
    } finally {
      clock.mockRestore();
      fake.close();
    }
  });
});

describe("operator and request limits", () => {
  it("does not expose device transports or issue pairing codes when disabled", async () => {
    await temporaryApp({ hostsEnabled: false }, async (disabled, address) => {
      expect((await trpc(disabled, owner, "query", "hosts.connection", {})).data).toMatchObject({ enabled: false });
      expect((await trpc(disabled, owner, "mutation", "hosts.createPairing", { idempotencyKey: key() })).status).toBe(
        400,
      );
      expect((await disabled.inject({ method: "POST", url: "/host/v1/enroll", payload: {} })).statusCode).toBe(404);
      expect(await refusedUpgrade(address)).toEqual({ status: 404, upgraded: false });
    });
  });

  it("limits pairing and socket attempts by client IP without trusting spoofed forwarded headers", async () => {
    await temporaryApp({}, async (limited, address) => {
      for (let i = 0; i < 21; i++) {
        const response = await limited.inject({
          method: "POST",
          url: "/host/v1/enroll",
          remoteAddress: "203.0.113.10",
          headers: { "x-forwarded-for": `198.51.100.${i + 1}` },
          payload: {
            code: "AAAA-AAAA",
            name: "Test Mac",
            os: "macos",
            arch: "arm64",
            osVersion: "27.0",
            version: "0.1.0",
          },
        });
        expect(response.statusCode).toBe(i < 20 ? 401 : 429);
      }
      expect(
        (
          await limited.inject({
            method: "POST",
            url: "/host/v1/enroll",
            remoteAddress: "203.0.113.11",
            payload: {
              code: "AAAA-AAAA",
              name: "Test Mac",
              os: "macos",
              arch: "arm64",
              osVersion: "27.0",
              version: "0.1.0",
            },
          })
        ).statusCode,
      ).toBe(401);
      for (let i = 0; i < 61; i++)
        expect(await refusedUpgrade(address, { "x-forwarded-for": `198.51.100.${i + 1}` })).toEqual({
          status: i < 60 ? 401 : 429,
          upgraded: false,
        });
    });
  });

  it("uses the actual forwarded client IP only from a configured reverse proxy", async () => {
    await temporaryApp({ trustedProxies: ["127.0.0.1"] }, async (proxied, address) => {
      for (let i = 0; i < 21; i++) {
        const response = await proxied.inject({
          method: "POST",
          url: "/host/v1/enroll",
          remoteAddress: "127.0.0.1",
          headers: { "x-forwarded-for": "198.51.100.10" },
          payload: {
            code: "AAAA-AAAA",
            name: "Test Mac",
            os: "macos",
            arch: "arm64",
            osVersion: "27.0",
            version: "0.1.0",
          },
        });
        expect(response.statusCode).toBe(i < 20 ? 401 : 429);
      }
      expect(
        (
          await proxied.inject({
            method: "POST",
            url: "/host/v1/enroll",
            remoteAddress: "127.0.0.1",
            headers: { "x-forwarded-for": "198.51.100.11" },
            payload: {
              code: "AAAA-AAAA",
              name: "Test Mac",
              os: "macos",
              arch: "arm64",
              osVersion: "27.0",
              version: "0.1.0",
            },
          })
        ).statusCode,
      ).toBe(401);
      for (let i = 0; i < 61; i++)
        expect(await refusedUpgrade(address, { "x-forwarded-for": "198.51.100.10" })).toEqual({
          status: i < 60 ? 401 : 429,
          upgraded: false,
        });
      expect(await refusedUpgrade(address, { "x-forwarded-for": "198.51.100.11" })).toEqual({
        status: 401,
        upgraded: false,
      });
    });
  });
});
