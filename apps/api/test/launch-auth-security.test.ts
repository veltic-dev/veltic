import { schema } from "@veltic/db";
import { VelticError, type EventInput } from "@veltic/shared";
import { fastifyTRPCPlugin } from "@trpc/server/adapters/fastify";
import { eq } from "drizzle-orm";
import Fastify from "fastify";
import { createHmac, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WebSocket } from "ws";
import { buildApp } from "../src/app.ts";
import { registerGateway } from "../src/live.ts";
import { loadConfig } from "../src/env.ts";
import { toTRPCError } from "../src/errors.ts";
import { reservePasswordAttempt } from "../src/password-backoff.ts";
import { t } from "../src/procedures.ts";
import { redactRequestUrl } from "../src/raw-clients.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let ids: Awaited<ReturnType<typeof loadIds>>;
let browser: Session;
let origin: string;
let futureCalls = 0;
const phones = new Map<string, Session>();
beforeAll(async () => {
  ctx = await startApp();
  ctx.app.post("/future/privileged", () => ({ calls: ++futureCalls }));
  ctx.app.post("/v1/future/privileged", () => ({ calls: ++futureCalls }));
  registerGateway(ctx.app, ctx.db, "launch-security-gateway-fixture");
  browser = await signIn(ctx.app, "pawel");
  ids = await loadIds(ctx.app, browser, await signIn(ctx.app, "sarah"));
  for (const clientId of ["veltic-ios", "veltic-pwa"]) {
    const signed = await signIn(ctx.app, "pawel");
    const raw = decodeURIComponent(signed.token).split(".")[0]!;
    await ctx.db.update(schema.session).set({ clientId }).where(eq(schema.session.token, raw));
    phones.set(clientId, { cookie: signed.cookie, token: raw });
  }
  origin = await ctx.app.listen({ host: "127.0.0.1", port: 0 });
});
afterAll(() => ctx?.stop());

it.each(["veltic-ios", "veltic-pwa"])(
  "denies %s on every browser-only raw route with cookie and bearer credentials",
  async (clientId) => {
    const session = phones.get(clientId)!;
    const me = (await trpc(ctx.app, browser, "query", "account.me", {})).data;
    const routes = [
      ["GET", `/git/${ids.ferrymanRepo}.git/info/refs?service=git-upload-pack`],
      ["POST", `/git/${ids.ferrymanRepo}.git/git-upload-pack`],
      ["POST", `/git/${ids.ferrymanRepo}.git/git-receive-pack`],
      ["GET", "/github/manifest/callback?code=attack&state=attack"],
      ["GET", "/github/setup?state=attack"],
      ["GET", "/github/callback?state=attack"],
      ["POST", "/github/webhook"],
      ["POST", "/api/invitations/select-account"],
      ["POST", "/api/invitations/preview"],
      ["POST", "/api/invitations/accept"],
      ["GET", "/api/invitations/accept?token=attack"],
      ["GET", "/api/dev/outbox"],
      ["GET", "/preview-app/s/attack"],
      ["GET", "/integrations/mcp/github"],
      ["POST", "/integrations/mcp/github"],
      ["POST", `/hooks/github/${randomUUID()}`],
      ["POST", "/integrations/sentry/attack"],
      ["POST", "/mcp"],
      ["GET", "/hosts/connect"],
      ["POST", "/host/v1/enroll"],
      ["GET", "/internal/preview-tls/ask?domain=unknown.example"],
      ["POST", "/future/privileged"],
      ["POST", "/v1/future/privileged"],
      ["GET", "/v1/openapi.json"],
      ["POST", "/gateway/openai/v1/chat/completions"],
      ["POST", "/v1/auth/passwordless/request"],
      ["POST", "/v1/auth/passwordless/verify"],
    ] as const;
    for (const credentials of [{ cookie: session.cookie }, { authorization: `Bearer ${session.token}` }]) {
      for (const [method, url] of routes) {
        const response = await ctx.app.inject({
          method,
          url,
          headers: credentials,
          ...(method === "POST" ? { payload: {} } : {}),
        });
        expect(response.statusCode, `${clientId} ${method} ${url}`).toBe(401);
      }
      for (const path of [
        "/change-password",
        "/set-password",
        "/reset-password",
        "/passwordless/request",
        "/passwordless/verify",
        "/device/code",
        "/device/approve",
        "/device/deny",
        "/revoke-other-sessions",
      ]) {
        const response = await ctx.app.inject({
          method: "POST",
          url: `/api/auth${path}`,
          headers: { ...credentials, origin: WEB },
          payload: {},
        });
        expect(response.statusCode, path).toBe(403);
      }
      expect(
        (await ctx.app.inject({ method: "GET", url: "/api/auth/get-session", headers: credentials })).statusCode,
      ).toBe(200);
      expect(
        (await ctx.app.inject({ method: "POST", url: "/ask/chat", headers: credentials, payload: {} })).statusCode,
      ).toBe(400);
      expect(
        (await ctx.app.inject({ method: "GET", url: `/preview-app/w/${ids.pawelLumen}`, headers: credentials }))
          .statusCode,
      ).toBe(302);
    }
    expect(futureCalls).toBe(0);
    expect((await trpc(ctx.app, session, "query", "account.me", {})).data.accountId).toBe(me.accountId);
  },
);

