import { schema } from "@veltic/db";
import { and, eq } from "drizzle-orm";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bootstrapOwner } from "../src/admin-owner.ts";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
// Hosted Host
import { hostListenAddress } from "../src/hosts/routes.ts";
import { canRequestSignin } from "../src/signin-policy.ts";
import { cloneDatabase } from "./database.ts";

let database: Awaited<ReturnType<typeof cloneDatabase>>;
let app: Awaited<ReturnType<typeof buildApp>>;
let dist: string;
const origin = "https://app.veltic.dev";
const env = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://test@localhost/unused",
  BETTER_AUTH_SECRET: "hosting-test-secret-long-enough-to-sign-cookies",
  API_ORIGIN: origin,
  WEB_ORIGIN: origin,
};
const run = promisify(execFile);
const cliEnv = () => ({ PATH: process.env.PATH, ...env, DATABASE_URL: database.db.$client.options.connectionString! });
async function inviteEmail(email: string) {
  const [org] = await database.db.select().from(schema.accounts).limit(1);
  const [invitation] = await database.db
    .insert(schema.orgInvitations)
    .values({
      accountId: org!.id,
      email,
      role: "member",
      invitedByUserId: org!.ownerUserId,
      tokenHash: randomUUID(),
      codeHash: randomUUID(),
      codeExpiresAt: new Date(Date.now() + 60_000),
      expiresAt: new Date(Date.now() + 60_000),
    })
    .returning();
  return invitation!;
}
beforeAll(async () => {
  database = await cloneDatabase();
  dist = await mkdtemp(path.join(tmpdir(), "veltic-web-"));
  await mkdir(path.join(dist, "assets"));
  await writeFile(path.join(dist, "index.html"), "<!doctype html><title>Veltic hosted</title>");
  await writeFile(path.join(dist, "assets/app-abcdefgh.js"), "window.hosted=true");
  await writeFile(path.join(dist, "sw.js"), "self.addEventListener('fetch', () => {});");
  await writeFile(path.join(dist, "manifest.webmanifest"), JSON.stringify({ start_url: "/m" }));
  app = await buildApp({
    db: database.db,
    config: loadConfig({ ...env, WEB_DIST: dist, API_TRUSTED_PROXIES: "10.0.0.0/8" }),
  });
  app.get("/extra-transport/:id", () => ({ ok: true }));
});
afterAll(async () => {
  await app?.close();
  await database?.drop();
  if (dist) await rm(dist, { recursive: true });
});

it("serves the SPA and hashed assets while preserving all registered transport prefixes", async () => {
  for (const url of ["/", "/sign-in", "/projects/lumen/board", "/device", "/m", "/m/agents"]) {
    const response = await app.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("Veltic hosted");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
  for (const url of ["/sw.js", "/manifest.webmanifest"]) {
    const response = await app.inject(url);
    expect(response.statusCode).toBe(200);
    expect(response.headers["x-frame-options"]).toBe("DENY");
    expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  }
  const asset = await app.inject("/assets/app-abcdefgh.js");
  expect(asset.headers["content-type"]).toContain("javascript");
  expect(asset.headers["cache-control"]).toContain("immutable");
  for (const prefix of [
    "hosts",
    "host",
    "api",
    "trpc",
    "v1",
    "git",
    "gateway",
    "integrations",
    "preview-app",
    "health",
    "docs",
    "ws",
    "extra-transport",
  ]) {
    const response = await app.inject(`/${prefix}/does/not/exist`);
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.body).not.toContain("Veltic hosted");
  }
  for (const url of ["/assets/missing.js", "/.env", "/%2e%2e/package.json", "/%E0%A4%A"])
    expect((await app.inject(url)).statusCode).toBeGreaterThanOrEqual(400);
  expect((await app.inject({ method: "POST", url: "/projects/lumen" })).statusCode).toBe(404);
  expect((await app.inject("/api/dev/outbox")).statusCode).toBe(404);
});

