import { schema } from "@veltic/db";
import { instancePassword } from "@veltic/shared";
import { verifyPassword } from "better-auth/crypto";
import { createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { setMemberPassword } from "../src/passwords.ts";
import { bootstrapOwner } from "../src/admin-owner.ts";
import { cloneDatabase } from "./database.ts";
import { key, trpc, WEB, type Session } from "./helpers.ts";

let database: Awaited<ReturnType<typeof cloneDatabase>>;
let app: Awaited<ReturnType<typeof buildApp>>;
let code: string;
const config = () =>
  loadConfig({
    NODE_ENV: "test",
    API_ORIGIN: WEB,
    WEB_ORIGIN: WEB,
    VELTIC_SETUP: "on",
    VELTIC_DEV_PASSWORDS: "0",
    VELTIC_PASSWORD_SIGNIN: "on",
  });
const owner = {
  name: "Alex",
  email: "alex@example.com",
  password: "a-long-unique-owner-password",
  organization: "Example",
};
const boot = async () => {
  app = await buildApp({
    db: database.db,
    config: config(),
    setupLog: (message) => {
      code = message.match(/([A-Z2-9]{4}-[A-Z2-9]{4})$/)![1]!;
    },
  });
};
const claim = () => trpc(app, null, "mutation", "setup.claim", { ...owner, code });
async function login(password = owner.password): Promise<Session> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-in/email",
    headers: { origin: WEB },
    payload: { email: owner.email, password },
  });
  expect(response.statusCode, response.body).toBe(200);
  return {
    cookie: response.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
    token: response.json().token,
  };
}
beforeAll(async () => {
  database = await cloneDatabase();
});
beforeEach(async () => {
  await app?.close();
  await database.db.execute(sql`truncate table instance_settings, accounts, "user" cascade`);
  await database.db.delete(schema.signinRateLimits);
  await boot();
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
});

async function organizationDefaultModel() {
  const [account] = await database.db.select().from(schema.accounts);
  return (account?.settings as { defaults?: { model?: string } } | undefined)?.defaults?.model;
}
describe("first-run setup", () => {
  it("blocks all product transports before the owner exists and leaves health and setup metadata available", async () => {
    for (const url of ["/", "/sign-in", "/device", "/v1/openapi.json", "/api/auth/get-session", "/trpc/account.me"])
      expect(await app.inject({ method: "GET", url })).toMatchObject({
        statusCode: 307,
        headers: { location: "/setup" },
      });
    expect((await app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/health/ready" })).statusCode).toBe(200);
    expect((await trpc(app, null, "query", "setup.status", {})).data).toEqual({
      required: true,
      step: "owner",
      passwordSignin: true,
    });
    const [stored] = await database.db.select().from(schema.instanceSettings);
    expect(stored!.setupCodeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored!.setupCodeHash).not.toContain(code.replaceAll("-", ""));
  });

  it("rotates the code at every unclaimed boot and rejects old codes", async () => {
    const old = code;
    await app.close();
    await boot();
    expect(code).not.toBe(old);
    expect((await trpc(app, null, "mutation", "setup.verifyCode", { code: old })).code).toBe("UNAUTHORIZED");
    expect((await trpc(app, null, "mutation", "setup.verifyCode", { code })).data).toEqual({ ok: true });
  });

  it("limits guesses by the actual client IP", async () => {
    for (let attempt = 0; attempt < 10; attempt++)
      expect((await trpc(app, null, "mutation", "setup.verifyCode", { code: "AAAAAAAA" })).code).toBe("UNAUTHORIZED");
    expect((await trpc(app, null, "mutation", "setup.verifyCode", { code })).code).toBe("TOO_MANY_REQUESTS");
    const response = await app.inject({
      method: "POST",
      url: "/trpc/setup.verifyCode",
      remoteAddress: "192.0.2.25",
      payload: { code },
    });
    expect(response.statusCode).toBe(200);
  });

  it("slows a saturated global setup budget without rejecting a legitimate claimer", async () => {
    const globalKey = createHmac("sha256", config().authSecret).update("setup-attempt:global").digest("hex");
    await database.db
      .insert(schema.signinRateLimits)
      .values({ key: globalKey, count: 60, expiresAt: new Date(Date.now() + 60_000) });
    const started = Date.now();
    const result = await trpc(app, null, "mutation", "setup.verifyCode", { code });
    expect(result.data).toEqual({ ok: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(450);
  });

  it("claims exactly one owner in a race, hashes the password and invalidates the setup code", async () => {
    const results = await Promise.all([claim(), claim()]);
    expect(results.filter((result) => result.status === 200)).toHaveLength(1);
    expect(await database.db.select().from(schema.accounts)).toHaveLength(1);
    expect(await database.db.select().from(schema.user)).toHaveLength(1);
    const [credential] = await database.db.select().from(schema.authAccount);
    expect(credential!.password).not.toContain(owner.password);
    expect(await verifyPassword({ hash: credential!.password!, password: owner.password })).toBe(true);
    expect((await trpc(app, null, "mutation", "setup.verifyCode", { code })).code).toBe("NOT_FOUND");
    expect((await trpc(app, null, "mutation", "setup.complete", { officialClisOnly: true })).code).toBe("UNAUTHORIZED");
    const session = await login();
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: false })).code).toBe(
      "BAD_REQUEST",
    );
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: true })).data).toEqual({
      ok: true,
    });
    expect(await organizationDefaultModel()).toBe("Claude Sonnet 5.5");
    expect((await trpc(app, null, "query", "setup.status", {})).data.required).toBe(false);
    expect((await app.inject({ method: "GET", url: "/setup" })).statusCode).toBe(404);
    expect((await claim()).code).toBe("NOT_FOUND");
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: true })).code).toBe("NOT_FOUND");
    code = "";
    await app.close();
    await boot();
    expect(code).toBe("");
  });

  it("requires a checked usable key when official CLIs are not selected", async () => {
    await claim();
    const session = await login();
    const saved = await trpc(app, session, "mutation", "settings.saveProviderKey", {
      provider: "fireworks",
      scope: "organization",
      enabled: true,
      key: "fake-fireworks-example-key",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    expect(saved.status).toBe(200);
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: false })).code).toBe(
      "BAD_REQUEST",
    );
    const checked = await trpc(app, session, "mutation", "settings.checkProviderKey", {
      provider: "fireworks",
      scope: "organization",
      expectedKeyId: saved.data.id,
      expectedRevision: saved.data.revision,
      idempotencyKey: key(),
    });
    expect(checked.data.checkStatus).toBe("ok");
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: false })).data).toEqual({
      ok: true,
    });
    expect(await organizationDefaultModel()).toBe("DeepSeek V4.1 Flash");
  });

  it("makes the provider checked at setup the organization's default model", async () => {
    await claim();
    const session = await login();
    const saved = await trpc(app, session, "mutation", "settings.saveProviderKey", {
      provider: "openai",
      scope: "organization",
      enabled: true,
      key: "fake-openai-example-key",
      expectedRevision: 0,
      idempotencyKey: key(),
    });
    await trpc(app, session, "mutation", "settings.checkProviderKey", {
      provider: "openai",
      scope: "organization",
      expectedKeyId: saved.data.id,
      expectedRevision: saved.data.revision,
      idempotencyKey: key(),
    });
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: false })).data).toEqual({
      ok: true,
    });
    expect(await organizationDefaultModel()).toBe("GPT-6.1 Sol");
  });

  it("does not reopen setup on an existing installation bootstrapped through admin owner", async () => {
    await claim();
    await database.db.delete(schema.instanceSettings);
    code = "";
    await app.close();
    await boot();
    expect(code).toBe("");
    expect((await trpc(app, null, "query", "setup.status", {})).data.required).toBe(false);
  });

  it("stops blocking immediately when the admin CLI creates an owner", async () => {
    await bootstrapOwner(database.db, { email: owner.email, name: owner.name, org: owner.organization });
    expect((await trpc(app, null, "query", "setup.status", {})).data.required).toBe(false);
    expect((await app.inject({ method: "GET", url: "/setup" })).statusCode).toBe(404);
    expect((await claim()).code).toBe("NOT_FOUND");
  });

  it("refuses another owner or another tenant finishing the first owner's setup", async () => {
    await claim();
    await bootstrapOwner(database.db, { email: "other@example.com", name: "Other", org: "Other organization" });
    await setMemberPassword(database.db, { email: "other@example.com", password: owner.password });
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: WEB },
      payload: { email: "other@example.com", password: owner.password },
    });
    const session = {
      cookie: response.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
      token: response.json().token,
    };
    expect((await trpc(app, session, "mutation", "setup.complete", { officialClisOnly: true })).code).toBe("FORBIDDEN");
    expect((await trpc(app, null, "query", "setup.status", {})).data.required).toBe(true);
  });
});

