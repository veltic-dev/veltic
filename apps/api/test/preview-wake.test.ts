import { lastVisits, startLiveRunner, stopIfIdle } from "@veltic/agents";
import { schema } from "@veltic/db";
import { SandboxCapacityError, type SandboxDriver } from "@veltic/sandbox";
import type { WorkspaceBody } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { liveSecret } from "../src/live.ts";
import { startPreviewServer } from "../src/preview-server.ts";
import { forgetShareChecks } from "../src/preview-share-checks.ts";
import { loadIds } from "./fixtures/index.ts";
import { key, signIn, startApp, trpc, type Session } from "./helpers.ts";

/* Live app links keep a workspace alive and wake it after an idle stop (IMPLEMENTATION_PLAN.md
   section 9). Visitors' page loads count as activity only through active links that keep the
   app running; a valid link whose owner allows it starts compute an idle stop turned off,
   through the ordinary start and its limits, once for concurrent visitors, with a cooldown and
   per-address limits, never for an owner's stop, a failure, HEAD or an app's own requests. The
   sandbox is a local fake that echoes what agentd would receive. */
let ctx: Awaited<ReturnType<typeof startApp>>;
let ids: Awaited<ReturnType<typeof loadIds>>;
let owner: Session;
let member: Session;
let preview: http.Server;
let upstream: http.Server;
let original: typeof schema.agentWorkspaces.$inferSelect;
let listening = true;
const WEB_PORT = 5173;
const servers: http.Server[] = [];
const sockets = new Set<import("node:net").Socket>();
const track = (server: http.Server) => {
  servers.push(server);
  return server.on("connection", (socket) => sockets.add(socket));
};

beforeAll(async () => {
  ctx = await startApp();
  owner = await signIn(ctx.app, "pawel");
  member = await signIn(ctx.app, "sarah");
  ids = await loadIds(ctx.app, owner, member);
  preview = await previewServer();
  upstream = http.createServer((req, res) => {
    if (!listening) {
      res.writeHead(502, { "content-type": "text/plain" });
      return res.end(`Nothing is listening on port ${req.headers["x-veltic-port"]} yet.`);
    }
    res.end(JSON.stringify({ path: req.url, port: req.headers["x-veltic-port"] }));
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
    externalId: "fake-wake",
    url: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    headers: {},
    state: "running",
  });
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await ctx?.stop();
});

async function previewServer(options: Parameters<typeof startPreviewServer>[4] = {}) {
  const server = track(startPreviewServer(ctx.db, liveSecret(), 0, "127.0.0.1", options));
  await once(server, "listening");
  return server;
}

/* The workspace as a live agent leaves it: a running frontend on WEB_PORT, or the same after an
   idle stop (compute off, apps stopped, marked as an idle stop). */
async function setWorkspace(state: "running" | "idle-stopped", live: Record<string, unknown> = {}) {
  const body = original.body as WorkspaceBody;
  const running = state === "running";
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: running ? "done" : "stopped",
      body: {
        ...body,
        engine: "live",
        idle: "15",
        usage: { model: 0, compute: 0, limit: 10 },
        terminals: [
          { id: "agent", name: "Agent", repo: "lumen-web", status: running ? "done" : "stopped", lines: [] },
          {
            id: "app-site",
            name: "site",
            repo: "lumen-web",
            command: "pnpm dev",
            status: running ? "running" : "stopped",
            port: WEB_PORT,
            service: "web",
            lines: [],
          },
        ],
        live: {
          turn: "idle",
          steps: 0,
          processes: [{ name: "site", repo: "lumen-web", command: "pnpm dev", port: WEB_PORT, service: "web" }],
          ...(running ? {} : { idleStopped: new Date().toISOString() }),
          ...live,
        },
      } as unknown as WorkspaceBody,
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db
    .update(schema.sandboxes)
    .set({ state: running ? "running" : "stopped" })
    .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
}
const workspace = async () =>
  (await ctx.db.select().from(schema.agentWorkspaces).where(eq(schema.agentWorkspaces.id, ids.pawelLumen)))[0]!;
