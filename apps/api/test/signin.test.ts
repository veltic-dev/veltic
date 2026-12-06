import { schema } from "@veltic/db";
import { and, desc, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { publicAuthContracts } from "../src/registry.ts";
import { publicSigninFixtures } from "./fixtures/signin.ts";
import { key, signIn, startApp, trpc, v1, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
const email = "pawel@example.com";
const sessionFrom = (response: Awaited<ReturnType<typeof ctx.app.inject>>): Session => ({
  cookie: response.cookies.map((c) => `${c.name}=${c.value}`).join("; "),
  token: response.json().token,
});

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
});
afterAll(() => ctx?.stop());
beforeEach(async () => {
  await ctx.db.delete(schema.signinChallenges);
  await ctx.db.delete(schema.signinRateLimits);
  await ctx.db.delete(schema.emailOutbox).where(isNull(schema.emailOutbox.invitationId));
});

const requestEmail = (
  address = email,
  options: { idempotencyKey?: string; ip?: string; headers?: Record<string, string>; v1?: boolean } = {},
) =>
  ctx.app.inject({
    method: "POST",
    url: options.v1 ? "/v1/auth/passwordless/request" : "/api/auth/passwordless/request",
    remoteAddress: options.ip ?? "127.0.0.1",
    headers: { origin: WEB, ...options.headers },
    payload: { email: address, idempotencyKey: options.idempotencyKey ?? key() },
  });
const verify = (input: unknown, options: { ip?: string; v1?: boolean; headers?: Record<string, string> } = {}) =>
  ctx.app.inject({
    method: "POST",
    url: options.v1 ? "/v1/auth/passwordless/verify" : "/api/auth/passwordless/verify",
    remoteAddress: options.ip ?? "127.0.0.1",
    headers: { origin: WEB, ...options.headers },
    payload: input as object,
  });
async function message(address = email) {
  const [row] = await ctx.db
    .select()
    .from(schema.emailOutbox)
    .where(and(eq(schema.emailOutbox.to, address), isNull(schema.emailOutbox.invitationId)))
    .orderBy(desc(schema.emailOutbox.createdAt))
    .limit(1);
  expect(row).toBeDefined();
  return {
    ...row!,
    code: row!.text.match(/enter code (\d{6})/)![1]!,
    token: new URL(row!.text.split("\n")[1]!).hash.slice(7),
  };
}
const wrongCode = (code: string) => (code === "000000" ? "000001" : "000000");

