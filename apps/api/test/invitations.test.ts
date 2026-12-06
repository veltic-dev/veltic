import { schema } from "@veltic/db";
import { SEED_USERS } from "@veltic/db/seed";
import type { InvitationProjects, InvitationView } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/env.ts";
import { key, signIn, startApp, trpc, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session;
let accountId: string, lumen: string;
beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
  ]);
  const [project] = await ctx.db.select().from(schema.projects).where(eq(schema.projects.key, "LUM"));
  accountId = project!.accountId;
  lumen = project!.id;
});
afterAll(() => ctx?.stop());

async function invitation(
  email: string,
  options: { role?: "admin" | "billing" | "member" | "viewer"; guest?: boolean; projects?: InvitationProjects } = {},
) {
  const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
  const result = await trpc(ctx.app, pawel, "mutation", "invitations.create", {
    email,
    ...options,
    expectedRevision: account!.revision,
    idempotencyKey: key(),
  });
  expect(result.status, result.message).toBe(200);
  return result.data as InvitationView;
}

async function message(invitationId: string) {
  const outbox = await ctx.app.inject({ method: "GET", url: "/api/dev/outbox", headers: { cookie: pawel.cookie } });
  expect(outbox.statusCode).toBe(200);
  const email = (outbox.json() as Array<{ invitationId: string; text: string }>).find(
    (row) => row.invitationId === invitationId,
  )!;
  expect(email).toBeDefined();
  return {
    text: email.text,
    token: email.text.match(/token=([^\s]+)/)![1]!,
    code: email.text.match(/code (\d{6})/)![1]!,
  };
}

const redeem = (payload: object) =>
  ctx.app.inject({ method: "POST", url: "/api/invitations/accept", headers: { origin: WEB }, payload });
const signedIn = (response: Awaited<ReturnType<typeof redeem>>): Session => ({
  cookie: response.cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
  token: response.json().token,
});