it("requires an operator opt-in for production devices and an explicit separate listener", () => {
  expect(loadConfig(env).hostsEnabled).toBe(false);
  expect(loadConfig({ ...env, VELTIC_HOSTS: "on" }).hostsEnabled).toBe(true);
  expect(loadConfig({ NODE_ENV: "test" }).hostsEnabled).toBe(true);
  expect(hostListenAddress({ NODE_ENV: "production" })).toBeUndefined();
  expect(hostListenAddress({ NODE_ENV: "production", HOST_LISTEN: "127.0.0.1:9000" })).toBe("127.0.0.1:9000");
  expect(hostListenAddress({ NODE_ENV: "test" })).toBe("127.0.0.1:8790");
});

it("keeps liveness cheap and returns 503 when the readiness database check fails", async () => {
  expect((await app.inject("/health/ready")).json()).toEqual({ ok: true });
  const execute = vi.spyOn(database.db, "execute").mockRejectedValue(new Error("database unavailable"));
  try {
    expect((await app.inject("/health")).json()).toEqual({ ok: true });
    expect(execute).not.toHaveBeenCalled();
    const ready = await app.inject("/health/ready");
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ ok: false });
  } finally {
    execute.mockRestore();
  }
});

it("bootstraps an owner idempotently and issues a recorded single-use link from the CLI", async () => {
  const input = { email: " Hosting.Owner@Example.com ", name: "Hosted Owner", org: "Founder workspace" };
  const [first, second] = await Promise.all([bootstrapOwner(database.db, input), bootstrapOwner(database.db, input)]);
  expect(first).toEqual(second);
  expect(
    await database.db
      .select()
      .from(schema.accountMembers)
      .where(and(eq(schema.accountMembers.accountId, first.accountId), eq(schema.accountMembers.userId, first.userId))),
  ).toEqual([expect.objectContaining({ role: "owner" })]);
  const cli = await run(
    process.execPath,
    ["--import", "tsx", "src/admin.ts", "signin-link", "--email", "hosting.owner@example.com"],
    {
      env: cliEnv(),
    },
  );
  const url = new URL(cli.stdout.trim());
  expect(url.origin).toBe(origin);
  const [message] = await database.db
    .select()
    .from(schema.emailOutbox)
    .where(eq(schema.emailOutbox.ownerUserId, first.userId));
  expect(message?.text).toContain(url.href);
  const request = {
    method: "POST" as const,
    url: "/api/auth/passwordless/verify",
    headers: { origin, host: "internal:8787", "x-forwarded-proto": "http" },
    payload: { token: url.hash.slice(7) },
  };
  const signedIn = await app.inject(request);
  expect(signedIn.statusCode, signedIn.body).toBe(200);
  const cookie = signedIn.cookies.find((value) => value.name === "__Host-veltic.session_token");
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, path: "/" });
  expect(cookie?.domain).toBeUndefined();
  expect(
    (
      await app.inject({
        url: "/v1/me",
        headers: { cookie: `${cookie!.name}=${cookie!.value}; better-auth.session_token=tossed-cookie` },
      })
    ).statusCode,
  ).toBe(200);
  expect((await app.inject(request)).statusCode).toBe(401);
  const unknown = await run(
    process.execPath,
    ["--import", "tsx", "src/admin.ts", "owner", "--email", "x@example.com", "--name", "X", "--org", "Y"],
    { env: { PATH: process.env.PATH } },
  ).catch((error) => error);
  expect(unknown.code).toBe(1);
  expect(unknown.stderr).toBe("DATABASE_URL is required\n");
});

it.each(["closed", "open"])(
  "refuses CLI sign-in links for unknown and unregistered invited emails with sign-ups %s",
  async (signups) => {
    const unknown = `admin-unknown-${signups}@example.com`;
    const invited = `admin-invited-${signups}@example.com`;
    await inviteEmail(invited);
    for (const address of [unknown, invited]) {
      const result = await run(
        process.execPath,
        ["--import", "tsx", "src/admin.ts", "signin-link", "--email", address],
        { env: { ...cliEnv(), VELTIC_SIGNUPS: signups } },
      ).catch((error) => error);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("No existing user with organization membership\n");
      expect(await database.db.select().from(schema.user).where(eq(schema.user.email, address))).toHaveLength(0);
      expect(
        await database.db.select().from(schema.signinChallenges).where(eq(schema.signinChallenges.email, address)),
      ).toHaveLength(0);
      expect(
        await database.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.to, address)),
      ).toHaveLength(0);
    }
  },
);

