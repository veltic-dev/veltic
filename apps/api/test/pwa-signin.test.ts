import { schema } from "@veltic/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createAuth } from "../src/auth.ts";
import { phoneWebOperations, companionOperations } from "../src/authorization.ts";
import { loadConfig } from "../src/env.ts";
import { cleanupDeviceCodes } from "../src/native-signin.ts";
import { key, signIn, startApp, trpc, v1, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let browser: Session, other: Session;
let requestIp = 0;
beforeAll(async () => {
  ctx = await startApp();
  [browser, other] = await Promise.all([signIn(ctx.app, "pawel"), signIn(ctx.app, "sarah")]);
});
afterAll(() => ctx?.stop());

async function requestCode(client_id = "veltic-pwa", ip = `198.51.100.${++requestIp}`) {
  const response = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    payload: { client_id },
    remoteAddress: ip,
  });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as { device_code: string; user_code: string; expires_in: number; interval: number };
}
async function issue(client_id = "veltic-pwa") {
  const code = await requestCode(client_id);
  const verified = await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${code.user_code}`,
    headers: { cookie: browser.cookie },
  });
  expect(verified.statusCode).toBe(200);
  expect(verified.json()).toMatchObject({ clientId: client_id, client_id });
  const approved = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/approve",
    headers: { cookie: browser.cookie, origin: WEB },
    payload: { userCode: code.user_code },
  });
  expect(approved.statusCode, approved.body).toBe(200);
  const issued = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/token",
    payload: { device_code: code.device_code, client_id, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
  });
  expect(issued.statusCode, issued.body).toBe(200);
  return issued.json().access_token as string;
}
const exchange = (access_token: string, origin: string | null = WEB, extra: Record<string, string> = {}) =>
  ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/session",
    payload: { access_token },
    headers: { ...(origin === null ? {} : { origin }), ...extra },
  });
async function phone() {
  const token = await issue();
  const response = await exchange(token);
  expect(response.statusCode, response.body).toBe(200);
  const cookie = response.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return { token, cookie };
}

it("binds phone web codes to requesting IP/time, reuses limits and cleans expired codes", async () => {
  const started = Date.now();
  const code = await requestCode("veltic-pwa", "203.0.113.240");
  expect(code).toMatchObject({ expires_in: 600, interval: 5 });
  const [stored] = await ctx.db
    .select()
    .from(schema.deviceCode)
    .where(eq(schema.deviceCode.deviceCode, code.device_code));
  expect(stored).toMatchObject({ clientId: "veltic-pwa", requestedIp: "203.0.113.240" });
  expect(stored!.requestedAt!.getTime()).toBeGreaterThanOrEqual(started);
  for (let count = 1; count < 10; count++) await requestCode("veltic-pwa", "203.0.113.240");
  const limited = await ctx.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    payload: { client_id: "veltic-ios" },
    remoteAddress: "203.0.113.240",
  });
  expect(limited.statusCode).toBe(429);
  await ctx.db
    .update(schema.deviceCode)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.deviceCode.id, stored!.id));
  await cleanupDeviceCodes(ctx.db);
  expect(await ctx.db.select().from(schema.deviceCode).where(eq(schema.deviceCode.id, stored!.id))).toHaveLength(0);
});

it("uses the same RFC polling and one-use redemption rules for phone web", async () => {
  const poll = (device_code: string, client_id = "veltic-pwa") =>
    ctx.app.inject({
      method: "POST",
      url: "/api/auth/device/token",
      payload: { device_code, client_id, grant_type: "urn:ietf:params:oauth:grant-type:device_code" },
    });
  const pending = await requestCode();
  expect((await poll(pending.device_code, "veltic-ios")).json().error).toBe("invalid_grant");
  expect((await poll(pending.device_code)).json().error).toBe("authorization_pending");
  expect((await poll(pending.device_code)).json().error).toBe("slow_down");
  const denied = await requestCode();
  await ctx.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${denied.user_code}`,
    headers: { cookie: browser.cookie },
  });
  expect(
    (
      await ctx.app.inject({
        method: "POST",
        url: "/api/auth/device/deny",
        headers: { cookie: browser.cookie, origin: WEB },
        payload: { userCode: denied.user_code },
      })
    ).statusCode,
  ).toBe(200);
  expect((await poll(denied.device_code)).json().error).toBe("access_denied");
  const expired = await requestCode();
  await ctx.db
    .update(schema.deviceCode)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.deviceCode.deviceCode, expired.device_code));
  expect((await poll(expired.device_code)).json().error).toBe("expired_token");
});

