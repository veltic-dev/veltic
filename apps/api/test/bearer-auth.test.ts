import { afterAll, beforeAll, expect, it } from "vitest";
import { key, signIn, startApp, trpc, v1, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let browser: Session;
beforeAll(async () => {
  ctx = await startApp();
  browser = await signIn(ctx.app, "pawel");
});
afterAll(() => ctx?.stop());

async function accessToken() {
  const result = await trpc(ctx.app, browser, "mutation", "accessTokens.create", {
    name: "Bearer regression",
    scopes: ["read"],
    expiry: "30",
    idempotencyKey: key(),
  });
  expect(result.status).toBe(200);
  return result.data as { token: string; metadata: { id: string; revision: number } };
}
async function deviceSession() {
  const code = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    payload: { client_id: "veltic-ios" },
  });
  expect(code.statusCode).toBe(200);
  const { user_code, device_code } = code.json();
  const verify = await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${user_code}`,
    headers: { cookie: browser.cookie },
  });
  expect(verify.statusCode).toBe(200);
  const approve = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/approve",
    headers: { cookie: browser.cookie, origin: WEB },
    payload: { userCode: user_code },
  });
  expect(approve.statusCode).toBe(200);
  const issued = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/token",
    payload: { device_code, client_id: "veltic-ios", grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
  });
  expect(issued.statusCode).toBe(200);
  return issued.json().access_token as string;
}
const bearerTrpc = (token: string) =>
  ctx.app.inject({
    method: "GET",
    url: "/trpc/sessions.list?input=%7B%7D",
    headers: { authorization: `Bearer ${token}` },
  });
const mcp = (token: string) =>
  ctx.app.inject({
    method: "POST",
    url: "/mcp",
    headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
    payload: { jsonrpc: "2.0", id: key(), method: "tools/list" },
  });

it("accepts personal bearer tokens only on scoped /v1 and MCP operations, even with a browser cookie", async () => {
  const { token } = await accessToken();
  const caller = { token, cookie: browser.cookie };
  expect((await v1(ctx.app, caller, "GET", "/v1/projects")).status).toBe(200);
  expect((await mcp(token)).statusCode).toBe(200);
  for (const path of ["/v1/me", "/v1/me/sessions", "/v1/companion/home"])
    expect((await v1(ctx.app, caller, "GET", path)).status, path).toBe(401);
  expect((await bearerTrpc(token)).statusCode).toBe(401);
  expect(
    (
      await ctx.app.inject({
        method: "GET",
        url: "/v1/events?scope=account",
        headers: { authorization: `Bearer ${token}`, cookie: browser.cookie },
      })
    ).statusCode,
  ).toBe(401);
  const projects = (await v1(ctx.app, caller, "GET", "/v1/projects")).body;
  expect(
    (
      await v1(ctx.app, caller, "POST", `/v1/projects/${projects[0].id}/tasks`, {
        body: { title: "Read tokens cannot write", repos: [] },
        headers: { "idempotency-key": key() },
      })
    ).status,
  ).toBe(401);
});

it("accepts device-issued bearer sessions on /v1 and tRPC without access-token scope limits", async () => {
  const token = await deviceSession();
  for (const path of ["/v1/projects", "/v1/me", "/v1/me/sessions", "/v1/companion/home"])
    expect((await v1(ctx.app, { token }, "GET", path)).status, path).toBe(200);
  const sessions = await bearerTrpc(token);
  expect(sessions.statusCode).toBe(200);
  expect(sessions.json().result.data).toContainEqual(expect.objectContaining({ current: true }));
});

it("rejects revoked session and access-token bearers without falling back to a valid browser cookie", async () => {
  const token = await deviceSession();
  const personal = await accessToken();
  expect((await v1(ctx.app, { token }, "GET", "/v1/projects")).status).toBe(200);
  expect((await v1(ctx.app, { token: personal.token }, "GET", "/v1/projects")).status).toBe(200);
  const sessions = (await v1(ctx.app, { token }, "GET", "/v1/me/sessions")).body as Array<{
    id: string;
    current: boolean;
    revision: number;
  }>;
  const current = sessions.find((session) => session.current)!;
  expect(
    (
      await trpc(ctx.app, browser, "mutation", "sessions.revoke", {
        sessionId: current.id,
        expectedRevision: current.revision,
        idempotencyKey: key(),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await trpc(ctx.app, browser, "mutation", "accessTokens.revoke", {
        tokenId: personal.metadata.id,
        expectedRevision: personal.metadata.revision,
        idempotencyKey: key(),
      })
    ).status,
  ).toBe(200);
  for (const revoked of [token, personal.token]) {
    expect((await v1(ctx.app, { token: revoked, cookie: browser.cookie }, "GET", "/v1/projects")).status).toBe(401);
    expect((await bearerTrpc(revoked)).statusCode).toBe(401);
  }
  expect((await mcp(personal.token)).statusCode).toBe(401);
  expect((await v1(ctx.app, browser, "GET", "/v1/me")).status).toBe(200);
});