describe("instance password sign-in", () => {
  it("rejects short and common passwords before account creation", async () => {
    expect(instancePassword.safeParse("short").success).toBe(false);
    expect(instancePassword.safeParse("Password123456").success).toBe(false);
    const result = await trpc(app, null, "mutation", "setup.claim", { ...owner, code, password: "password123456" });
    expect(result.code).toBe("BAD_REQUEST");
    expect(await database.db.select().from(schema.user)).toHaveLength(0);
  });

  it("honors the stored setting immediately, keeps signup closed and revokes sessions on an admin reset", async () => {
    await claim();
    const session = await login();
    await database.db.update(schema.instanceSettings).set({ passwordSignin: false });
    const disabled = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: WEB },
      payload: { email: owner.email, password: owner.password },
    });
    expect(disabled.statusCode).toBe(403);
    await database.db.update(schema.instanceSettings).set({ passwordSignin: true });
    const signup = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      headers: { origin: WEB },
      payload: { name: "Unknown", email: "unknown@example.com", password: owner.password },
    });
    expect(signup.statusCode).toBe(400);
    const next = "another-long-unique-password";
    await setMemberPassword(database.db, { email: owner.email, password: next });
    expect((await trpc(app, session, "query", "account.me", {})).code).toBe("UNAUTHORIZED");
    const old = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: WEB },
      payload: { email: owner.email, password: owner.password },
    });
    expect(old.statusCode).toBe(401);
    await login(next);
    const [instance] = await database.db
      .select()
      .from(schema.instanceSettings)
      .where(eq(schema.instanceSettings.id, "instance"));
    expect(instance!.passwordSignin).toBe(true);
  });

  it("limits password guesses per client IP without disabling other IPs", async () => {
    await claim();
    for (let attempt = 0; attempt < 20; attempt++) {
      const response = await app.inject({
        method: "POST",
        url: "/api/auth/sign-in/email",
        headers: { origin: WEB },
        payload: { email: `unknown-${attempt}@example.com`, password: "wrong-password" },
      });
      expect(response.statusCode).toBe(401);
    }
    const limited = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      headers: { origin: WEB },
      payload: { email: owner.email, password: owner.password },
    });
    expect(limited.statusCode).toBe(429);
    const allowed = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      remoteAddress: "192.0.2.44",
      headers: { origin: WEB },
      payload: { email: owner.email, password: owner.password },
    });
    expect(allowed.statusCode).toBe(200);
  });
});