describe("organization invitations", () => {
  it("creates one durable email per idempotent create, checks organization revision, and keeps secrets out of operations", async () => {
    const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
    const input = {
      email: "New.Person@Example.com",
      role: "member",
      expectedRevision: account!.revision,
      idempotencyKey: key(),
    };
    const created = await trpc(ctx.app, pawel, "mutation", "invitations.create", input);
    expect(created.data).toMatchObject({ email: "new.person@example.com", revision: 0, status: "pending" });
    expect((await trpc(ctx.app, pawel, "mutation", "invitations.create", input)).data).toEqual(created.data);
    const rows = await ctx.db
      .select()
      .from(schema.emailOutbox)
      .where(eq(schema.emailOutbox.invitationId, created.data.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text).toMatch(/code \d{6}/);
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "invitations.create", {
          ...input,
          email: "another@example.com",
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("PRECONDITION_FAILED");
    const emails = await message(created.data.id);
    const [row] = await ctx.db
      .select()
      .from(schema.orgInvitations)
      .where(eq(schema.orgInvitations.id, created.data.id));
    expect(row!.tokenHash).not.toBe(emails.token);
    expect(row!.codeHash).not.toBe(emails.code);
    const ledger = await ctx.db
      .select()
      .from(schema.operations)
      .where(eq(schema.operations.idempotencyKey, input.idempotencyKey));
    expect(JSON.stringify(ledger)).not.toContain(emails.token);
    expect(ledger[0]!.result).toEqual(created.data);
    expect(created.data).not.toHaveProperty("tokenHash");
    expect((await trpc(ctx.app, pawel, "query", "invitations.list", {})).data).toContainEqual(created.data);
  });

  it("joins by code while signed out, creates a usable session, and consumes both credentials exactly once", async () => {
    const row = await invitation("code-person@example.com", { projects: [{ projectId: lumen, role: "member" }] });
    const email = await message(row.id);
    const result = await redeem({ invitationId: row.id, email: row.email, code: email.code });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({ accountId, projectIds: [lumen] });
    const joined = signedIn(result);
    expect(
      (await trpc(ctx.app, joined, "query", "projects.list", {})).data.map((project: { id: string }) => project.id),
    ).toEqual([lumen]);
    expect((await trpc(ctx.app, joined, "query", "account.me", {})).data).toMatchObject({
      email: row.email,
      accountName: "Larkspur",
    });
    expect((await redeem({ token: email.token })).statusCode).toBe(401);
    expect((await redeem({ invitationId: row.id, email: row.email, code: email.code })).statusCode).toBe(401);
    expect(
      (await ctx.db.select().from(schema.orgInvitations).where(eq(schema.orgInvitations.id, row.id)))[0],
    ).toMatchObject({ revision: 1, failedAttempts: 0 });
  });

  it("requires POST confirmation of magic links and allows only one concurrent redemption", async () => {
    const row = await invitation(SEED_USERS.olga.email, {
      role: "viewer",
      projects: [{ projectId: lumen, role: "viewer" }],
    });
    const email = await message(row.id);
    const navigation = await ctx.app.inject({ method: "GET", url: `/api/invitations/accept?token=${email.token}` });
    expect(navigation.statusCode).toBe(302);
    expect(navigation.headers.location).toBe(`${WEB}/join#token=${email.token}`);
    expect(navigation.headers["set-cookie"]).toBeUndefined();
    expect(navigation.headers["set-auth-token"]).toBeUndefined();
    const [unconsumed] = await ctx.db.select().from(schema.orgInvitations).where(eq(schema.orgInvitations.id, row.id));
    expect(unconsumed!.acceptedAt).toBeNull();
    for (const origin of [undefined, "https://attacker.example"]) {
      const rejected = await ctx.app.inject({
        method: "POST",
        url: "/api/invitations/accept",
        headers: origin ? { origin } : {},
        payload: { token: email.token },
      });
      expect(rejected.statusCode).toBe(401);
    }
    const responses = await Promise.all([redeem({ token: email.token }), redeem({ token: email.token })]);
    expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 401]);
    const confirmed = responses.find((response) => response.statusCode === 200)!;
    expect(confirmed.headers["set-auth-token"]).toBeUndefined();
    const joined = signedIn(confirmed);
    expect((await trpc(ctx.app, joined, "query", "account.me", {})).data.accountName).toBe("Larkspur");
    expect((await trpc(ctx.app, olga, "query", "account.me", {})).data.accountName).toBe("Orbit Co");
    expect((await trpc(ctx.app, joined, "query", "projects.list", {})).data).toHaveLength(1);
  });

  it("caps code attempts and isolates the magic link from the code attempt limit", async () => {
    const row = await invitation("guess-person@example.com");
    const email = await message(row.id);
    const wrong = email.code === "000000" ? "111111" : "000000";
    for (let attempt = 0; attempt < 5; attempt++)
      expect((await redeem({ invitationId: row.id, email: row.email, code: wrong })).statusCode).toBe(401);
    expect(
      (await ctx.db.select().from(schema.orgInvitations).where(eq(schema.orgInvitations.id, row.id)))[0]!
        .failedAttempts,
    ).toBe(5);
    expect((await redeem({ invitationId: row.id, email: row.email, code: email.code })).statusCode).toBe(401);
    expect((await redeem({ token: email.token })).statusCode).toBe(200);
  });

  it("resends with fresh credentials and revision checks, and revokes even the replacement link", async () => {
    const row = await invitation("resend-person@example.com");
    const original = await message(row.id);
    const input = { invitationId: row.id, expectedRevision: 0, idempotencyKey: key() };
    const resent = await trpc(ctx.app, pawel, "mutation", "invitations.resend", input);
    expect(resent.data).toMatchObject({ revision: 1, status: "pending" });
    expect((await trpc(ctx.app, pawel, "mutation", "invitations.resend", input)).data).toEqual(resent.data);
    const replacement = await message(row.id);
    expect(replacement.token).not.toBe(original.token);
    expect((await redeem({ token: original.token })).statusCode).toBe(401);
    expect((await redeem({ invitationId: row.id, email: row.email, code: original.code })).statusCode).toBe(401);
    expect(
      (await trpc(ctx.app, pawel, "mutation", "invitations.revoke", { ...input, idempotencyKey: key() })).code,
    ).toBe("PRECONDITION_FAILED");
    const revoked = await trpc(ctx.app, pawel, "mutation", "invitations.revoke", {
      invitationId: row.id,
      expectedRevision: 1,
      idempotencyKey: key(),
    });
    expect(revoked.data).toMatchObject({ revision: 2, status: "revoked" });
    expect((await redeem({ token: replacement.token })).statusCode).toBe(401);
  });

  it("expires links and codes separately, and refuses a matching code for a different email", async () => {
    const row = await invitation("expiry-person@example.com");
    const email = await message(row.id);
    expect(
      (await redeem({ invitationId: row.id, email: "wrong-person@example.com", code: email.code })).statusCode,
    ).toBe(401);
    await ctx.db
      .update(schema.orgInvitations)
      .set({ codeExpiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.orgInvitations.id, row.id));
    expect((await redeem({ invitationId: row.id, email: row.email, code: email.code })).statusCode).toBe(401);
    await ctx.db
      .update(schema.orgInvitations)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.orgInvitations.id, row.id));
    expect((await redeem({ token: email.token })).statusCode).toBe(401);
  });

  it("restricts invitations and the dev outbox to organization admins, and never exposes another tenant's emails", async () => {
    const row = await invitation("private-outbox@example.com");
    expect((await trpc(ctx.app, sarah, "query", "invitations.list", {})).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, olga, "query", "invitations.list", {})).data).toEqual([]);
    for (const other of [sarah, olga]) {
      expect(
        (
          await trpc(ctx.app, other, "mutation", "invitations.resend", {
            invitationId: row.id,
            expectedRevision: 0,
            idempotencyKey: key(),
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect(
        (
          await trpc(ctx.app, other, "mutation", "invitations.revoke", {
            invitationId: row.id,
            expectedRevision: 0,
            idempotencyKey: key(),
          })
        ).code,
      ).toBe("NOT_FOUND");
      expect(
        (
          await trpc(ctx.app, other, "mutation", "invitations.create", {
            email: "no@example.com",
            projects: [{ projectId: lumen, role: "member" }],
            expectedRevision: 0,
            idempotencyKey: key(),
          })
        ).code,
      ).toBe("NOT_FOUND");
    }
    expect((await ctx.app.inject({ method: "GET", url: "/api/dev/outbox" })).statusCode).toBe(401);
    expect(
      (await ctx.app.inject({ method: "GET", url: "/api/dev/outbox", headers: { cookie: sarah.cookie } })).statusCode,
    ).toBe(404);
    const foreign = await ctx.app.inject({ method: "GET", url: "/api/dev/outbox", headers: { cookie: olga.cookie } });
    expect(foreign.statusCode).toBe(200);
    expect(foreign.json()).toEqual([]);
    const app = await buildApp({
      db: ctx.db,
      config: { ...loadConfig({ NODE_ENV: "test", WEB_ORIGIN: WEB }), devPasswords: false },
    });
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/dev/outbox", headers: { cookie: pawel.cookie } })).statusCode,
      ).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("keeps organization Viewers and external Guests read-only at the point of joining", async () => {
    const [account] = await ctx.db.select().from(schema.accounts).where(eq(schema.accounts.id, accountId));
    expect(
      (
        await trpc(ctx.app, pawel, "mutation", "invitations.create", {
          email: "bad-viewer@example.com",
          role: "viewer",
          projects: [{ projectId: lumen, role: "member" }],
          expectedRevision: account!.revision,
          idempotencyKey: key(),
        })
      ).code,
    ).toBe("BAD_REQUEST");
    const row = await invitation("outside-guest@example.com", {
      role: "viewer",
      guest: true,
      projects: [{ projectId: lumen, role: "guest" }],
    });
    const email = await message(row.id);
    const accepted = await redeem({ token: email.token });
    const guest = signedIn(accepted);
    const [membership] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(
        and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, accepted.json().userId)),
      );
    expect(membership).toMatchObject({ role: "viewer", guest: true });
    const projects = await trpc(ctx.app, guest, "query", "projects.list", {});
    expect(projects.data.map((project: { id: string }) => project.id)).toEqual([lumen]);
    expect((await trpc(ctx.app, guest, "query", "invitations.list", {})).code).toBe("NOT_FOUND");
  });
});
