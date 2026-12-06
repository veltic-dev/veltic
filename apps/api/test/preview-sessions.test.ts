import { issueTicket, readTicket } from "@veltic/agents";
import { schema } from "@veltic/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { liveSecret } from "../src/live.ts";
import { startPreviewServer } from "../src/preview-server.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, v1, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let ids: Awaited<ReturnType<typeof loadIds>>;
let owner: Session;
let preview: http.Server;

beforeAll(async () => {
  ctx = await startApp();
  owner = await signIn(ctx.app, "pawel");
  const member = await signIn(ctx.app, "sarah");
  ids = await loadIds(ctx.app, owner, member);
  preview = startPreviewServer(ctx.db, liveSecret(), 0);
  await once(preview, "listening");
});
afterAll(async () => {
  preview?.closeAllConnections();
  if (preview) await new Promise<void>((resolve) => preview.close(() => resolve()));
  await ctx?.stop();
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

async function trade(url: string) {
  const target = new URL(url);
  const response = await request(`${target.pathname}${target.search}`);
  expect(response.status, response.body).toBe(302);
  expect(response.headers["cache-control"]).toBe("no-store");
  return String(response.headers["set-cookie"]).split(";")[0]!;
}
async function link(session: Session) {
  const result = await trpc(ctx.app, session, "query", "agents.livePreview", { workspaceId: ids.pawelLumen });
  expect(result.status).toBe(200);
  return result.data.url as string;
}
async function bounce(path: string, session: Session) {
  const response = await ctx.app.inject({ method: "GET", url: path, headers: { cookie: session.cookie } });
  expect(response.statusCode).toBe(302);
  return String(response.headers.location);
}
async function signOut(session: Session) {
  const response = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/sign-out",
    headers: { cookie: session.cookie, origin: WEB },
  });
  expect(response.statusCode).toBe(200);
}

it("routes the first-level wildcard template end to end and rejects mismatched hosts", async () => {
  vi.stubEnv("PREVIEW_ORIGIN", "https://{id}-preview.veltic.dev");
  try {
    const target = new URL(await link(owner));
    expect(target.hostname).toBe(`${ids.pawelLumen}-preview.veltic.dev`);
    const response = await request(`${target.pathname}${target.search}`, undefined, { host: target.host });
    expect(response.status).toBe(302);
    const cookie = String(response.headers["set-cookie"]).split(";")[0]!;
    expect((await request("/preview-app/api/state", cookie, { host: target.host })).status).toBe(200);
    for (const host of [`${ids.pawelLumen}.preview.localhost`, `${target.host}.attacker.test`, "app.veltic.dev"])
      expect((await request("/preview-app/api/state", cookie, { host })).status).toBe(404);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("revokes owner URL tickets and cookies on sign-out while preserving another session", async () => {
  const first = await signIn(ctx.app, "pawel");
  const second = await signIn(ctx.app, "pawel");
  const url = await link(first);
  const ticket = readTicket(liveSecret(), new URL(url).searchParams.get("__vt"))!;
  expect(ticket.e).toBeGreaterThan(Date.now());
  const cookie = await trade(url);
  const otherLink = await v1(ctx.app, { token: second.token }, "GET", `/v1/workspaces/${ids.pawelLumen}/live-preview`);
  expect(otherLink.status).toBe(200);
  const otherCookie = await trade(otherLink.body.url as string);
  expect(otherCookie).not.toBe(cookie);
  expect((await request("/preview-app/api/state", cookie)).status).toBe(200);

  await signOut(first);
  const denied = await request("/preview-app/api/state", cookie);
  expect(denied.status).toBe(401);
  expect(String(denied.headers["set-cookie"])).toContain("__Host-veltic_pv=;");
  expect(String(denied.headers["set-cookie"])).toContain("Max-Age=0");
  const replay = await request(`/?__vt=${new URL(url).searchParams.get("__vt")}`);
  expect(replay.status).toBe(401);
  expect(replay.headers.location).toBeUndefined();
  expect((await request("/preview-app/api/state", otherCookie)).status).toBe(200);
  const renewed = await signIn(ctx.app, "pawel");
  expect((await request("/preview-app/api/state", await trade(await link(renewed)))).status).toBe(200);
  expect((await request("/preview-app/api/state", cookie)).status).toBe(401);
});

it.each(["link", "code"])("revokes preview tickets on passwordless %s session sign-out", async (method) => {
  const email = "pawel@example.com";
  const requested = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/passwordless/request",
    headers: { origin: WEB },
    payload: { email, idempotencyKey: key() },
  });
  expect(requested.statusCode).toBe(200);
  const [message] = await ctx.db
    .select()
    .from(schema.emailOutbox)
    .where(and(eq(schema.emailOutbox.to, email), isNull(schema.emailOutbox.invitationId)))
    .orderBy(desc(schema.emailOutbox.createdAt))
    .limit(1);
  expect(message).toBeDefined();
  const verified = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/passwordless/verify",
    headers: { origin: WEB },
    payload:
      method === "link"
        ? { token: new URL(message!.text.split("\n")[1]!).hash.slice(7) }
        : { email, code: message!.text.match(/enter code (\d{6})/)![1]! },
  });
  expect(verified.statusCode, verified.body).toBe(200);
  const signed: Session = {
    cookie: verified.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
    token: verified.json().token,
  };
  const url = await link(signed);
  const cookie = await trade(url);
  const otherCookie = await trade(await link(owner));
  expect((await request("/preview-app/api/state", cookie)).status).toBe(200);
  expect((await v1(ctx.app, { token: signed.token }, "GET", "/v1/me")).status).toBe(200);

  await signOut(signed);
  expect((await v1(ctx.app, { token: signed.token }, "GET", "/v1/me")).status).toBe(401);
  const denied = await request("/preview-app/api/state", cookie);
  expect(denied.status).toBe(401);
  expect(String(denied.headers["set-cookie"])).toContain("Max-Age=0");
  expect((await request(`/?__vt=${new URL(url).searchParams.get("__vt")}`)).status).toBe(401);
  expect((await request("/preview-app/api/state", otherCookie)).status).toBe(200);
});

