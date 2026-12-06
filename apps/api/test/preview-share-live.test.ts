import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { liveSecret } from "../src/live.ts";
import { startPreviewServer } from "../src/preview-server.ts";
import { forgetShareChecks } from "../src/preview-share-checks.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

/* Live app links reach the workspace's real running frontend through the preview server
   (invariant 11): only the declared frontend port, with audience, expiry and revocation
   checked on every request, and never Veltic's sample app. The sandbox is a local fake
   that echoes what agentd would receive. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let ids: Awaited<ReturnType<typeof loadIds>>;
let owner: Session;
let preview: http.Server;
let upstream: http.Server;
let original: typeof schema.agentWorkspaces.$inferSelect;
const WEB_PORT = 5173;
const sockets = new Set<import("node:net").Socket>();
const track = (server: http.Server) => server.on("connection", (socket) => sockets.add(socket));

const echo = (req: http.IncomingMessage) => ({
  path: req.url,
  port: req.headers["x-veltic-port"],
  cookie: req.headers.cookie ?? null,
});

beforeAll(async () => {
  ctx = await startApp();
  owner = await signIn(ctx.app, "pawel");
  const member = await signIn(ctx.app, "sarah");
  ids = await loadIds(ctx.app, owner, member);
  preview = track(startPreviewServer(ctx.db, liveSecret(), 0));
  await once(preview, "listening");
  upstream = http.createServer((req, res) => {
    /* A response that stays open, like server-sent events or a long download. */
    if (req.url === "/stream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      return res.write("data: first\n\n");
    }
    res.end(JSON.stringify(echo(req)));
  });
  upstream.on("upgrade", (req, socket) => {
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`);
    socket.write(JSON.stringify(echo(req)));
  });
  track(upstream).listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const [row] = await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  original = row!;
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: ids.pawelLumen,
    accountId: original.accountId,
    ownerUserId: original.ownerUserId,
    driver: "docker",
    externalId: "fake-live-share",
    url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    headers: {},
    state: "running",
  });
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  preview?.closeAllConnections();
  if (preview) await new Promise<void>((resolve) => preview.close(() => resolve()));
  upstream?.closeAllConnections();
  if (upstream) await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await ctx?.stop();
});

/* The workspace as a live agent leaves it: a running frontend started with start_app. */
async function makeLive(webStatus = "running", port = WEB_PORT) {
  const body = original.body as Record<string, unknown>;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "running",
      body: {
        ...body,
        engine: "live",
        terminals: [
          { id: "agent", name: "Agent", repo: "lumen-web", status: "running", lines: [] },
          {
            id: "app-site",
            name: "site",
            repo: "lumen-web",
            command: "pnpm dev",
            status: webStatus,
            port,
            service: "web",
            lines: [],
          },
        ],
        live: {
          turn: "idle",
          steps: 0,
          processes: [{ name: "site", repo: "lumen-web", command: "pnpm dev", port, service: "web" }],
        },
      },
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
}
beforeEach(async () => {
  await ctx.db.delete(schema.previewGrants).where(eq(schema.previewGrants.workspaceId, ids.pawelLumen));
  await makeLive();
});

function request(path: string, cookie?: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.get(
      `http://127.0.0.1:${(preview.address() as AddressInfo).port}${path}`,
      { headers: { host: `${ids.pawelLumen}.preview.localhost`, ...(cookie ? { cookie } : {}), ...headers } },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.on("error", reject);
  });
}
const cookiesOf = (headers: http.IncomingHttpHeaders) => [headers["set-cookie"] ?? []].flat();

async function share(audience: "project" | "public", mode: "live" | "pinned" = "live") {
  return trpc(ctx.app, owner, "mutation", "agents.shareApp", {
    workspaceId: ids.pawelLumen,
    audience,
    hours: 24,
    mode,
    idempotencyKey: key(),
  });
}
/* The share link as sent: the API bounces to the preview origin's entry, which hands out
   the share pass. Returns that pass as a cookie header. */