it("sets a cookie for the existing pwa session without exposing credentials in body or headers", async () => {
  const token = await issue();
  const [before] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, token));
  const response = await exchange(token);
  expect(response.statusCode, response.body).toBe(200);
  expect(response.json()).toEqual({ success: true });
  expect(response.headers["cache-control"]).toBe("no-store");
  expect(response.headers["set-auth-token"]).toBeUndefined();
  expect(response.headers["access-control-expose-headers"] ?? "").not.toContain("set-auth-token");
  expect(response.headers["set-cookie"]).toEqual(expect.arrayContaining([expect.stringContaining("HttpOnly")]));
  expect(response.headers["set-cookie"]).toEqual(expect.arrayContaining([expect.stringContaining("SameSite=Lax")]));
  const signed = { token, cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join("; ") };
  const me = await trpc(ctx.app, signed, "query", "account.me", {});
  expect(me.status).toBe(200);
  expect(me.data).toMatchObject({ name: "Pawel", phoneOnly: true });
  expect((await trpc(ctx.app, browser, "query", "account.me", {})).data.phoneOnly).toBe(false);
  const sessions = await trpc(ctx.app, signed, "query", "sessions.list", {});
  expect(sessions.data).toContainEqual(expect.objectContaining({ id: before!.id, name: "This phone", current: true }));
  expect((await trpc(ctx.app, browser, "query", "sessions.list", {})).data).toContainEqual(
    expect.objectContaining({ id: before!.id, name: "Veltic phone app", current: false }),
  );
  const [after] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, token));
  expect(after!.id).toBe(before!.id);
  expect(after!.expiresAt).toEqual(before!.expiresAt);
  const identity = await ctx.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie: signed.cookie },
  });
  expect(identity.statusCode, identity.body).toBe(200);
  expect(identity.json().session.token).toBeUndefined();
  expect(identity.body).not.toContain(token);
  expect(identity.headers["set-auth-token"]).toBeUndefined();
  const ios = await issue("veltic-ios");
  const [iosSession] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, ios));
  expect(
    Math.abs(
      iosSession!.expiresAt.getTime() -
        iosSession!.createdAt.getTime() -
        (before!.expiresAt.getTime() - before!.createdAt.getTime()),
    ),
  ).toBeLessThan(2000);
});

it("uses a production Secure Host cookie with the original session expiry", async () => {
  const token = await issue();
  const config = {
    ...loadConfig({ NODE_ENV: "test" }),
    production: true,
    apiOrigin: "https://app.veltic.test",
    webOrigin: "https://app.veltic.test",
  };
  const auth = createAuth(ctx.db, config);
  const response = await auth.handler(
    new Request(`${config.apiOrigin}/api/auth/device/session`, {
      method: "POST",
      headers: { origin: config.webOrigin, "content-type": "application/json" },
      body: JSON.stringify({ access_token: token }),
    }),
  );
  expect(response.status, await response.clone().text()).toBe(200);
  const cookie = response.headers.get("set-cookie")!;
  expect(cookie).toContain("__Host-veltic.session_token=");
  expect(cookie).toContain("Secure");
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Lax");
  expect(cookie).not.toContain("Domain=");
  expect(response.headers.get("set-auth-token")).toBeNull();
});

it("requires a same-origin Origin and rejects iOS, browser, missing, expired and revoked sessions", async () => {
  const token = await issue();
  expect((await exchange(token, null)).statusCode).toBe(403);
  expect((await exchange(token, "https://attacker.invalid")).statusCode).toBe(403);
  expect((await exchange(token, WEB, { "sec-fetch-site": "cross-site" })).statusCode).toBe(403);
  for (const wrong of [await issue("veltic-ios"), decodeURIComponent(browser.token).split(".")[0]!, "missing-session"])
    expect((await exchange(wrong)).statusCode).toBe(401);
  await ctx.db
    .update(schema.session)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(schema.session.token, token));
  expect((await exchange(token)).statusCode).toBe(401);
  const revoked = await phone();
  await ctx.db.delete(schema.session).where(eq(schema.session.token, revoked.token));
  expect((await exchange(revoked.token)).statusCode).toBe(401);
  expect((await v1(ctx.app, { cookie: revoked.cookie }, "GET", "/v1/me")).status).toBe(401);
});

