import { schema, type Executor } from "@veltic/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publicInvitationContracts, sessionInvitationContracts } from "../src/registry.ts";
import { publicInvitationFixtures, sessionInvitationFixtures } from "./fixtures/invitations.ts";
import { loadIds } from "./fixtures/env.ts";
import { key, signIn, startApp, trpc, v1, WEB, type Session } from "./helpers.ts";

let ctx: Awaited<ReturnType<typeof startApp>>;
let pawel: Session, sarah: Session, olga: Session, viewer: Session;
let ids: Awaited<ReturnType<typeof loadIds>>;
let accountId: string;
const query = (session: Session, name: string, input = {}) => trpc(ctx.app, session, "query", name, input);
const mutate = (session: Session, name: string, input: object) =>
  trpc(ctx.app, session, "mutation", name, { ...input, idempotencyKey: key() });

beforeAll(async () => {
  ctx = await startApp();
  [pawel, sarah, olga, viewer] = await Promise.all([
    signIn(ctx.app, "pawel"),
    signIn(ctx.app, "sarah"),
    signIn(ctx.app, "olga"),
    signIn(ctx.app, "viewer"),
  ]);
  ids = await loadIds(ctx.app, pawel, sarah);
  accountId = (await query(pawel, "account.me")).data.accountId;
});
afterAll(() => ctx?.stop());

async function invite(email: string) {
  const visibility = (await query(pawel, "teams.spendVisibility")).data;
  const created = await mutate(pawel, "invitations.create", {
    email,
    role: "member",
    projects: [{ projectId: ids.lumen, role: "member" }],
    expectedRevision: visibility.revision,
  });
  expect(created.status, created.message).toBe(200);
  const [message] = await ctx.db
    .select()
    .from(schema.emailOutbox)
    .where(eq(schema.emailOutbox.invitationId, created.data.id));
  return {
    ...created.data,
    token: message!.text.match(/token=([^\s]+)/)![1]!,
    code: message!.text.match(/code (\d{6})/)![1]!,
  };
}
const preview = (token: string, origin = WEB) =>
  ctx.app.inject({
    method: "POST",
    url: "/api/invitations/preview",
    headers: { origin },
    payload: { token },
  });

describe("project people", () => {
  it("returns effective project roles and only the teams granting that project", async () => {
    const [team] = await ctx.db.insert(schema.teams).values({ accountId, name: "Design team" }).returning();
    await ctx.db.insert(schema.teamMembers).values([
      { accountId, teamId: team!.id, userId: "user_sarah" },
      { accountId, teamId: team!.id, userId: "user_viewer" },
    ]);
    await ctx.db
      .insert(schema.teamProjects)
      .values({ accountId, teamId: team!.id, projectId: ids.ferryman, role: "member" });
    const roster = await query(pawel, "teams.projectPeople", { projectId: ids.ferryman });
    expect(roster.status, roster.message).toBe(200);
    expect(roster.data.canManage).toBe(true);
    expect(roster.data.members).toContainEqual(
      expect.objectContaining({
        userId: "user_sarah",
        role: "member",
        directRole: null,
        viaTeams: [{ id: team!.id, name: "Design team", role: "member" }],
      }),
    );
    expect(roster.data.members).toContainEqual(expect.objectContaining({ userId: "user_viewer", role: "viewer" }));
    const inherited = await query(sarah, "teams.projectPeople", { projectId: ids.ferryman });
    expect(inherited.data.canManage).toBe(false);
    expect((await query(viewer, "teams.projectPeople", { projectId: ids.ferryman })).data.canManage).toBe(false);
    expect(JSON.stringify(roster.data)).not.toMatch(/workspace|prompt|model|usage|agentName/);
    await ctx.db.delete(schema.teams).where(eq(schema.teams.id, team!.id));
  });

  it("requires project membership over both transports and exposes no unrelated organization members", async () => {
    for (const session of [sarah, olga]) {
      expect((await query(session, "teams.projectPeople", { projectId: ids.ferryman })).code).toBe("NOT_FOUND");
      expect((await v1(ctx.app, session, "GET", `/v1/projects/${ids.ferryman}/people`)).status).toBe(404);
    }
    const roster = await query(sarah, "teams.projectPeople", { projectId: ids.lumen });
    expect(roster.status).toBe(200);
    expect(roster.data.members.some((person: { email: string }) => person.email === "olga@example.com")).toBe(false);
  });
});