async function websocket(session: Session, input: EventInput) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const socket = new WebSocket(`${origin.replace("http", "ws")}/trpc`, {
      headers: { authorization: `Bearer ${session.token}`, origin: WEB },
    });
    const timeout = setTimeout(() => {
      socket.terminate();
      reject(new Error("Subscription did not answer"));
    }, 5000);
    socket.on("open", () =>
      socket.send(JSON.stringify({ id: 1, method: "subscription", params: { path: "realtime.events", input } })),
    );
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      if (!message.error && message.result?.type !== "data") return;
      clearTimeout(timeout);
      socket.close();
      resolve(message);
    });
    socket.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

it.each(["veltic-ios", "veltic-pwa"])(
  "bounds %s SSE and WS to companion scopes with membership and owner checks",
  async (clientId) => {
    const session = phones.get(clientId)!;
    for (const input of [
      { scope: "account" },
      { scope: "project", projectId: ids.lumen },
      { scope: "workspace", workspaceId: ids.pawelLumen },
    ] as EventInput[]) {
      const response = await fetch(`${origin}/v1/events?${new URLSearchParams(input as Record<string, string>)}`, {
        headers: { authorization: `Bearer ${session.token}` },
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(200);
      await response.body?.cancel();
      expect(await websocket(session, input)).toHaveProperty("result.data.data.topic", "ready");
    }
    for (const input of [
      { scope: "workspace", workspaceId: ids.sarahLumen },
      { scope: "project", projectId: randomUUID() },
      { scope: "workspace", workspaceId: ids.pawelLumen, grantId: randomUUID() },
    ] as EventInput[]) {
      const response = await fetch(`${origin}/v1/events?${new URLSearchParams(input as Record<string, string>)}`, {
        headers: { authorization: `Bearer ${session.token}` },
        signal: AbortSignal.timeout(5000),
      });
      expect(response.status).toBe(input.grantId ? 401 : 404);
      expect(await websocket(session, input)).toHaveProperty("error");
    }
  },
);

it("rejects safelisted tRPC forms before a mutation runs and limits non-image bodies", async () => {
  for (const type of ["multipart/form-data; boundary=test", "application/x-www-form-urlencoded", "text/plain"]) {
    const response = await ctx.app.inject({
      method: "POST",
      url: "/trpc/agents.pause",
      headers: { cookie: browser.cookie, "content-type": type },
      payload: "untrusted form",
    });
    expect(response.statusCode).toBe(415);
  }
  for (const url of ["/api/auth/sign-in/email", "/trpc/account.me", "/trpc/agents.pause"]) {
    const response = await ctx.app.inject({
      method: "POST",
      url,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ value: "a".repeat(1024 * 1024) }),
    });
    expect(response.statusCode, url).toBe(413);
  }
});

it("redacts invitation, preview-share, device and sign-in credentials in actual request logs", async () => {
  const records: string[] = [];
  const app = await buildApp({
    db: ctx.db,
    config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }),
    logger: {
      stream: new Writable({
        write(chunk, _encoding, done) {
          records.push(String(chunk));
          done();
        },
      }),
    },
  });
  const secrets = [
    "invitation-private",
    "share-private",
    "device-private",
    "signin-private",
    "ticket-private",
    "github-private",
  ];
  const urls = [
    `/api/invitations/accept?token=${secrets[0]}`,
    `/preview-app/s/${secrets[1]}`,
    `/api/auth/device?user_code=${secrets[2]}`,
    `/api/auth/passwordless/verify?token=${secrets[3]}`,
    `/preview-app/w/${ids.pawelLumen}?__vt=${secrets[4]}`,
    `/github/setup?state=${secrets[5]}`,
  ];
  try {
    for (const url of urls) await app.inject(url);
  } finally {
    await app.close();
  }
  expect(records.join("\n")).toContain("incoming request");
  for (const secret of secrets) expect(records.join("\n")).not.toContain(secret);
  expect(redactRequestUrl("/integrations/sentry/sentry-private?token=another-private")).not.toContain("private");
  expect(redactRequestUrl("http://")).toBe("[invalid request URL]");
});