const wakeEvents = async (flag: "wokenByVisit" | "wakeRefused") =>
  (
    await ctx.db
      .select({ text: schema.agentEvents.text })
      .from(schema.agentEvents)
      .where(
        and(eq(schema.agentEvents.workspaceId, ids.pawelLumen), sql`${schema.agentEvents.data}->>${flag} = 'true'`),
      )
  ).map((e) => e.text);
const admissions = async () =>
  (
    await ctx.db
      .select()
      .from(schema.workspaceAdmissions)
      .where(eq(schema.workspaceAdmissions.accountId, original.accountId))
  ).length;

beforeEach(async () => {
  listening = true;
  await ctx.db.delete(schema.previewGrants).where(eq(schema.previewGrants.workspaceId, ids.pawelLumen));
  await ctx.db.delete(schema.agentEvents).where(eq(schema.agentEvents.workspaceId, ids.pawelLumen));
  await setWorkspace("running");
});

const PAGE = { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" };
function request(
  path: string,
  cookie?: string,
  headers: Record<string, string> = {},
  method = "GET",
  server = preview,
) {
  return new Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
      { method, headers: { host: `${ids.pawelLumen}.preview.localhost`, ...(cookie ? { cookie } : {}), ...headers } },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function share(audience: "project" | "public", options: { keepAlive?: boolean; wakeOnVisit?: boolean } = {}) {
  const created = await trpc(ctx.app, owner, "mutation", "agents.shareApp", {
    workspaceId: ids.pawelLumen,
    audience,
    hours: 24,
    mode: "live",
    ...options,
    idempotencyKey: key(),
  });
  expect(created.status, created.message).toBe(200);
  return created.data as { id: string; link: string; keepAlive: boolean; wakeOnVisit: boolean };
}
async function pass(link: string, session?: Session) {
  const bounced = await ctx.app.inject({
    method: "GET",
    url: link,
    headers: session ? { cookie: session.cookie } : {},
  });
  const target = new URL(String(bounced.headers.location));
  const entered = await request(`${target.pathname}${target.search}`);
  expect(entered.status, entered.body).toBe(302);
  return [entered.headers["set-cookie"] ?? []].flat()[0]!.split(";")[0]!;
}
/* What the runner does after a start: compute up, apps running again. */
async function runnerStarted() {
  const row = await workspace();
  const body = row.body as WorkspaceBody;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      status: "done",
      body: {
        ...body,
        terminals: body.terminals.map((t) => ({ ...t, status: t.id === "agent" ? "done" : "running" })),
        live: { ...body.live!, idleStopped: undefined },
      } as WorkspaceBody,
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  await ctx.db
    .update(schema.sandboxes)
    .set({ state: "running" })
    .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
}

it("gives project links wake on by default and public links off, and lets the owner change both", async () => {
  const project = await share("project");
  expect(project).toMatchObject({ keepAlive: true, wakeOnVisit: true });
  await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", { grantId: project.id, idempotencyKey: key() });
  const pub = await share("public");
  expect(pub).toMatchObject({ keepAlive: true, wakeOnVisit: false });
  const changed = await trpc(ctx.app, owner, "mutation", "agents.setAppLinkOptions", {
    grantId: pub.id,
    keepAlive: false,
    wakeOnVisit: true,
    idempotencyKey: key(),
  });
  expect(changed.data).toMatchObject({ keepAlive: false, wakeOnVisit: true });
  /* Only the owner, and only while the link is active. */
  const theirs = await trpc(ctx.app, member, "mutation", "agents.setAppLinkOptions", {
    grantId: pub.id,
    wakeOnVisit: false,
    idempotencyKey: key(),
  });
  expect(theirs.status).toBe(404);
  await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", { grantId: pub.id, idempotencyKey: key() });
  const revoked = await trpc(ctx.app, owner, "mutation", "agents.setAppLinkOptions", {
    grantId: pub.id,
    keepAlive: true,
    idempotencyKey: key(),
  });
  expect(revoked.status).toBe(400);
});

it("counts visitors' page loads as activity only through active links that keep the app running", async () => {
  const link = await share("public");
  const cookie = await pass(link.link);
  expect((await request("/", cookie, PAGE)).status).toBe(200);
  await expect.poll(async () => (await lastVisits(ctx.db, [ids.pawelLumen])).get(ids.pawelLumen)).toBeTruthy();
  /* The idle clock: the agent's last event and the owner's last use are long past. */
  const longAgo = new Date(Date.now() - 60 * 60_000);
  await ctx.db
    .update(schema.sandboxes)
    .set({ activeAt: longAgo })
    .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ updatedAt: longAgo })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  const runner = { db: ctx.db, driver: { name: "docker" } as SandboxDriver };
  await stopIfIdle(runner, await workspace());
  expect((await workspace()).status).toBe("done");
  /* A link that doesn't keep the app running, a revoked one and an expired one never count. */
  for (const change of [
    { keepAlive: false },
    { revokedAt: new Date() },
    { expiresAt: new Date(Date.now() - 1000) },
  ] as const) {
    await ctx.db.update(schema.previewGrants).set(change).where(eq(schema.previewGrants.id, link.id));
    expect((await lastVisits(ctx.db, [ids.pawelLumen])).has(ids.pawelLumen)).toBe(false);
    await ctx.db
      .update(schema.previewGrants)
      .set({ keepAlive: true, revokedAt: null, expiresAt: new Date(Date.now() + 3_600_000) })
      .where(eq(schema.previewGrants.id, link.id));
  }
  await ctx.db
    .update(schema.previewGrants)
    .set({ lastOpenedAt: new Date(Date.now() - 60 * 60_000) })
    .where(eq(schema.previewGrants.id, link.id));
  await stopIfIdle(runner, await workspace());
  const stopped = await workspace();
  expect(stopped.status).toBe("stopped");
  expect((stopped.body as WorkspaceBody).live?.idleStopped).toBeTruthy();
});