describe("joining invitations", () => {
  it("previews a valid token without consuming it or disclosing credentials and rejects other origins", async () => {
    for (const contract of Object.values(publicInvitationContracts))
      expect(publicInvitationFixtures).toHaveProperty(contract.name);
    const row = await invite("join-preview@example.com");
    const result = await preview(row.token);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toMatchObject({
      inviterName: "Pawel",
      accountName: "Larkspur",
      role: "member",
      projects: [{ id: ids.lumen, name: "Lumen", role: "member" }],
    });
    expect(result.headers["cache-control"]).toBe("no-store");
    expect(result.json()).not.toHaveProperty("email");
    expect(result.body).not.toContain(row.token);
    expect((await preview(row.token)).statusCode).toBe(200);
    expect((await preview(row.token, "https://other.example")).statusCode).toBe(401);
    expect((await preview("invalid-invitation-token-with-32-characters")).statusCode).toBe(401);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/api/invitations/accept",
          headers: { origin: WEB },
          payload: { token: row.token },
        })
      ).statusCode,
    ).toBe(200);
    expect((await preview(row.token)).statusCode).toBe(401);
  });

  it("keeps previews unavailable after expiry, revocation or lost inviter authority", async () => {
    const expired = await invite("preview-expired@example.com");
    await ctx.db
      .update(schema.orgInvitations)
      .set({ expiresAt: new Date(Date.now() - 1) })
      .where(eq(schema.orgInvitations.id, expired.id));
    expect((await preview(expired.token)).statusCode).toBe(401);
    const revoked = await invite("preview-revoked@example.com");
    await mutate(pawel, "invitations.revoke", { invitationId: revoked.id, expectedRevision: revoked.revision });
    expect((await preview(revoked.token)).statusCode).toBe(401);
    const unauthorized = await invite("preview-inviter@example.com");
    await ctx.db
      .update(schema.orgInvitations)
      .set({ invitedByUserId: "user_sarah" })
      .where(eq(schema.orgInvitations.id, unauthorized.id));
    expect((await preview(unauthorized.token)).statusCode).toBe(401);
  });

  it("previews a code without consuming it and shares the five-attempt limit with acceptance", async () => {
    const row = await invite("join-code-preview@example.com");
    const credentials = { invitationId: row.id, email: row.email, code: row.code };
    const inspect = (payload = credentials) =>
      ctx.app.inject({ method: "POST", url: "/api/invitations/preview", payload });
    expect((await inspect()).statusCode).toBe(200);
    expect((await inspect()).statusCode).toBe(200);
    const wrong = { ...credentials, code: row.code === "000000" ? "111111" : "000000" };
    for (let attempt = 0; attempt < 5; attempt++) expect((await inspect(wrong)).statusCode).toBe(401);
    expect((await inspect()).statusCode).toBe(401);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/api/invitations/accept",
          headers: { origin: WEB },
          payload: credentials,
        })
      ).statusCode,
    ).toBe(401);
    expect((await preview(row.token)).statusCode).toBe(200);
    const valid = await invite("join-code-consume@example.com");
    const code = { invitationId: valid.id, email: valid.email, code: valid.code };
    expect((await inspect(code)).statusCode).toBe(200);
    expect(
      (
        await ctx.app.inject({
          method: "POST",
          url: "/api/invitations/accept",
          headers: { origin: WEB },
          payload: code,
        })
      ).statusCode,
    ).toBe(200);
  });

  it("selects only existing memberships, requires a session and rejects untrusted origins", async () => {
    for (const contract of Object.values(sessionInvitationContracts))
      expect(sessionInvitationFixtures).toHaveProperty(contract.name);
    const select = (session: Session | null, origin = WEB) =>
      ctx.app.inject({
        method: "POST",
        url: "/api/invitations/select-account",
        headers: { origin, ...(session ? { cookie: session.cookie } : {}) },
        payload: { accountId },
      });
    expect((await select(null)).statusCode).toBe(401);
    expect((await select(olga)).statusCode).toBe(404);
    expect((await select(pawel, "https://other.example")).statusCode).toBe(401);
    expect((await select(pawel)).json()).toEqual({ accountId });
    expect((await select(pawel)).json()).toEqual({ accountId });
  });

  it("declines only the verified recipient's invitation, checks revisions and safely replays", async () => {
    const row = await invite("olga@example.com");
    const input = { invitationId: row.id, response: "decline", expectedRevision: row.revision, idempotencyKey: key() };
    for (const other of [pawel, sarah])
      expect((await trpc(ctx.app, other, "mutation", "signin.respondInvitation", input)).code).toBe("NOT_FOUND");
    expect((await trpc(ctx.app, null, "mutation", "signin.respondInvitation", input)).code).toBe("UNAUTHORIZED");
    expect(
      (await mutate(olga, "signin.respondInvitation", { ...input, expectedRevision: row.revision + 1 })).code,
    ).toBe("PRECONDITION_FAILED");
    const declined = await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input);
    expect(declined.data).toMatchObject({ accountId, response: "decline", revision: row.revision + 1, projectIds: [] });
    expect((await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input)).data).toEqual(declined.data);
    expect((await query(olga, "signin.pendingInvitations")).data).toEqual([]);
    expect((await preview(row.token)).statusCode).toBe(401);
    expect(
      await ctx.db
        .select()
        .from(schema.accountMembers)
        .where(and(eq(schema.accountMembers.accountId, accountId), eq(schema.accountMembers.userId, "user_olga"))),
    ).toHaveLength(0);
  });

  it("joins using verified identity without invitation credentials and rechecks identity before replay", async () => {
    const row = await invite("olga@example.com");
    const input = { invitationId: row.id, response: "accept", expectedRevision: row.revision, idempotencyKey: key() };
    await ctx.db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, "user_olga"));
    expect((await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input)).code).toBe("NOT_FOUND");
    await ctx.db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, "user_olga"));
    const joined = await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input);
    expect(joined.status, joined.message).toBe(200);
    expect(joined.data).toMatchObject({ accountId, response: "accept", projectIds: [ids.lumen] });
    expect((await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input)).data).toEqual(joined.data);
    expect(
      await ctx.db
        .select()
        .from(schema.projectMembers)
        .where(and(eq(schema.projectMembers.projectId, ids.lumen), eq(schema.projectMembers.userId, "user_olga"))),
    ).toHaveLength(1);
    await ctx.db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, "user_olga"));
    expect((await trpc(ctx.app, olga, "mutation", "signin.respondInvitation", input)).code).toBe("NOT_FOUND");
    await ctx.db.update(schema.user).set({ emailVerified: true }).where(eq(schema.user.id, "user_olga"));
    const otherSession = await signIn(ctx.app, "olga");
    const selected = await ctx.app.inject({
      method: "POST",
      url: "/api/invitations/select-account",
      headers: { cookie: olga.cookie, origin: WEB },
      payload: { accountId },
    });
    expect(selected.statusCode, selected.body).toBe(200);
    expect((await query(olga, "account.me")).data.accountId).toBe(accountId);
    expect((await query(otherSession, "account.me")).data.accountId).not.toBe(accountId);
  });
});