async function open(link: string, session?: Session, query = "") {
  const bounced = await ctx.app.inject({
    method: "GET",
    url: `${link}${query}`,
    headers: session ? { cookie: session.cookie } : {},
  });
  expect(bounced.statusCode).toBe(302);
  const target = new URL(String(bounced.headers.location));
  expect(target.hostname).toBe(`${ids.pawelLumen}.preview.localhost`);
  return request(`${target.pathname}${target.search}`);
}
async function pass(link: string, session?: Session, query = "") {
  const entered = await open(link, session, query);
  expect(entered.status, entered.body).toBe(302);
  expect(entered.headers.location).toBe("/");
  const cookies = cookiesOf(entered.headers);
  expect(cookies[0]).toMatch(/^__Host-veltic_ps=[^;]+; Path=\/; HttpOnly; Secure; SameSite=None; Partitioned/);
  expect(cookies.some((c) => c.startsWith("__Host-veltic_pv=;") && c.includes("Max-Age=0"))).toBe(true);
  return cookies[0]!.split(";")[0]!;
}

it("opens the running frontend for a public live link, only on its declared port", async () => {
  const created = await share("public");
  expect(created.status, created.message).toBe(200);
  const cookie = await pass(created.data.link);
  const app = await request("/dashboard?tab=1", `${cookie}; app_session=kept`, { "x-veltic-port": "22" });
  expect(app.status).toBe(200);
  expect(JSON.parse(app.body)).toEqual({
    path: "/dashboard?tab=1",
    port: String(WEB_PORT),
    cookie: "app_session=kept",
  });
  expect(app.headers["cache-control"]).toBe("private, no-cache");
  /* No sample app on a live workspace: its /preview-app paths belong to the real app. */
  const sampleState = await request(`/preview-app/api/state?s=${created.data.link.split("/").pop()}`, cookie);
  expect(JSON.parse(sampleState.body)).toMatchObject({ port: String(WEB_PORT) });
  /* Without the pass, or with a forged one, nothing is proxied. */
  expect((await request("/dashboard")).status).toBe(401);
  const forged = await request("/dashboard", `${cookie.slice(0, -3)}abc`);
  expect(forged.status).toBe(401);
  expect(forged.body).not.toContain(String(WEB_PORT));
  /* A guest view of a public link works without any session. */
  expect((await request("/", await pass(created.data.link, owner, "?guest=1"))).status).toBe(200);
});

it("stops a live link at once on revocation and expiry", async () => {
  const created = await share("public");
  const cookie = await pass(created.data.link);
  expect((await request("/", cookie)).status).toBe(200);
  const revoked = await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", {
    grantId: created.data.id,
    idempotencyKey: key(),
  });
  expect(revoked.status).toBe(200);
  const denied = await request("/", cookie);
  expect(denied.status).toBe(404);
  expect(denied.body).toContain("This preview is private");
  expect((await open(created.data.link)).status).toBe(404);

  const again = await share("public");
  const fresh = await pass(again.data.link);
  await ctx.db
    .update(schema.previewGrants)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.previewGrants.id, again.data.id));
  expect((await request("/", fresh)).status).toBe(404);
});

it("keeps a live link on the port it was shared on; a moved app needs a new share", async () => {
  const created = await share("public");
  const cookie = await pass(created.data.link);
  expect(JSON.parse((await request("/", cookie)).body)).toMatchObject({ port: String(WEB_PORT) });
  /* The agent re-registers its app on another port, such as a browser's DevTools port. */
  await makeLive("running", 9222);
  /* Until the short check cache lapses, the link still reaches only the shared port. */
  expect(JSON.parse((await request("/", cookie)).body)).toMatchObject({ port: String(WEB_PORT) });
  forgetShareChecks(created.data.id);
  const moved = await request("/", cookie);
  expect(moved.status).toBe(404);
  expect(moved.body).toContain("This app link has ended");
  expect(moved.body).not.toContain("9222");
  expect((await open(created.data.link)).status).toBe(404);
  const again = await share("public");
  expect(again.status, again.message).toBe(200);
  expect(again.data.id).not.toBe(created.data.id);
  const [old] = await ctx.db.select().from(schema.previewGrants).where(eq(schema.previewGrants.id, created.data.id));
  expect(old!.revokedAt).not.toBeNull();
  expect((await request("/", cookie)).status).toBe(404);
  const fresh = await pass(again.data.link);
  expect(JSON.parse((await request("/", fresh)).body)).toMatchObject({ port: "9222" });
  expect((await share("public")).data.id).toBe(again.data.id);
});

/* Opens a long response through the preview server and resolves once its first chunk
   arrives; `ended` settles when the preview server cuts it. */