it("wakes an idle-stopped workspace once for concurrent visitors, then serves the app on its pinned port", async () => {
  const link = await share("project");
  const cookie = await pass(link.link, member);
  await setWorkspace("idle-stopped");
  forgetShareChecks(link.id);
  const before = await admissions();
  const pages = await Promise.all(Array.from({ length: 6 }, () => request("/", cookie, PAGE)));
  for (const page of pages) {
    expect(page.status).toBe(503);
    expect(page.body).toContain("Starting this app");
    expect(page.body).toContain("can take a minute or two");
    expect(page.headers.refresh).toBe("3");
  }
  const row = await workspace();
  expect(row.status).toBe("starting");
  expect((row.body as WorkspaceBody).live?.wake).toMatchObject({ grantId: link.id, audience: "project" });
  expect(await wakeEvents("wokenByVisit")).toHaveLength(1);
  expect(await admissions()).toBe(before + 1);
  /* A pending start never looks successful, even to a fresh API process. */
  const restarted = await previewServer();
  const pending = await request("/", cookie, PAGE, "GET", restarted);
  expect(pending.body).toContain("Starting this app");
  expect(await wakeEvents("wokenByVisit")).toHaveLength(1);
  /* The runner has compute back but hasn't re-sent brokered secrets or restarted apps yet: the
     workspace is still starting, so nothing is proxied. */
  await ctx.db
    .update(schema.sandboxes)
    .set({ state: "running" })
    .where(eq(schema.sandboxes.workspaceId, ids.pawelLumen));
  forgetShareChecks(link.id);
  const resuming = await request("/dashboard", cookie, PAGE);
  expect(resuming.body).toContain("Starting this app");
  expect(resuming.body).not.toContain("/dashboard");
  /* Compute is up but the app isn't listening yet: page loads keep the starting page. */
  await runnerStarted();
  forgetShareChecks(link.id);
  listening = false;
  expect((await request("/", cookie, PAGE)).body).toContain("Starting this app");
  expect((await request("/api/data", cookie)).status).toBe(502);
  listening = true;
  const app = await request("/dashboard", cookie, PAGE);
  expect(app.status).toBe(200);
  expect(JSON.parse(app.body)).toEqual({ path: "/dashboard", port: String(WEB_PORT) });
});