it("hides internal tRPC exception messages and stacks while preserving domain errors", async () => {
  const app = Fastify();
  await app.register(fastifyTRPCPlugin, {
    prefix: "/trpc",
    trpcOptions: {
      router: t.router({
        explode: t.procedure.query(() => {
          throw new Error("postgres://internal-db/table_constraint_secret");
        }),
        missing: t.procedure.query(() => {
          throw toTRPCError(new VelticError("NOT_FOUND", "Task not found."));
        }),
      }),
      createContext: async () => ({ db: ctx.db, auth: null }),
    },
  });
  try {
    const failure = await app.inject("/trpc/explode");
    expect(failure.statusCode).toBe(500);
    expect(failure.json().error.message).toBe("Something went wrong.");
    expect(failure.body).not.toContain("internal-db");
    expect(failure.json().error.data.stack).toBeUndefined();
    expect((await app.inject("/trpc/missing")).json().error.message).toBe("Task not found.");
  } finally {
    await app.close();
  }
});

it("backs off passwords across rotating IPs without extending the deadline on rejected attempts", async () => {
  const config = loadConfig({
    NODE_ENV: "test",
    WEB_ORIGIN: WEB,
    API_ORIGIN: WEB,
    VELTIC_DEV_PASSWORDS: "0",
    VELTIC_PASSWORD_SIGNIN: "on",
  });
  const app = await buildApp({ db: ctx.db, config });
  const email = "pawel@example.com";
  const accountKey = createHmac("sha256", config.authSecret).update(`password:email:${email}`).digest("hex");
  const attempt = (ip: number, address = email, password = "wrong-password") =>
    app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: `192.0.2.${ip}`,
      headers: { origin: WEB },
      payload: { email: address, password },
    });
  try {
    for (let index = 1; index <= 3; index++) expect((await attempt(index)).statusCode).toBe(401);
    const [before] = await ctx.db
      .select()
      .from(schema.signinRateLimits)
      .where(eq(schema.signinRateLimits.key, accountKey));
    expect(before!.count).toBe(3);
    for (let index = 4; index < 12; index++) expect((await attempt(index, " PAWEL@EXAMPLE.COM ")).statusCode).toBe(429);
    const [after] = await ctx.db
      .select()
      .from(schema.signinRateLimits)
      .where(eq(schema.signinRateLimits.key, accountKey));
    expect(after).toEqual(before);
    await ctx.db
      .update(schema.signinRateLimits)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.signinRateLimits.key, accountKey));
    expect((await attempt(12)).statusCode).toBe(401);
    const [doubled] = await ctx.db
      .select()
      .from(schema.signinRateLimits)
      .where(eq(schema.signinRateLimits.key, accountKey));
    expect(doubled!.count).toBe(4);
    expect(doubled!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 1000);
    await ctx.db
      .update(schema.signinRateLimits)
      .set({ expiresAt: new Date(Date.now() - 16 * 60_000) })
      .where(eq(schema.signinRateLimits.key, accountKey));
    expect((await attempt(13, email, "veltic-dev-password")).statusCode).toBe(200);
    expect(
      await ctx.db.select().from(schema.signinRateLimits).where(eq(schema.signinRateLimits.key, accountKey)),
    ).toHaveLength(0);
    expect((await attempt(14)).statusCode).toBe(401);
    const start = new Date(Date.now() + 60_000);
    for (const offset of [0, 1, 2])
      expect(
        await reservePasswordAttempt(
          ctx.db,
          config.authSecret,
          "unknown@example.com",
          new Date(start.getTime() + offset),
        ),
      ).toBe(true);
    expect(
      await reservePasswordAttempt(ctx.db, config.authSecret, "unknown@example.com", new Date(start.getTime() + 3)),
    ).toBe(false);
  } finally {
    await app.close();
  }
});

it("caps daily code guesses across short windows while retaining unguessable email links", async () => {
  const email = "daily-limit@example.com";
  const config = loadConfig({ NODE_ENV: "test" });
  await ctx.app.inject({
    method: "POST",
    url: "/api/auth/passwordless/request",
    headers: { origin: WEB },
    payload: { email, idempotencyKey: key() },
  });
  const [message] = await ctx.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.to, email));
  const code = message!.text.match(/enter code (\d{6})/)![1]!;
  const token = new URL(message!.text.split("\n")[1]!).hash.slice(7);
  const dailyKey = createHmac("sha256", config.authSecret).update(`verify:email-day:${email}`).digest("hex");
  await ctx.db
    .insert(schema.signinRateLimits)
    .values({ key: dailyKey, count: 20, expiresAt: new Date(Date.now() + 24 * 60 * 60_000) });
  expect(
    (
      await ctx.app.inject({
        method: "POST",
        url: "/api/auth/passwordless/verify",
        headers: { origin: WEB },
        payload: { email, code },
      })
    ).statusCode,
  ).toBe(401);
  expect(
    (
      await ctx.app.inject({
        method: "POST",
        url: "/api/auth/passwordless/verify",
        headers: { origin: WEB },
        payload: { token },
      })
    ).statusCode,
  ).toBe(200);
});