it("denies sensitive groups on cookie and bearer tRPC/v1, including auth device escalation", async () => {
  const session = await phone();
  const sessions = (await trpc(ctx.app, session, "query", "sessions.list", {})).data;
  const current = sessions.find((s: { current: boolean }) => s.current);
  const targets = [
    {
      name: "accessTokens.create",
      path: "/access-tokens",
      mutation: true,
      input: { name: "Escalation", scopes: ["read"], expiry: "30" },
    },
    {
      name: "settings.saveProviderKey",
      path: "/me/provider-keys/save",
      mutation: true,
      input: { provider: "anthropic", key: "sk-test-example", expectedRevision: 0 },
    },
    {
      name: "secrets.set",
      path: "/secrets/set",
      mutation: true,
      input: { scope: "personal", name: "PHONE_KEY", value: "private-value", mode: "app", hosts: [] },
    },
    { name: "observability.get", path: "/organization/observability", mutation: false, input: {} },
    { name: "settings.orgSettings", path: "/organization/settings", mutation: false, input: {} },
    { name: "hosts.createPairing", path: "/hosts/pairings", mutation: true, input: {} },
    {
      name: "sessions.revokeOthers",
      path: `/me/sessions/${current.id}/revoke-others`,
      mutation: true,
      input: { sessionId: current.id, expectedRevision: 0 },
    },
    { name: "deskDelivery.channels", path: "/desk-notifications/channels", mutation: false, input: {} },
  ];
  for (const target of targets) {
    const input = { ...target.input, ...(target.mutation ? { idempotencyKey: key() } : {}) };
    const response = await trpc(ctx.app, session, target.mutation ? "mutation" : "query", target.name, input);
    expect(response.status, target.name).toBe(401);
    expect(response.message).toBe("Open Veltic on a computer to use this.");
    const { sessionId: _id, expectedRevision: _revision, ...body } = target.input as Record<string, unknown>;
    for (const auth of [{ cookie: session.cookie }, { token: session.token }]) {
      const rest = await v1(
        ctx.app,
        auth,
        target.mutation ? "POST" : "GET",
        `/v1${target.path}`,
        target.mutation ? { body, headers: { "idempotency-key": key(), "if-match": "0" } } : {},
      );
      expect(rest.status, target.name).toBe(401);
    }
  }
  for (const path of ["/device/code", "/revoke-other-sessions"]) {
    const response = await ctx.app.inject({
      method: "POST",
      url: `/api/auth${path}`,
      headers: { cookie: session.cookie, origin: WEB },
      payload: path === "/device/code" ? { client_id: "veltic-pwa" } : {},
    });
    expect(response.statusCode, response.body).toBe(403);
  }
  expect([...phoneWebOperations]).toEqual([
    ...companionOperations,
    "account.updatePrefs",
    "hosts.list",
    "deskDelivery.preferences",
    "deskDelivery.updatePreferences",
    "deskDelivery.pushKey",
    "deskDelivery.subscribePush",
    "deskDelivery.unsubscribePush",
  ]);
});