it("never wakes for an owner's stop, a failed start, a link without the setting, HEAD or an app's requests", async () => {
  const link = await share("public");
  const cookie = await pass(link.link);
  /* Public links don't wake unless the owner says so. */
  await setWorkspace("idle-stopped");
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("This app is offline");
  await trpc(ctx.app, owner, "mutation", "agents.setAppLinkOptions", {
    grantId: link.id,
    wakeOnVisit: true,
    idempotencyKey: key(),
  });
  forgetShareChecks(link.id);
  for (const [method, headers] of [
    ["HEAD", PAGE],
    ["GET", { "sec-fetch-dest": "empty" }],
    ["GET", { "sec-fetch-dest": "script" }],
    ["GET", {}],
  ] as const) {
    expect((await request("/", cookie, headers, method)).status).toBe(503);
    expect((await workspace()).status).toBe("stopped");
  }
  /* A failed start (an error is recorded) is not an idle stop. */
  await setWorkspace("idle-stopped", { error: "The sandbox image is missing" });
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("This app is offline");
  expect((await workspace()).status).toBe("stopped");
  /* The owner's own stop wins over an earlier idle stop. */
  await setWorkspace("running", { idleStopped: new Date().toISOString() });
  const stopped = await trpc(ctx.app, owner, "mutation", "agents.stop", {
    workspaceId: ids.pawelLumen,
    expectedRevision: (await workspace()).revision,
    idempotencyKey: key(),
  });
  expect(stopped.status, stopped.message).toBe(200);
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: sql`jsonb_set(${schema.agentWorkspaces.body}, '{live,stopPending}', 'false')` })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("This app is offline");
  expect((await workspace()).status).toBe("stopped");
  expect(await wakeEvents("wokenByVisit")).toHaveLength(0);
  /* A revoked link reaches nothing at all. */
  await setWorkspace("idle-stopped");
  await trpc(ctx.app, owner, "mutation", "agents.revokeAppLink", { grantId: link.id, idempotencyKey: key() });
  const revoked = await request("/", cookie, PAGE);
  expect(revoked.status).toBe(404);
  expect(revoked.body).not.toContain("Starting");
  expect((await workspace()).status).toBe("stopped");
});

it("refuses honestly when limits block the start, tells the owner once, and cools down", async () => {
  const link = await share("project");
  const cookie = await pass(link.link, member);
  await setWorkspace("idle-stopped");
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: sql`jsonb_set(${schema.agentWorkspaces.body}, '{usage}', '{"model": 10, "compute": 0, "limit": 10}')`,
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  forgetShareChecks(link.id);
  const refused = await request("/", cookie, PAGE);
  expect(refused.status).toBe(503);
  expect(refused.body).toContain("This app can&#39;t start right now");
  expect(refused.body).not.toMatch(/limit|memory|\$/i);
  expect((await workspace()).status).toBe("stopped");
  expect(await wakeEvents("wakeRefused")).toEqual([
    expect.stringContaining("couldn't start: The spending limit has been reached"),
  ]);
  /* Within the cooldown nothing is tried again, even once the limit is raised. */
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({ body: sql`jsonb_set(${schema.agentWorkspaces.body}, '{usage}', '{"model": 0, "compute": 0, "limit": 10}')` })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("This app can&#39;t start right now");
  expect(await wakeEvents("wakeRefused")).toHaveLength(1);
  expect((await workspace()).status).toBe("stopped");
  /* The organization's running-workspace cap applies to wakes too. */
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, original.accountId));
  const settings = account!.settings as { compute?: { limits?: Record<string, number> } };
  await ctx.db
    .update(schema.accounts)
    .set({ settings: { ...settings, compute: { ...settings.compute, limits: { runningPerMember: 1 } } } })
    .where(eq(schema.accounts.id, original.accountId));
  try {
    await setWorkspace("idle-stopped", {
      wake: { at: Date.now() - 11 * 60_000, grantId: link.id, audience: "project", result: "refused" },
    });
    forgetShareChecks(link.id);
    expect((await request("/", cookie, PAGE)).body).toContain("This app can&#39;t start right now");
    expect(await wakeEvents("wakeRefused")).toEqual([
      expect.anything(),
      expect.stringContaining("running workspace limit is reached"),
    ]);
    expect((await workspace()).status).toBe("stopped");
  } finally {
    await ctx.db.update(schema.accounts).set({ settings }).where(eq(schema.accounts.id, original.accountId));
  }
});