describe("passwordless sign-in", () => {
  it("registers public auth contracts with fixtures and identical anonymous responses on both transports", async () => {
    for (const contract of Object.values(publicAuthContracts))
      expect(publicSigninFixtures).toHaveProperty(contract.name);
    const known = await requestEmail(" Pawel@Example.com ");
    const unknown = await requestEmail("missing@example.com");
    expect(known.statusCode).toBe(200);
    expect(unknown.statusCode).toBe(known.statusCode);
    expect(unknown.json()).toEqual(known.json());
    expect(known.json()).toEqual({ status: "ok" });
    expect(known.headers["cache-control"]).toContain("no-store");
    expect(known.headers["set-cookie"]).toBeUndefined();
    expect(await message("missing@example.com")).toMatchObject({ accountId: null, ownerUserId: null });
    expect((await requestEmail("missing-v1@example.com", { v1: true })).json()).toEqual(known.json());
    expect(
      (await verify({ email: "missing@example.com", code: wrongCode((await message("missing@example.com")).code) }))
        .statusCode,
    ).toBe(401);
  });

  it("creates a verified user and their own organization only after a new email is proven", async () => {
    const address = "new-builder@example.com";
    await requestEmail(` New-Builder@Example.com `);
    const mailed = await message(address);
    expect(mailed.text).toContain(mailed.code);
    expect(await ctx.db.select().from(schema.user).where(eq(schema.user.email, address))).toHaveLength(0);
    const [challenge] = await ctx.db.select().from(schema.signinChallenges);
    expect(challenge).toMatchObject({ accountId: null, ownerUserId: null, email: address });
    const otherOutbox = await ctx.app.inject({
      method: "GET",
      url: "/api/dev/outbox",
      headers: { cookie: pawel.cookie },
    });
    expect(otherOutbox.json().some((mail: { to: string }) => mail.to === address)).toBe(false);
    expect((await ctx.app.inject({ method: "GET", url: "/api/dev/outbox" })).statusCode).toBe(401);
    expect((await verify({ email: address, code: wrongCode(mailed.code) })).statusCode).toBe(401);
    expect(await ctx.db.select().from(schema.user).where(eq(schema.user.email, address))).toHaveLength(0);
    const responses = await Promise.all([
      verify({ email: address, code: mailed.code }),
      verify({ token: mailed.token }),
    ]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 401]);
    const response = responses.find((item) => item.statusCode === 200)!;
    expect(response.json()).toMatchObject({ createdAccount: true, pendingInvitations: [] });
    const signed = sessionFrom(response);
    const me = await v1(ctx.app, signed, "GET", "/v1/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: address, role: "owner", name: "new-builder" });
    const memberships = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.userId, me.body.userId));
    expect(memberships).toEqual([expect.objectContaining({ accountId: me.body.accountId, role: "owner" })]);
    expect(
      await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.ownerUserId, me.body.userId)),
    ).toHaveLength(1);
    expect((await trpc(ctx.app, signed, "query", "projects.list", {})).data).toEqual([]);
    const recipientOutbox = await ctx.app.inject({
      method: "GET",
      url: "/api/dev/outbox",
      headers: { cookie: signed.cookie },
    });
    expect(recipientOutbox.json()).toEqual([expect.objectContaining({ to: address })]);
    await requestEmail(address);
    const returning = await verify({ token: (await message(address)).token });
    expect(returning.json()).toMatchObject({ createdAccount: false });
    expect(
      await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.ownerUserId, me.body.userId)),
    ).toHaveLength(1);
  });

  it("expires unverified sign-up codes without reserving a user or organization", async () => {
    const address = "expired-signup@example.com";
    await requestEmail(address);
    const mailed = await message(address);
    await ctx.db.update(schema.signinChallenges).set({ expiresAt: new Date(Date.now() - 1) });
    expect((await verify({ token: mailed.token })).statusCode).toBe(401);
    expect((await verify({ email: address, code: mailed.code })).statusCode).toBe(401);
    expect(await ctx.db.select().from(schema.user).where(eq(schema.user.email, address))).toHaveLength(0);
  });

  it("keeps pending invitations visible after sign-up without joining their organization", async () => {
    const address = "invited-builder@example.com";
    const [membership] = await ctx.db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .innerJoin(schema.user, eq(schema.user.id, schema.accountMembers.userId))
      .where(eq(schema.user.email, "olga@example.com"));
    const [foreign] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, membership!.accountId));
    const created = await trpc(ctx.app, olga, "mutation", "invitations.create", {
      email: address,
      role: "member",
      projects: [],
      expectedRevision: foreign!.revision,
      idempotencyKey: key(),
    });
    expect(created.code, created.message).toBeUndefined();
    await requestEmail(address);
    const response = await verify({ token: (await message(address)).token });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      createdAccount: true,
      pendingInvitations: [expect.objectContaining({ id: created.data.id, accountId: foreign!.id })],
    });
    const signed = sessionFrom(response);
    const me = await v1(ctx.app, signed, "GET", "/v1/me");
    expect(me.body.accountId).not.toBe(foreign!.id);
    expect(
      await ctx.db.select().from(schema.accountMembers).where(eq(schema.accountMembers.userId, me.body.userId)),
    ).toEqual([expect.objectContaining({ accountId: me.body.accountId, role: "owner" })]);
    expect((await v1(ctx.app, signed, "GET", "/v1/me/pending-invitations")).body).toEqual(
      response.json().pendingInvitations,
    );
  });

  it("issues a normal cookie and bearer session from a code, and signs it out everywhere", async () => {
    await requestEmail();
    const mailed = await message();
    const response = await verify({ email: "PAWEL@example.com", code: mailed.code }, { v1: true });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().createdAccount).toBe(false);
    const signed = sessionFrom(response);
    expect(response.headers["set-auth-token"]).toBeTruthy();
    expect(response.headers["cache-control"]).toContain("no-store");
    expect((await trpc(ctx.app, signed, "query", "account.me", {})).data).toMatchObject({ name: "Pawel" });
    expect((await v1(ctx.app, { token: signed.token }, "GET", "/v1/me")).status).toBe(200);
    const [stored] = await ctx.db.select().from(schema.session).where(eq(schema.session.token, signed.token));
    expect(Math.abs(stored!.expiresAt.getTime() - stored!.createdAt.getTime() - 7 * 24 * 60 * 60_000)).toBeLessThan(
      1000,
    );
    expect(stored!.ipAddress).toBe("127.0.0.1");
    await ctx.app.inject({
      method: "POST",
      url: "/api/auth/sign-out",
      headers: { cookie: signed.cookie, origin: WEB },
    });
    expect((await v1(ctx.app, { token: signed.token }, "GET", "/v1/me")).status).toBe(401);
  });

  it("consumes link and code together in either order, including concurrent redemption", async () => {
    await requestEmail();
    const first = await message();
    const responses = await Promise.all([verify({ token: first.token }), verify({ email, code: first.code })]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 401]);
    expect((await verify({ token: first.token })).statusCode).toBe(401);
    expect((await verify({ email, code: first.code })).statusCode).toBe(401);
    await requestEmail();
    const second = await message();
    expect((await verify({ email, code: second.code })).statusCode).toBe(200);
    expect((await verify({ token: second.token })).statusCode).toBe(401);
  });

  it("expires both credentials and never accepts a code for another email", async () => {
    await requestEmail();
    const mailed = await message();
    expect((await verify({ email: "sarah@example.com", code: mailed.code })).statusCode).toBe(401);
    await ctx.db.update(schema.signinChallenges).set({ expiresAt: new Date(Date.now() - 1) });
    for (const input of [{ token: mailed.token }, { email, code: mailed.code }]) {
      const response = await verify(input);
      expect(response.statusCode).toBe(401);
      expect(response.headers["set-cookie"]).toBeUndefined();
    }
  });

  it("locks both credentials after five failed attempts and persists attempts through an app restart", async () => {
    await requestEmail();
    const mailed = await message();
    for (let attempt = 0; attempt < 5; attempt++)
      expect((await verify({ email, code: wrongCode(mailed.code) })).statusCode).toBe(401);
    const restarted = await buildApp({
      db: ctx.db,
      config: loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }),
    });
    try {
      for (const input of [{ token: mailed.token }, { email, code: mailed.code }]) {
        const response = await restarted.inject({
          method: "POST",
          url: "/api/auth/passwordless/verify",
          payload: input,
        });
        expect(response.statusCode).toBe(401);
      }
    } finally {
      await restarted.close();
    }
    expect((await ctx.db.select().from(schema.signinChallenges))[0]!.failedAttempts).toBe(5);
  });

  it("retries issuance idempotently, replaces old secrets on resend, and rate-limits per email across IPs", async () => {
    const idempotencyKey = key();
    await Promise.all([requestEmail(email, { idempotencyKey }), requestEmail(email, { idempotencyKey })]);
    const first = await message();
    expect((await ctx.db.select().from(schema.emailOutbox)).filter((m) => m.to === email)).toHaveLength(1);
    await requestEmail(email, { ip: "192.0.2.1" });
    const second = await message();
    expect(second.code).not.toBe(first.code);
    expect((await verify({ token: first.token })).statusCode).toBe(401);
    expect((await verify({ email, code: first.code })).statusCode).toBe(401);
    expect((await requestEmail(email, { ip: "192.0.2.2" })).json()).toEqual({ status: "ok" });
    expect((await ctx.db.select().from(schema.emailOutbox)).filter((m) => m.to === email)).toHaveLength(2);
    expect((await verify({ email, code: second.code })).statusCode).toBe(200);
  });

  it("rate-limits issuance by trusted IP, counting unknown emails and ignoring spoofed headers", async () => {
    for (let i = 0; i < 20; i++) await requestEmail(`unknown-${i}@example.com`);
    const result = await requestEmail(email, {
      headers: { "x-forwarded-for": "192.0.2.4", "x-veltic-client-ip": "192.0.2.5" },
    });
    expect(result.json()).toEqual({ status: "ok" });
    expect((await ctx.db.select().from(schema.emailOutbox)).filter((m) => m.to === email)).toHaveLength(0);
    await requestEmail(email, { ip: "192.0.2.6" });
    expect(await message()).toBeDefined();
    await ctx.db.update(schema.signinRateLimits).set({ expiresAt: new Date(Date.now() - 1) });
    await requestEmail();
    expect((await ctx.db.select().from(schema.emailOutbox)).filter((m) => m.to === email)).toHaveLength(2);
  });

  it("rate-limits verification by email across challenges and by IP across unknown identities", async () => {
    for (let i = 0; i < 15; i++) await verify({ email, code: "123456" }, { ip: `192.0.2.${i + 1}` });
    await requestEmail();
    const mailed = await message();
    expect((await verify({ email, code: mailed.code }, { ip: "192.0.2.100" })).statusCode).toBe(401);
    await ctx.db.delete(schema.signinRateLimits);
    for (let i = 0; i < 50; i++) await verify({ email: `unknown-${i}@example.com`, code: "123456" });
    expect((await verify({ token: mailed.token })).statusCode).toBe(401);
    expect((await verify({ token: mailed.token }, { ip: "192.0.2.101" })).statusCode).toBe(200);
  });

  it("rejects untrusted origins and cross-site first-login requests on both surfaces", async () => {
    for (const useV1 of [false, true]) {
      expect((await requestEmail(email, { v1: useV1, headers: { origin: "https://evil.example" } })).statusCode).toBe(
        403,
      );
      expect(
        (
          await requestEmail(email, {
            v1: useV1,
            headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
          })
        ).statusCode,
      ).toBe(403);
    }
    expect(await ctx.db.select().from(schema.signinChallenges)).toHaveLength(0);
  });

  it("keeps sign-in outbox messages private from other developers, organization admins and other accounts", async () => {
    await requestEmail("sarah@example.com");
    const recipient = await ctx.app.inject({
      method: "GET",
      url: "/api/dev/outbox",
      headers: { cookie: sarah.cookie },
    });
    expect(recipient.statusCode).toBe(200);
    expect(recipient.json()).toHaveLength(1);
    for (const other of [pawel, olga]) {
      const response = await ctx.app.inject({
        method: "GET",
        url: "/api/dev/outbox",
        headers: { cookie: other.cookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().some((m: { subject: string }) => m.subject === "Sign in to Veltic")).toBe(false);
    }
    expect((await ctx.app.inject({ method: "GET", url: "/api/dev/outbox" })).statusCode).toBe(401);
  });

  it("offers only matching pending invitations after sign-in without automatically joining", async () => {
    const [membership] = await ctx.db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .innerJoin(schema.user, eq(schema.user.id, schema.accountMembers.userId))
      .where(eq(schema.user.email, "olga@example.com"));
    const [foreign] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, membership!.accountId));
    const [invitedProject] = await ctx.db
      .select()
      .from(schema.projects)
      .where(eq(schema.projects.accountId, foreign!.id));
    const created = await trpc(ctx.app, olga, "mutation", "invitations.create", {
      email,
      role: "member",
      projects: [{ projectId: invitedProject!.id, role: "viewer" }],
      expectedRevision: foreign!.revision,
      idempotencyKey: key(),
    });
    expect(created.code, created.message).toBeUndefined();
    await requestEmail();
    const mailed = await message();
    const response = await verify({ email, code: mailed.code });
    expect(response.statusCode, response.body).toBe(200);
    const invitations = response.json().pendingInvitations;
    expect(invitations).toEqual([expect.objectContaining({ id: created.data.id, accountId: foreign!.id })]);
    expect(invitations[0]).toMatchObject({
      accountName: foreign!.name,
      accountMark: { color: "slate", icon: "", image: "" },
      projects: [{ id: invitedProject!.id, name: invitedProject!.name, role: "viewer" }],
    });
    expect(JSON.stringify(invitations)).not.toMatch(/tokenHash|codeHash|Orbit agent|Orbit's private task/);
    const signed = sessionFrom(response);
    expect((await v1(ctx.app, signed, "GET", "/v1/me/pending-invitations")).body).toEqual(invitations);
    expect((await trpc(ctx.app, sarah, "query", "signin.pendingInvitations", {})).data).toEqual([]);
    expect((await trpc(ctx.app, olga, "query", "signin.pendingInvitations", {})).data).toEqual([]);
    expect(
      await ctx.db
        .select()
        .from(schema.accountMembers)
        .where(
          and(
            eq(schema.accountMembers.accountId, foreign!.id),
            eq(
              schema.accountMembers.userId,
              (await ctx.db.select().from(schema.user).where(eq(schema.user.email, email)))[0]!.id,
            ),
          ),
        ),
    ).toHaveLength(0);
  });

  it("works without development passwords or a public outbox", async () => {
    const app = await buildApp({
      db: ctx.db,
      config: { ...loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }), devPasswords: false },
    });
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/v1/auth/passwordless/request",
            payload: { email, idempotencyKey: key() },
          })
        ).statusCode,
      ).toBe(200);
      const mailed = await message();
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/v1/auth/passwordless/verify",
            payload: { email, code: mailed.code },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "GET", url: "/api/dev/outbox", headers: { cookie: pawel.cookie } })).statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("reads your own sign-in email while another organization is selected", async () => {
    const [person] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, "sarah@example.com"));
    const [foreign] = await ctx.db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .innerJoin(schema.user, eq(schema.user.id, schema.accountMembers.userId))
      .where(eq(schema.user.email, "olga@example.com"));
    await ctx.db
      .insert(schema.accountMembers)
      .values({ accountId: foreign!.accountId, userId: person!.id, role: "member" });
    await ctx.db
      .update(schema.session)
      .set({ activeAccountId: foreign!.accountId })
      .where(eq(schema.session.userId, person!.id));
    try {
      await requestEmail("sarah@example.com");
      const response = await ctx.app.inject({
        method: "GET",
        url: "/api/dev/outbox",
        headers: { cookie: sarah.cookie },
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual([
        expect.objectContaining({ to: "sarah@example.com", subject: "Sign in to Veltic" }),
      ]);
    } finally {
      await ctx.db.update(schema.session).set({ activeAccountId: null }).where(eq(schema.session.userId, person!.id));
      await ctx.db
        .delete(schema.accountMembers)
        .where(
          and(eq(schema.accountMembers.accountId, foreign!.accountId), eq(schema.accountMembers.userId, person!.id)),
        );
    }
  });

  it("uses forwarded client addresses only from an explicitly trusted reverse proxy", async () => {
    const app = await buildApp({
      db: ctx.db,
      config: {
        ...loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB, API_ORIGIN: WEB }),
        trustedProxies: ["192.0.2.10"],
      },
    });
    try {
      for (let i = 0; i < 20; i++) {
        await app.inject({
          method: "POST",
          url: "/v1/auth/passwordless/request",
          remoteAddress: "192.0.2.10",
          headers: { "x-forwarded-for": "198.51.100.1" },
          payload: { email: `proxy-${i}@example.com`, idempotencyKey: key() },
        });
      }
      await app.inject({
        method: "POST",
        url: "/v1/auth/passwordless/request",
        remoteAddress: "192.0.2.10",
        headers: { "x-forwarded-for": "198.51.100.2" },
        payload: { email, idempotencyKey: key() },
      });
      const mailed = await message();
      const response = await app.inject({
        method: "POST",
        url: "/v1/auth/passwordless/verify",
        remoteAddress: "192.0.2.10",
        headers: { "x-forwarded-for": "198.51.100.2", "x-veltic-client-ip": "203.0.113.1" },
        payload: { email, code: mailed.code },
      });
      expect(response.statusCode, response.body).toBe(200);
      const [stored] = await ctx.db
        .select()
        .from(schema.session)
        .where(eq(schema.session.token, response.json().token));
      expect(stored!.ipAddress).toBe("198.51.100.2");
    } finally {
      await app.close();
    }
  });

  it("revokes unverified passwords and standing sessions when email ownership is proven", async () => {
    const [person] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, "sarah@example.com"));
    await ctx.db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, person!.id));
    await requestEmail("sarah@example.com");
    const mailed = await message("sarah@example.com");
    const response = await verify({ token: mailed.token });
    expect(response.statusCode, response.body).toBe(200);
    expect((await v1(ctx.app, { token: sarah.token }, "GET", "/v1/me")).status).toBe(401);
    expect(
      await ctx.db.select().from(schema.authAccount).where(eq(schema.authAccount.userId, person!.id)),
    ).toHaveLength(0);
    expect((await ctx.db.select().from(schema.user).where(eq(schema.user.id, person!.id)))[0]!.emailVerified).toBe(
      true,
    );
    expect((await v1(ctx.app, { token: response.json().token }, "GET", "/v1/me")).status).toBe(200);
  });

  it("rejects a stale proof after an email changes or organization membership is removed", async () => {
    await requestEmail();
    const mailed = await message();
    const [person] = await ctx.db.select().from(schema.user).where(eq(schema.user.email, email));
    await ctx.db.update(schema.user).set({ email: "changed@example.com" }).where(eq(schema.user.id, person!.id));
    try {
      expect((await verify({ token: mailed.token })).statusCode).toBe(401);
    } finally {
      await ctx.db.update(schema.user).set({ email }).where(eq(schema.user.id, person!.id));
    }
    const [membership] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.userId, person!.id));
    await ctx.db
      .delete(schema.accountMembers)
      .where(
        and(eq(schema.accountMembers.userId, person!.id), eq(schema.accountMembers.accountId, membership!.accountId)),
      );
    try {
      expect((await verify({ token: mailed.token })).statusCode).toBe(401);
    } finally {
      await ctx.db.insert(schema.accountMembers).values(membership!);
    }
  });
});