describe("organization report boundaries", () => {
  it("excludes private and unknown actions even if old ledger rows carry a shared scope", async () => {
    const privateActions = [
      "account.updatePrefs",
      "settings.updateProfile",
      "settings.saveAutomation",
      "settings.saveRole",
      "settings.connectAi",
      "settings.startTarget",
      "agents.pause",
      "repos.saveStartupCommands",
      "integrations.linkAccount",
      "future.unclassified",
    ];
    await ctx.db.insert(schema.operations).values(
      privateActions.map((name) => ({
        accountId,
        userId: "user_sarah",
        name,
        scope: "account" as const,
        status: "done" as const,
        idempotencyKey: key(),
        requestHash: key(),
        result: { private: "private agent prompt" },
      })),
    );
    await ctx.db.insert(schema.operations).values({
      accountId,
      userId: "user_sarah",
      name: "settings.saveInstructions",
      scope: "owner",
      projectId: ids.lumen,
      status: "done",
      idempotencyKey: key(),
      requestHash: key(),
      result: { private: "private instructions" },
    });
    const audit = await query(pawel, "teams.audit", { actor: "user_sarah", limit: 100 });
    expect(audit.status, audit.message).toBe(200);
    expect(audit.data.items).toEqual([]);
    expect((await query(pawel, "teams.audit", { kind: "account.updatePrefs" })).data.items).toEqual([]);
    expect((await query(pawel, "teams.audit", { kind: "invitations.accept" })).data.items.length).toBeGreaterThan(0);
  });

  it("names every authorized spend group without requiring the billing role to manage teams", async () => {
    const [team] = await ctx.db.insert(schema.teams).values({ accountId, name: "Spend report team" }).returning();
    const [billing] = await ctx.db
      .insert(schema.user)
      .values({
        id: "user_people_billing",
        name: "Billing reader",
        email: "people-billing@example.com",
        emailVerified: true,
      })
      .returning();
    await ctx.db.insert(schema.accountMembers).values({ accountId, userId: billing!.id, role: "billing" });
    const [billingSession] = await ctx.db
      .insert(schema.session)
      .values({
        id: key(),
        userId: billing!.id,
        token: key(),
        activeAccountId: accountId,
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    const report = await v1(ctx.app, { token: billingSession!.token }, "GET", "/v1/organization/spend");
    expect(report.status).toBe(200);
    expect(report.body.members).toContainEqual(expect.objectContaining({ id: "user_sarah", name: "Sarah" }));
    expect(report.body.projects).toContainEqual(expect.objectContaining({ id: ids.ferryman, name: "Ferryman" }));
    expect(report.body.teams).toContainEqual(expect.objectContaining({ id: team!.id, name: "Spend report team" }));
    expect((await v1(ctx.app, { token: billingSession!.token }, "GET", "/v1/teams")).status).toBe(404);
    expect(JSON.stringify(report.body)).not.toMatch(/workspaceName|prompt|agentName/);
  });
});

describe("organization realtime privacy", () => {
  it("sends spend invalidations only to billing readers while totals are visible", async () => {
    await ctx.db.insert(schema.user).values([
      { id: "user_people_admin", name: "People admin", email: "people-admin@example.com", emailVerified: true },
      {
        id: "user_people_admin_guest",
        name: "Outside admin",
        email: "people-admin-guest@example.com",
        emailVerified: true,
      },
    ]);
    await ctx.db.insert(schema.accountMembers).values([
      { accountId, userId: "user_people_admin", role: "admin" },
      { accountId, userId: "user_people_admin_guest", role: "admin", guest: true },
    ]);
    const members = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.accountId, accountId));
    const readers = members.filter((member) => !member.guest && ["owner", "admin", "billing"].includes(member.role));
    const emitSpend = (db: Executor = ctx.db) =>
      db
        .insert(schema.memberSpend)
        .values({ accountId, ownerUserId: "user_sarah", projectId: ids.lumen, amount: 0.25 });
    await ctx.db.transaction(async (db) => {
      await db.delete(schema.realtimePending);
      await emitSpend(db);
      const pending = await db.select().from(schema.realtimePending);
      expect(pending.map((event) => event.ownerUserId).sort()).toEqual(readers.map((member) => member.userId).sort());
      expect(
        pending.every(
          (event) =>
            event.accountId === accountId &&
            event.scopeKey === `${accountId}:account:${event.ownerUserId}` &&
            event.topic === "member_spend" &&
            event.sourceSeq === null,
        ),
      ).toBe(true);
    });
    const [billingSession] = await ctx.db
      .select()
      .from(schema.session)
      .where(eq(schema.session.userId, "user_people_billing"));
    const billing = { token: billingSession!.token };
    expect((await v1(ctx.app, billing, "GET", `/v1/workspaces/${ids.sarahLumen}/settings`)).status).toBe(404);
    expect((await v1(ctx.app, billing, "GET", "/v1/organization/audit")).status).toBe(404);
    const visibility = (await query(pawel, "teams.spendVisibility")).data;
    const hidden = await mutate(pawel, "teams.setSpendVisibility", {
      showMemberSpend: false,
      expectedRevision: visibility.revision,
    });
    expect(hidden.status).toBe(200);
    await ctx.db.delete(schema.realtimePending);
    await emitSpend();
    expect(await ctx.db.select().from(schema.realtimePending)).toEqual([]);
    expect((await v1(ctx.app, billing, "GET", "/v1/organization/spend")).status).toBe(404);
    await mutate(pawel, "teams.setSpendVisibility", { showMemberSpend: true, expectedRevision: hidden.data.revision });
  });

  it("emits audit invalidations only for completed, explicitly classified shared actions", async () => {
    // Keep trigger assertions ahead of the background projector.
    await ctx.db.transaction(async (db) => {
      const invalid = [
        { name: "agents.pause", scope: "owner", projectId: ids.lumen },
        { name: "agents.pause", scope: "project", projectId: ids.lumen },
        { name: "account.updatePrefs", scope: "account", projectId: null },
        { name: "settings.saveAutomation", scope: "account", projectId: null },
        { name: "settings.saveRole", scope: "account", projectId: null },
        { name: "future.unclassified", scope: "project", projectId: ids.lumen },
        { name: "board.merge", scope: "project", projectId: null },
        { name: "board.merge", scope: "account", projectId: ids.lumen },
        { name: "teams.create", scope: "project", projectId: ids.lumen },
        { name: "teams.create", scope: "owner", projectId: null },
      ] as const;
      await db.delete(schema.realtimePending);
      await db.insert(schema.operations).values(
        invalid.map((operation) => ({
          ...operation,
          accountId,
          userId: "user_sarah",
          status: "done" as const,
          idempotencyKey: key(),
          requestHash: key(),
          result: { private: "private agent name and prompt" },
        })),
      );
      const [pendingOperation] = await db
        .insert(schema.operations)
        .values({
          accountId,
          userId: "user_pawel",
          name: "teams.update",
          scope: "account",
          status: "pending",
          idempotencyKey: key(),
          requestHash: key(),
        })
        .returning();
      expect(await db.select().from(schema.realtimePending)).toEqual([]);
      await db
        .update(schema.operations)
        .set({ status: "done", result: { private: "not included in invalidation" } })
        .where(eq(schema.operations.id, pendingOperation!.id));
      const readers = await db
        .select()
        .from(schema.accountMembers)
        .where(
          and(
            eq(schema.accountMembers.accountId, accountId),
            eq(schema.accountMembers.guest, false),
            inArray(schema.accountMembers.role, ["owner", "admin"]),
          ),
        );
      const expectAdminEvents = async () => {
        const pending = await db.select().from(schema.realtimePending);
        expect(pending.map((event) => event.ownerUserId).sort()).toEqual(readers.map((member) => member.userId).sort());
        expect(
          pending.every(
            (event) =>
              event.accountId === accountId &&
              event.scopeKey === `${accountId}:account:${event.ownerUserId}` &&
              event.topic === "audit" &&
              event.sourceSeq === null,
          ),
        ).toBe(true);
      };
      await expectAdminEvents();
      await db.delete(schema.realtimePending);
      await db
        .update(schema.operations)
        .set({ result: { private: "changed result" } })
        .where(eq(schema.operations.id, pendingOperation!.id));
      expect(await db.select().from(schema.realtimePending)).toEqual([]);
      for (const name of ["board.merge", "product.forget", "product.proposeJourneys"]) {
        await db.delete(schema.realtimePending);
        await db.insert(schema.operations).values({
          accountId,
          userId: "user_pawel",
          name,
          scope: "project",
          projectId: ids.lumen,
          status: "done",
          idempotencyKey: key(),
          requestHash: key(),
          result: { private: "not included in invalidation" },
        });
        await expectAdminEvents();
      }
    });
  });

  it("notifies invitation admins and only the verified recipient's other account scopes", async () => {
    const [other] = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(
        and(eq(schema.accountMembers.userId, "user_olga"), sql`${schema.accountMembers.accountId} <> ${accountId}`),
      );
    await ctx.db.insert(schema.user).values([
      {
        id: "user_people_recipient",
        name: "Invited reader",
        email: "people-realtime@example.com",
        emailVerified: true,
      },
      {
        id: "user_people_unrelated",
        name: "Unrelated reader",
        email: "people-unrelated@example.com",
        emailVerified: true,
      },
    ]);
    await ctx.db.insert(schema.accountMembers).values([
      { accountId: other!.accountId, userId: "user_people_recipient", role: "member" },
      { accountId: other!.accountId, userId: "user_people_unrelated", role: "member" },
    ]);
    await ctx.db.delete(schema.realtimePending);
    const previous = new Set(
      (
        await ctx.db
          .select()
          .from(schema.realtimeEvents)
          .where(
            and(eq(schema.realtimeEvents.accountId, other!.accountId), eq(schema.realtimeEvents.topic, "invitation")),
          )
      ).map((event) => `${event.scopeKey}:${event.cursor}`),
    );
    const beforeInvite = new Set(
      (await ctx.db.select().from(schema.realtimeEvents)).map((event) => `${event.scopeKey}:${event.cursor}`),
    );
    const row = await invite("people-realtime@example.com");
    await ctx.db.execute(sql`select realtime_flush()`);
    const pending = (await ctx.db.select().from(schema.realtimeEvents)).filter(
      (event) => !beforeInvite.has(`${event.scopeKey}:${event.cursor}`),
    );
    const external = pending.filter((event) => event.accountId === other!.accountId);
    expect(
      external.map((event) => ({ scopeKey: event.scopeKey, ownerUserId: event.ownerUserId, topic: event.topic })),
    ).toEqual([
      {
        scopeKey: `${other!.accountId}:account:user_people_recipient`,
        ownerUserId: "user_people_recipient",
        topic: "invitation",
      },
    ]);
    const sourceMembers = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.accountId, accountId));
    const sourceEvents = pending.filter((event) => event.accountId === accountId && event.topic === "org_invitations");
    expect(sourceEvents.map((event) => event.ownerUserId).sort()).toEqual(
      sourceMembers.map((member) => member.userId).sort(),
    );
    expect(pending.every((event) => event.scopeKey.includes(":account:"))).toBe(true);
    await ctx.db.execute(sql`select realtime_flush()`);
    const retained = await ctx.db
      .select()
      .from(schema.realtimeEvents)
      .where(and(eq(schema.realtimeEvents.accountId, other!.accountId), eq(schema.realtimeEvents.topic, "invitation")));
    const newEvents = retained.filter((event) => !previous.has(`${event.scopeKey}:${event.cursor}`));
    expect(newEvents.length).toBeGreaterThan(0);
    expect(newEvents.every((event) => event.ownerUserId === "user_people_recipient")).toBe(true);
    await ctx.db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, "user_people_recipient"));
    await ctx.db.delete(schema.realtimePending);
    await mutate(pawel, "invitations.resend", { invitationId: row.id, expectedRevision: row.revision });
    expect(
      await ctx.db.select().from(schema.realtimePending).where(eq(schema.realtimePending.accountId, other!.accountId)),
    ).toEqual([]);
  });

  it("keeps policy and account changes in existing members' account logs", async () => {
    const members = await ctx.db
      .select()
      .from(schema.accountMembers)
      .where(eq(schema.accountMembers.accountId, accountId));
    await ctx.db.delete(schema.realtimePending);
    const topics = ["accounts", "sandbox_policies"];
    const previous = new Set(
      (await ctx.db.select().from(schema.realtimeEvents).where(inArray(schema.realtimeEvents.topic, topics))).map(
        (event) => `${event.scopeKey}:${event.cursor}`,
      ),
    );
    const current = (await query(pawel, "sandboxes.policy")).data;
    expect(
      (
        await mutate(pawel, "sandboxes.setPolicy", {
          policy: { allowedHosts: ["api.example.com"], allowWorkspaceExtensions: true },
          expectedRevision: current.revision,
        })
      ).status,
    ).toBe(200);
    await ctx.db
      .update(schema.accounts)
      .set({ revision: sql`${schema.accounts.revision} + 1` })
      .where(eq(schema.accounts.id, accountId));
    await ctx.db.execute(sql`select realtime_flush()`);
    const events = (
      await ctx.db.select().from(schema.realtimeEvents).where(inArray(schema.realtimeEvents.topic, topics))
    ).filter((event) => !previous.has(`${event.scopeKey}:${event.cursor}`));
    expect(events.length).toBeGreaterThan(0);
    expect(
      events.every(
        (event) => event.accountId === accountId && event.scopeKey === `${accountId}:account:${event.ownerUserId}`,
      ),
    ).toBe(true);
    for (const topic of topics)
      expect(
        [...new Set(events.filter((event) => event.topic === topic).map((event) => event.ownerUserId))].sort(),
      ).toEqual(members.map((member) => member.userId).sort());
    const audit = await query(pawel, "teams.audit", { kind: "sandboxes.setPolicy" });
    expect(audit.data.items).toHaveLength(1);
  });
});