it("lets the runner's capacity refusal reach the visitor and the owner's capacity notice", async () => {
  const link = await share("project");
  const cookie = await pass(link.link, member);
  await setWorkspace("idle-stopped");
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("Starting this app");
  const runner: SandboxDriver = {
    name: "runner",
    create: async () => {
      throw new Error("not used");
    },
    start: async () => {
      throw new SandboxCapacityError("This server doesn't have enough free memory to start another workspace");
    },
    stop: async () => undefined,
    destroy: async () => undefined,
    status: async () => "stopped",
  };
  const live = startLiveRunner(ctx.db, {
    driver: runner,
    secret: "wake-test",
    gatewayUrl: "http://127.0.0.1:1",
    intervalMs: 50,
    log: () => undefined,
  });
  try {
    await expect.poll(async () => (await workspace()).status, { timeout: 10_000 }).toBe("stopped");
  } finally {
    await live.stop();
  }
  const body = (await workspace()).body as WorkspaceBody;
  expect(body.live?.capacity).toBeTruthy();
  expect(body.live?.wake?.result).toBe("refused");
  const notes = await wakeEvents("wokenByVisit");
  expect(notes.at(-1)).toContain(
    "Someone opened your app link, so Veltic tried to start this workspace. Couldn't start",
  );
  forgetShareChecks(link.id);
  const page = await request("/", cookie, PAGE);
  expect(page.body).toContain("This app can&#39;t start right now");
  expect(page.body).not.toContain("memory");
});

it("keeps a woken link on the port it was shared on", async () => {
  const link = await share("project");
  const cookie = await pass(link.link, member);
  await setWorkspace("idle-stopped");
  forgetShareChecks(link.id);
  expect((await request("/", cookie, PAGE)).body).toContain("Starting this app");
  await runnerStarted();
  const row = await workspace();
  const body = row.body as WorkspaceBody;
  await ctx.db
    .update(schema.agentWorkspaces)
    .set({
      body: {
        ...body,
        terminals: body.terminals.map((t) => (t.id === "app-site" ? { ...t, port: 9222 } : t)),
        live: { ...body.live!, processes: body.live!.processes!.map((p) => ({ ...p, port: 9222 })) },
      } as WorkspaceBody,
    })
    .where(eq(schema.agentWorkspaces.id, ids.pawelLumen));
  forgetShareChecks(link.id);
  const moved = await request("/", cookie, PAGE);
  expect(moved.status).toBe(404);
  expect(moved.body).toContain("This app link has ended");
});

it("limits wakes per client address behind a trusted proxy", async () => {
  const previous = process.env.API_TRUSTED_PROXIES;
  process.env.API_TRUSTED_PROXIES = "127.0.0.1/32";
  const limited = await previewServer();
  if (previous === undefined) delete process.env.API_TRUSTED_PROXIES;
  else process.env.API_TRUSTED_PROXIES = previous;
  const link = await share("public", { wakeOnVisit: true });
  const cookie = await pass(link.link);
  const from = (address: string) => ({ ...PAGE, "x-forwarded-for": address });
  for (let i = 0; i < 6; i++) {
    await setWorkspace("idle-stopped");
    forgetShareChecks(link.id);
    expect((await request("/", cookie, from("203.0.113.7"), "GET", limited)).body).toContain("Starting this app");
  }
  await setWorkspace("idle-stopped");
  forgetShareChecks(link.id);
  expect((await request("/", cookie, from("203.0.113.7"), "GET", limited)).body).toContain(
    "This app can&#39;t start right now",
  );
  expect((await workspace()).status).toBe("stopped");
  expect((await request("/", cookie, from("198.51.100.4"), "GET", limited)).body).toContain("Starting this app");
});