it("binds workspace and project app-link bounce tickets to the viewer's session", async () => {
  const first = await signIn(ctx.app, "pawel");
  const member = await signIn(ctx.app, "sarah");
  const shared = await trpc(ctx.app, owner, "mutation", "agents.shareApp", {
    workspaceId: ids.pawelLumen,
    audience: "project",
    hours: 24,
    mode: "live",
    idempotencyKey: key(),
  });
  expect(shared.status).toBe(200);
  const token = (shared.data.link as string).split("/").pop()!;
  const ownerCookie = await trade(await bounce(`/preview-app/w/${ids.pawelLumen}`, first));
  const memberCookie = await trade(await bounce(`/preview-app/s/${token}`, member));
  const state = `/preview-app/api/state?s=${token}`;
  expect((await request("/preview-app/api/state", ownerCookie)).status).toBe(200);
  expect((await request(state, memberCookie)).status).toBe(200);
  await signOut(first);
  expect((await request("/preview-app/api/state", ownerCookie)).status).toBe(401);
  expect((await request(state, memberCookie)).status).toBe(200);
  await signOut(member);
  expect((await request(state, memberCookie)).status).toBe(401);
  expect(JSON.parse((await request(state)).body)).toMatchObject({ error: "This preview is private" });
});

it("rejects tickets after session expiry and tickets bound to another user's session", async () => {
  const expiring = await signIn(ctx.app, "pawel");
  const url = await link(expiring);
  const ticket = readTicket(liveSecret(), new URL(url).searchParams.get("__vt"))!;
  const cookie = await trade(url);
  await ctx.db
    .update(schema.session)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.session.id, ticket.s));
  expect(ticket.e).toBeGreaterThan(Date.now());
  expect((await request("/preview-app/api/state", cookie)).status).toBe(401);

  const member = await signIn(ctx.app, "sarah");
  const response = await ctx.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie: member.cookie },
  });
  const foreign = issueTicket(liveSecret(), { ...ticket, s: response.json().session.id as string });
  expect((await request("/preview-app/api/state", `__Host-veltic_pv=${foreign}`)).status).toBe(401);
  const unbound = issueTicket(liveSecret(), { ...ticket, s: "" });
  expect(readTicket(liveSecret(), unbound)).toBeNull();
  expect(JSON.parse((await request("/preview-app/api/state", `__Host-veltic_pv=${unbound}`)).body)).toMatchObject({
    error: "This preview is private",
  });
});