it("limits phone preference patches to display, layout and pins on both transports", async () => {
  const session = await phone();
  const before = (await trpc(ctx.app, session, "query", "account.me", {})).data;
  for (const patch of [
    { aiConnections: { claude: { connected: true } } },
    { aiDefault: { source: "veltic", model: "other" } },
    { targetDefaults: { project: "managed" } },
    { notifications: { privatePreview: true } },
    { commands: [] },
    { futurePreference: true },
    { appearance: { theme: "light" }, aiDefault: null },
  ]) {
    const denied = await trpc(ctx.app, session, "mutation", "account.updatePrefs", {
      patch,
      expectedRevision: before.prefsRevision,
      idempotencyKey: key(),
    });
    expect(denied.status).toBe(401);
    expect(denied.message).toBe("Open Veltic on a computer to use this.");
    for (const auth of [{ cookie: session.cookie }, { token: session.token }]) {
      const rest = await v1(ctx.app, auth, "POST", "/v1/me/prefs", {
        body: { patch },
        headers: { "idempotency-key": key(), "if-match": String(before.prefsRevision) },
      });
      expect(rest.status).toBe(401);
    }
  }
  expect((await trpc(ctx.app, session, "query", "account.me", {})).data.prefs).toEqual(before.prefs);
  const patch = { appearance: { theme: "light" }, layout: { hidden: ["ask"] }, today: [] };
  const saved = await trpc(ctx.app, session, "mutation", "account.updatePrefs", {
    patch,
    expectedRevision: before.prefsRevision,
    idempotencyKey: key(),
  });
  expect(saved.status, saved.message).toBe(200);
  expect(saved.data.prefs).toMatchObject(patch);
  expect(
    (
      await v1(ctx.app, { cookie: session.cookie }, "POST", "/v1/me/prefs", {
        body: { patch: { appearance: { theme: "dark" } } },
        headers: { "idempotency-key": key(), "if-match": String(saved.data.revision) },
      })
    ).status,
  ).toBe(200);
  const desktopInput = {
    patch: { commands: [] },
    expectedRevision: saved.data.revision + 1,
    idempotencyKey: key(),
  };
  const desktop = await trpc(ctx.app, browser, "mutation", "account.updatePrefs", desktopInput);
  expect(desktop.status, desktop.message).toBe(200);
  expect((await trpc(ctx.app, session, "mutation", "account.updatePrefs", desktopInput)).status).toBe(401);
  expect(
    (
      await v1(ctx.app, { cookie: session.cookie }, "POST", "/v1/me/prefs", {
        body: { patch: desktopInput.patch },
        headers: { "idempotency-key": desktopInput.idempotencyKey, "if-match": String(desktopInput.expectedRevision) },
      })
    ).status,
  ).toBe(401);
  for (const name of ["hosts.list", "deskDelivery.preferences"])
    expect((await trpc(ctx.app, session, "query", name, {})).status).toBe(200);
});

it("allows companion reads and browser push without granting chat management or other owners' subscriptions", async () => {
  const session = await phone();
  expect((await v1(ctx.app, { cookie: session.cookie }, "GET", "/v1/companion/home")).status).toBe(200);
  expect((await trpc(ctx.app, session, "query", "deskDelivery.pushKey", {})).status).toBe(200);
  expect((await v1(ctx.app, { cookie: session.cookie }, "GET", "/v1/desk-notifications/push-key")).status).toBe(200);
  const me = (await trpc(ctx.app, session, "query", "account.me", {})).data;
  const subscribed = await trpc(ctx.app, session, "mutation", "deskDelivery.subscribePush", {
    subscription: {
      endpoint: "https://fcm.googleapis.com/pwa-platform",
      keys: { p256dh: "B".repeat(87), auth: "A".repeat(22) },
    },
    label: "Phone test",
    idempotencyKey: key(),
  });
  expect(subscribed.status, subscribed.message).toBe(200);
  const input = { channelId: subscribed.data.id, expectedRevision: subscribed.data.revision, idempotencyKey: key() };
  expect((await trpc(ctx.app, other, "mutation", "deskDelivery.unsubscribePush", input)).code).toBe("NOT_FOUND");
  expect(
    (
      await trpc(ctx.app, session, "mutation", "deskDelivery.unsubscribePush", {
        ...input,
        expectedRevision: input.expectedRevision + 1,
        idempotencyKey: key(),
      })
    ).status,
  ).toBe(412);
  expect(
    (
      await v1(
        ctx.app,
        { cookie: session.cookie },
        "POST",
        `/v1/desk-notifications/push/${input.channelId}/unsubscribe`,
        {
          body: {},
          headers: { "idempotency-key": input.idempotencyKey, "if-match": String(input.expectedRevision) },
        },
      )
    ).status,
  ).toBe(200);
  expect((await trpc(ctx.app, session, "mutation", "deskDelivery.unsubscribePush", input)).status).toBe(200);
  const [chat] = await ctx.db
    .insert(schema.notificationChannels)
    .values({
      accountId: me.accountId,
      ownerUserId: me.userId,
      kind: "telegram",
      name: "Private chat",
    })
    .returning();
  expect(
    (
      await trpc(ctx.app, session, "mutation", "deskDelivery.unsubscribePush", {
        channelId: chat!.id,
        expectedRevision: 0,
        idempotencyKey: key(),
      })
    ).code,
  ).toBe("NOT_FOUND");
});