function stream(cookie: string) {
  return new Promise<{ ended: Promise<number> }>((resolve, reject) => {
    const req = http.get(
      `http://127.0.0.1:${(preview.address() as AddressInfo).port}/stream`,
      { headers: { host: `${ids.pawelLumen}.preview.localhost`, cookie } },
      (res) => {
        expect(res.statusCode).toBe(200);
        const started = Date.now();
        const ended = new Promise<number>((done) => {
          res.on("close", () => done(Date.now() - started));
          res.on("error", () => undefined);
        });
        res.once("data", () => resolve({ ended }));
      },
    );
    req.on("error", () => undefined);
    setTimeout(() => reject(new Error("The stream never started")), 5000);
  });
}

it("ends long responses once a live link is revoked or expires", async () => {
  const created = await share("public");
  const cookie = await pass(created.data.link);
  const streaming = await stream(cookie);
  await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", { grantId: created.data.id, idempotencyKey: key() });
  expect(await streaming.ended).toBeLessThan(2500);

  const again = await share("public");
  const fresh = await stream(await pass(again.data.link));
  await ctx.db
    .update(schema.previewGrants)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.previewGrants.id, again.data.id));
  /* An expiry written straight to the database waits out the short check cache. */
  expect(await fresh.ended).toBeLessThan(6000);
});

it("shows the app as offline while its frontend or the sandbox is stopped", async () => {
  const created = await share("public");
  const cookie = await pass(created.data.link);
  await makeLive("stopped");
  forgetShareChecks(created.data.id);
  const offline = await request("/", cookie);
  expect(offline.status).toBe(503);
  expect(offline.body).toContain("This app is offline");
  expect((await open(created.data.link)).status).toBe(503);
  await makeLive();
  forgetShareChecks(created.data.id);
  expect((await request("/", cookie)).status).toBe(200);
  await ctx.db
    .update(schema.sandboxes)
    .set({ state: "stopped" })
    .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
  try {
    expect((await request("/", cookie)).status).toBe(503);
  } finally {
    await ctx.db
      .update(schema.sandboxes)
      .set({ state: "running" })
      .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
  }
});

it("admits only signed-in project members to a project link, for as long as their session lasts", async () => {
  const created = await share("project");
  expect(created.status).toBe(200);
  expect((await open(created.data.link)).status).toBe(404);
  const outsider = await signIn(ctx.app, "olga");
  expect((await open(created.data.link, outsider)).status).toBe(404);
  const member = await signIn(ctx.app, "sarah");
  const cookie = await pass(created.data.link, member);
  expect((await request("/", cookie)).status).toBe(200);
  /* The member never gets the owner's preview: the pass reaches only the shared frontend. */
  const signedOut = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/sign-out",
    headers: { cookie: member.cookie, origin: WEB },
  });
  expect(signedOut.statusCode).toBe(200);
  const expired = await request("/", cookie);
  expect(expired.status).toBe(401);
  expect(cookiesOf(expired.headers).some((c) => c.startsWith("__Host-veltic_ps=;"))).toBe(true);
});

it("proxies WebSockets for a live link and closes them when the link is revoked", async () => {
  const created = await share("public");
  const cookie = await pass(created.data.link);
  const socket = await new Promise<{ body: string; closed: Promise<void> }>((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${(preview.address() as AddressInfo).port}/ws`, {
      headers: {
        host: `${ids.pawelLumen}.preview.localhost`,
        cookie,
        connection: "Upgrade",
        upgrade: "websocket",
      },
    });
    req.on("upgrade", (_res, sock, head) => {
      let body = head.toString();
      const closed = new Promise<void>((done) => sock.on("close", () => done()));
      sock.on("data", (chunk: Buffer) => {
        body += chunk.toString();
        if (body.includes("}")) resolve({ body, closed });
      });
      if (body.includes("}")) resolve({ body, closed });
      sock.on("error", () => undefined);
    });
    req.on("error", reject);
  });
  expect(JSON.parse(socket.body)).toMatchObject({ path: "/ws", port: String(WEB_PORT), cookie: null });
  await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", { grantId: created.data.id, idempotencyKey: key() });
  await socket.closed;
});

it("refuses kept tester versions for live workspaces instead of serving the sample app", async () => {
  const pinned = await share("public", "pinned");
  expect(pinned.status).toBe(400);
  expect(pinned.message).toContain("Kept tester versions need separate hosting");
  const created = await share("public");
  const pin = await trpc(ctx.app, owner, "mutation", "agents.pinAppLink", {
    grantId: created.data.id,
    idempotencyKey: key(),
  });
  expect(pin.status).toBe(400);
});