it("sends trusted preview forwarding headers on authenticated HTTP and WebSocket requests", async () => {
  const upstream = http.createServer((req, res) => res.end(JSON.stringify(req.headers)));
  upstream.on("upgrade", (req, socket) => {
    socket.end(
      `HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n${JSON.stringify(req.headers)}`,
    );
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const cookie = await trade(await link(owner));
  const host = `${ids.pawelLumen}.preview.localhost:8443`;
  vi.stubEnv("PREVIEW_ORIGIN", "https://{id}.preview.localhost:8443");
  await ctx.db.insert(schema.sandboxes).values({
    workspaceId: ids.pawelLumen,
    accountId: workspace!.accountId,
    ownerUserId: workspace!.ownerUserId,
    driver: "docker",
    externalId: "fake-preview",
    url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    headers: {},
    state: "running",
  });
  const expected = {
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
    "x-forwarded-port": "8443",
    "x-veltic-preview-origin": `https://${host}`,
  };
  const headers = {
    host,
    "x-forwarded-host": "forged.example",
    "x-forwarded-proto": "http",
    "x-forwarded-port": "123",
    "x-veltic-preview-origin": "https://forged.example",
  };
  try {
    expect((await request("/echo", undefined, headers)).status).toBe(401);
    const response = await request("/echo", `${cookie}; app_session=preserved`, headers);
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ ...expected, cookie: "app_session=preserved" });
    const upgraded = await new Promise<unknown>((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${(preview.address() as AddressInfo).port}/ws`, {
        headers: { ...headers, cookie, connection: "Upgrade", upgrade: "websocket" },
      });
      req.on("upgrade", (_res, socket, head) => {
        let body = head.toString();
        socket.on("data", (chunk: Buffer) => (body += chunk.toString()));
        socket.on("end", () => {
          socket.destroy();
          resolve(JSON.parse(body));
        });
        socket.on("error", reject);
      });
      req.on("error", reject);
    });
    expect(upgraded).toMatchObject(expected);
    expect(upgraded).not.toHaveProperty("cookie");
  } finally {
    vi.unstubAllEnvs();
    await ctx.db.delete(schema.sandboxes).where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});

it("never lets a shared cache store a proxied preview response", async () => {
  const { previewResponseHeaders } = await import("../src/preview-server.ts");
  const headers = previewResponseHeaders({
    "content-type": "text/javascript",
    "cache-control": "public, max-age=31536000, immutable",
    "cdn-cache-control": "max-age=600",
    "surrogate-control": "max-age=600",
    etag: '"abc"',
  });
  expect(headers).toMatchObject({
    "content-type": "text/javascript",
    "cache-control": "private, no-cache",
    "cloudflare-cdn-cache-control": "no-store",
    etag: '"abc"',
  });
  expect(headers).not.toHaveProperty("cdn-cache-control");
  expect(headers).not.toHaveProperty("surrogate-control");
});

it("returns uncached 404s for missing or deleted workspaces and keeps real demo previews", async () => {
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const deletedId = crypto.randomUUID();
  await ctx.db.insert(schema.agentWorkspaces).values({ ...workspace!, id: deletedId, slug: `deleted-${deletedId}` });
  await ctx.db.delete(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, deletedId));
  for (const id of [crypto.randomUUID(), deletedId]) {
    for (const path of ["/", "/preview-app/w/demo", "/preview-app/preview.js", "/preview-app/api/state"]) {
      const response = await request(path, undefined, { host: `${id}.preview.localhost` });
      expect(response.status).toBe(404);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.body).toContain("Preview not found");
    }
  }
  const demo = await request("/");
  expect(demo.status).toBe(200);
  expect(demo.headers["content-type"]).toContain("text/html");
});

it("revokes an owner preview as soon as its project starts deletion", async () => {
  const cookie = await trade(await link(owner));
  const [workspace] = await ctx.db
    .select()
    .from(schema.agentWorkspaces)
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: { ...(workspace!.body as object), projectDeletion: true } })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  try {
    const response = await request("/", cookie);
    expect(response.status).toBe(404);
    expect(response.headers["cache-control"]).toBe("no-store");
  } finally {
    await ctx.db
      .update(schema.agentWorkspaces)
      .set({ body: workspace!.body })
      .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  }
});

it("returns JSON for malformed preview API bodies without reflecting HTML or parser errors", async () => {
  const cookie = await trade(await link(owner));
  const response = await new Promise<{ status: number; body: string; type: string }>((resolve, reject) => {
    const req = http.request(
      `http://127.0.0.1:${(preview.address() as AddressInfo).port}/preview-app/api/data`,
      {
        method: "POST",
        headers: { host: `${ids.pawelLumen}.preview.localhost`, cookie, "content-type": "application/json" },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode!, body, type: String(res.headers["content-type"]) }));
      },
    );
    req.on("error", reject);
    req.end('<svg onload="alert(1)">');
  });
  expect(response).toEqual({
    status: 400,
    body: JSON.stringify({ error: "Invalid preview request" }),
    type: "application/json; charset=utf-8",
  });
});

it("uses a host-only preview cookie and ignores the legacy sibling-tossable name", async () => {
  const url = new URL(await link(owner));
  const response = await request(`${url.pathname}${url.search}`);
  const setCookie = String(response.headers["set-cookie"]);
  expect(setCookie).toMatch(/^__Host-veltic_pv=/);
  expect(setCookie).toContain("Secure");
  expect(setCookie).toContain("Path=/");
  expect(setCookie).not.toContain("Domain=");
  const cookie = setCookie.split(";")[0]!;
  expect((await request("/preview-app/api/state", `veltic_pv=tossed; ${cookie}`)).status).toBe(200);
  expect(JSON.parse((await request("/preview-app/api/state", "veltic_pv=tossed")).body)).toMatchObject({
    error: "This preview is private",
  });
});