it("closes production sign-ups neutrally and exposes a gate for the self-serve branch", async () => {
  const config = loadConfig(env);
  expect(config.signups).toBe("closed");
  expect(loadConfig({ NODE_ENV: "test" }).signups).toBe("open");
  const before = (await database.db.select().from(schema.user)).length;
  expect(await canRequestSignin(database.db, "unknown@example.com", config)).toBe(false);
  expect(await canRequestSignin(database.db, "unknown@example.com", { signups: "open" })).toBe(true);
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/passwordless/request",
    headers: { origin },
    payload: { email: "unknown@example.com", idempotencyKey: "hosted-unknown" },
  });
  const known = await app.inject({
    method: "POST",
    url: "/api/auth/passwordless/request",
    headers: { origin },
    payload: { email: "pawel@example.com", idempotencyKey: "hosted-known" },
  });
  expect(response.statusCode).toBe(200);
  expect(known.statusCode).toBe(response.statusCode);
  expect(known.json()).toEqual(response.json());
  expect(response.json()).toEqual({ status: "ok" });
  expect(response.headers["cache-control"]).toContain("no-store");
  expect(response.headers["set-cookie"]).toBeUndefined();
  expect((await database.db.select().from(schema.user)).length).toBe(before);
  expect(
    await database.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.to, "unknown@example.com")),
  ).toHaveLength(0);
  expect(
    await database.db
      .select()
      .from(schema.signinChallenges)
      .where(eq(schema.signinChallenges.email, "unknown@example.com")),
  ).toHaveLength(0);
  const invitation = await inviteEmail("invited@example.com");
  expect(await canRequestSignin(database.db, "invited@example.com", config)).toBe(true);
  await database.db
    .update(schema.orgInvitations)
    .set({ revokedAt: new Date() })
    .where(eq(schema.orgInvitations.id, invitation.id));
  expect(await canRequestSignin(database.db, "invited@example.com", config)).toBe(false);
});

it("lets an invited new email verify with production sign-ups closed, keeping organization acceptance explicit", async () => {
  const address = "hosted-invited-builder@example.com";
  const invitation = await inviteEmail(address);
  const requested = await app.inject({
    method: "POST",
    url: "/v1/auth/passwordless/request",
    headers: { origin },
    payload: { email: address, idempotencyKey: "hosted-invited-builder" },
  });
  expect(requested.statusCode).toBe(200);
  expect(requested.json()).toEqual({ status: "ok" });
  const [message] = await database.db.select().from(schema.emailOutbox).where(eq(schema.emailOutbox.to, address));
  expect(message).toMatchObject({ accountId: null, ownerUserId: null });
  const link = new URL(message!.text.split("\n")[1]!);
  const verified = await app.inject({
    method: "POST",
    url: "/v1/auth/passwordless/verify",
    headers: { origin },
    payload: { token: link.hash.slice(7) },
  });
  expect(verified.statusCode, verified.body).toBe(200);
  expect(verified.json()).toMatchObject({
    createdAccount: true,
    pendingInvitations: [expect.objectContaining({ id: invitation.id, accountId: invitation.accountId })],
  });
  const me = await app.inject({
    url: "/v1/me",
    headers: { authorization: `Bearer ${verified.json().token}` },
  });
  expect(me.statusCode).toBe(200);
  const person = me.json();
  expect(person).toMatchObject({ email: address, role: "owner" });
  expect(person.accountId).not.toBe(invitation.accountId);
  expect(
    await database.db.select().from(schema.accountMembers).where(eq(schema.accountMembers.userId, person.userId)),
  ).toEqual([expect.objectContaining({ accountId: person.accountId, role: "owner" })]);
});
