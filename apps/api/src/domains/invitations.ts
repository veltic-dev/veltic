import { requireOrgRole, requireProjectRole, schema, type Db, type Executor } from "@veltic/db";
import {
  acceptInvitationInput,
  acceptInvitationResult,
  contracts,
  invitationOutboxView,
  invitationProjects,
  invitationPublicContracts,
  invitationSessionContracts,
  notFound,
  staleRevision,
  VelticError,
  type InvitationView,
} from "@veltic/shared";
import { and, desc, eq, exists, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { resolveAuth, type Auth } from "../auth.ts";
import type { ApiConfig } from "../env.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const { accounts, accountMembers, orgInvitations, emailOutbox, projectMembers, user, session, operations } = schema;
type Row = typeof orgInvitations.$inferSelect;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const invalidInvitation = () =>
  new VelticError("UNAUTHORIZED", "This invitation or code is invalid or expired. Ask for a new invitation.");
const sameHash = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));

function view(row: Row): InvitationView {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    guest: row.guest,
    projects: invitationProjects.parse(row.projects),
    invitedByUserId: row.invitedByUserId,
    status: row.acceptedAt
      ? "accepted"
      : row.revokedAt
        ? "revoked"
        : row.expiresAt <= new Date()
          ? "expired"
          : "pending",
    expiresAt: row.expiresAt.toISOString(),
    codeExpiresAt: row.codeExpiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    revision: row.revision,
  };
}

function secrets(previousCodeHash?: string) {
  let code = String(randomInt(1_000_000)).padStart(6, "0");
  if (previousCodeHash) {
    while (digest(code) === previousCodeHash) code = String(randomInt(1_000_000)).padStart(6, "0");
  }
  return {
    token: randomBytes(32).toString("base64url"),
    code,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
    codeExpiresAt: new Date(Date.now() + 15 * 60_000),
  };
}

async function send(db: Executor, row: Row, issued: ReturnType<typeof secrets>) {
  const [account] = await db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, row.accountId));
  await db.insert(emailOutbox).values({
    accountId: row.accountId,
    invitationId: row.id,
    to: row.email,
    subject: `Join ${account!.name} on Veltic`,
    text: `You have been invited to ${account!.name}.\n\nOpen /join#token=${issued.token}\n\nOr enter code ${issued.code} for invitation ${row.id} with ${row.email}.\nThe code expires in 15 minutes; the link expires in 7 days.`,
  });
}

async function invitation(ctx: OpCtx, invitationId: string, expectedRevision: number) {
  await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
  const [row] = await ctx.db
    .select()
    .from(orgInvitations)
    .where(and(eq(orgInvitations.id, invitationId), eq(orgInvitations.accountId, ctx.accountId)))
    .for("update");
  if (!row) throw notFound("Invitation");
  if (row.revision !== expectedRevision) throw staleRevision("Invitation");
  if (row.acceptedAt || row.revokedAt) throw new VelticError("BAD_REQUEST", "This invitation is no longer pending.");
  return row;
}

export const invitationOps = {
  list: op(contracts.listInvitations, async (ctx) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    const rows = await ctx.db
      .select()
      .from(orgInvitations)
      .where(eq(orgInvitations.accountId, ctx.accountId))
      .orderBy(desc(orgInvitations.createdAt));
    return rows.map(view);
  }),
  create: op(contracts.createInvitation, async (ctx, input) => {
    const actor = await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    if (input.role === "billing" && actor.role !== "owner") throw notFound("Organization");
    if (
      input.guest &&
      (input.role !== "viewer" || !input.projects.length || input.projects.some((project) => project.role !== "guest"))
    )
      throw new VelticError(
        "BAD_REQUEST",
        "Invite guests as organization Viewers with Guest access to at least one project.",
      );
    if (
      input.role === "viewer" &&
      input.projects.some((project) => project.role === "admin" || project.role === "member")
    )
      throw new VelticError("BAD_REQUEST", "Organization Viewers can only join projects as Viewers or Guests.");
    for (const project of input.projects) await requireProjectRole(ctx.db, ctx, project.projectId, "admin");
    const [account] = await ctx.db.select().from(accounts).where(eq(accounts.id, ctx.accountId)).for("update");
    if (account!.revision !== input.expectedRevision) throw staleRevision("Organization");
    const [member] = await ctx.db
      .select({ userId: accountMembers.userId })
      .from(accountMembers)
      .innerJoin(user, eq(user.id, accountMembers.userId))
      .where(and(eq(accountMembers.accountId, ctx.accountId), sql`lower(${user.email}) = ${input.email}`));
    if (member) throw new VelticError("BAD_REQUEST", "This person is already an organization member.");
    const [pending] = await ctx.db
      .select({ id: orgInvitations.id })
      .from(orgInvitations)
      .where(
        and(
          eq(orgInvitations.accountId, ctx.accountId),
          eq(orgInvitations.email, input.email),
          isNull(orgInvitations.acceptedAt),
          isNull(orgInvitations.revokedAt),
          gt(orgInvitations.expiresAt, new Date()),
        ),
      );
    if (pending)
      throw new VelticError("BAD_REQUEST", "This person already has a pending invitation. Resend it instead.");
    const issued = secrets();
    const [row] = await ctx.db
      .insert(orgInvitations)
      .values({
        accountId: ctx.accountId,
        email: input.email,
        role: input.role,
        guest: input.guest,
        projects: input.projects,
        invitedByUserId: ctx.userId,
        tokenHash: digest(issued.token),
        codeHash: digest(issued.code),
        expiresAt: issued.expiresAt,
        codeExpiresAt: issued.codeExpiresAt,
      })
      .returning();
    await ctx.db
      .update(accounts)
      .set({ revision: account!.revision + 1 })
      .where(eq(accounts.id, ctx.accountId));
    await send(ctx.db, row!, issued);
    return view(row!);
  }),
  resend: op(contracts.resendInvitation, async (ctx, input) => {
    const row = await invitation(ctx, input.invitationId, input.expectedRevision);
    const actor = await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    if (row.role === "billing" && actor.role !== "owner") throw notFound("Invitation");
    for (const project of row.projects) await requireProjectRole(ctx.db, ctx, project.projectId, "admin");
    const issued = secrets(row.codeHash);
    const [updated] = await ctx.db
      .update(orgInvitations)
      .set({
        tokenHash: digest(issued.token),
        codeHash: digest(issued.code),
        expiresAt: issued.expiresAt,
        codeExpiresAt: issued.codeExpiresAt,
        failedAttempts: 0,
        revision: row.revision + 1,
      })
      .where(eq(orgInvitations.id, row.id))
      .returning();
    await send(ctx.db, updated!, issued);
    return view(updated!);
  }),
  revoke: op(contracts.revokeInvitation, async (ctx, input) => {
    const row = await invitation(ctx, input.invitationId, input.expectedRevision);
    const [updated] = await ctx.db
      .update(orgInvitations)
      .set({ revokedAt: new Date(), revision: row.revision + 1 })
      .where(eq(orgInvitations.id, row.id))
      .returning();
    return view(updated!);
  }),
};

export const invitationsRouter = t.router({
  list: asQuery(invitationOps.list),
  create: asMutation(invitationOps.create),
  resend: asMutation(invitationOps.resend),
  revoke: asMutation(invitationOps.revoke),
});

async function checkedInviter(db: Executor, row: Row) {
  const inviter = { accountId: row.accountId, userId: row.invitedByUserId };
  const actor = await requireOrgRole(db, inviter, ["owner", "admin"]);
  if (row.role === "billing" && actor.role !== "owner") throw invalidInvitation();
  for (const project of row.projects) await requireProjectRole(db, inviter, project.projectId, "admin");
}

async function preview(db: Db, input: ReturnType<typeof invitationPublicContracts.preview.input.parse>) {
  const row = await db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(orgInvitations)
      .where(
        "token" in input
          ? eq(orgInvitations.tokenHash, digest(input.token))
          : and(eq(orgInvitations.id, input.invitationId), eq(orgInvitations.email, input.email)),
      )
      .for("update");
    if (!found || found.acceptedAt || found.revokedAt || found.expiresAt <= new Date()) return null;
    if ("code" in input) {
      if (found.codeExpiresAt <= new Date() || found.failedAttempts >= 5) return null;
      if (!sameHash(found.codeHash, digest(input.code))) {
        await tx
          .update(orgInvitations)
          .set({ failedAttempts: found.failedAttempts + 1 })
          .where(eq(orgInvitations.id, found.id));
        return null;
      }
    }
    return found;
  });
  if (!row) throw invalidInvitation();
  try {
    await checkedInviter(db, row);
  } catch (error) {
    if (error instanceof VelticError && error.code === "NOT_FOUND") throw invalidInvitation();
    throw error;
  }
  const [account] = await db.select().from(accounts).where(eq(accounts.id, row.accountId));
  const [inviter] = await db.select({ name: user.name }).from(user).where(eq(user.id, row.invitedByUserId));
  const settings = (account!.settings ?? {}) as Record<string, unknown>;
  const identity = (settings.identity ?? settings) as Record<string, unknown>;
  const text = (key: string, fallback = "") =>
    typeof identity[key] === "string" ? (identity[key] as string) : fallback;
  const projects = [];
  for (const grant of row.projects) {
    const [project] = await db
      .select({ id: schema.projects.id, name: schema.projects.name })
      .from(schema.projects)
      .where(and(eq(schema.projects.id, grant.projectId), eq(schema.projects.accountId, row.accountId)));
    if (!project) throw invalidInvitation();
    projects.push({ ...project, role: grant.role });
  }
  return invitationPublicContracts.preview.output.parse({
    id: row.id,
    accountName: account!.name,
    accountMark: { color: text("color", "slate"), icon: text("icon"), image: text("image") },
    inviterName: inviter!.name,
    role: row.role,
    guest: row.guest,
    projects,
    expiresAt: row.expiresAt.toISOString(),
  });
}

export async function respondOwnInvitation(
  ctx: OpCtx,
  input: {
    invitationId: string;
    response: "accept" | "decline";
    expectedRevision: number;
  },
) {
  const [row] = await ctx.db
    .select()
    .from(orgInvitations)
    .innerJoin(
      user,
      and(eq(user.id, ctx.userId), eq(user.emailVerified, true), sql`lower(${user.email}) = ${orgInvitations.email}`),
    )
    .where(eq(orgInvitations.id, input.invitationId))
    .for("update", { of: orgInvitations });
  if (!row) throw notFound("Invitation");
  const invite = row.org_invitations;
  if (invite.revision !== input.expectedRevision) throw staleRevision("Invitation");
  if (invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) throw invalidInvitation();
  if (input.response === "accept") {
    await checkedInviter(ctx.db, invite);
    const [membership] = await ctx.db
      .insert(accountMembers)
      .values({ accountId: invite.accountId, userId: ctx.userId, role: invite.role, guest: invite.guest })
      .onConflictDoNothing()
      .returning();
    if (!membership) throw new VelticError("BAD_REQUEST", "You already belong to this organization.");
    for (const project of invite.projects)
      await ctx.db
        .insert(projectMembers)
        .values({ accountId: invite.accountId, projectId: project.projectId, userId: ctx.userId, role: project.role })
        .onConflictDoNothing();
  }
  await ctx.db
    .update(orgInvitations)
    .set({
      ...(input.response === "accept" ? { acceptedAt: new Date() } : { revokedAt: new Date() }),
      revision: invite.revision + 1,
    })
    .where(eq(orgInvitations.id, invite.id));
  const result = {
    accountId: invite.accountId,
    projectIds: input.response === "accept" ? invite.projects.map((p) => p.projectId) : [],
    response: input.response,
    revision: invite.revision + 1,
  };
  await ctx.db.insert(operations).values({
    accountId: invite.accountId,
    userId: ctx.userId,
    name: `invitations.${input.response}`,
    scope: "account",
    idempotencyKey: invite.id,
    requestHash: digest(invite.id),
    status: "done",
    result,
  });
  return result;
}

async function accept(db: Db, input: ReturnType<typeof acceptInvitationInput.parse>, ipAddress: string) {
  const result = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(orgInvitations)
      .where(
        "token" in input
          ? eq(orgInvitations.tokenHash, digest(input.token))
          : and(eq(orgInvitations.id, input.invitationId), eq(orgInvitations.email, input.email)),
      )
      .for("update");
    if (!row || row.acceptedAt || row.revokedAt || row.expiresAt <= new Date()) return null;
    if ("code" in input) {
      if (row.codeExpiresAt <= new Date() || row.failedAttempts >= 5) return null;
      if (!sameHash(row.codeHash, digest(input.code))) {
        await tx
          .update(orgInvitations)
          .set({ failedAttempts: row.failedAttempts + 1 })
          .where(eq(orgInvitations.id, row.id));
        return null;
      }
    }
    const inviter = { accountId: row.accountId, userId: row.invitedByUserId };
    try {
      const actor = await requireOrgRole(tx, inviter, ["owner", "admin"]);
      if (row.role === "billing" && actor.role !== "owner") return null;
      for (const project of row.projects) await requireProjectRole(tx, inviter, project.projectId, "admin");
    } catch (error) {
      if (error instanceof VelticError && error.code === "NOT_FOUND") return null;
      throw error;
    }
    let [person] = await tx
      .select()
      .from(user)
      .where(sql`lower(${user.email}) = ${row.email}`);
    if (!person) {
      [person] = await tx
        .insert(user)
        .values({ id: randomUUID(), name: row.email.split("@")[0]!, email: row.email, emailVerified: true })
        .onConflictDoNothing()
        .returning();
      if (!person)
        [person] = await tx
          .select()
          .from(user)
          .where(sql`lower(${user.email}) = ${row.email}`);
    }
    if (!person) return null;
    const [membership] = await tx
      .insert(accountMembers)
      .values({ accountId: row.accountId, userId: person.id, role: row.role, guest: row.guest })
      .onConflictDoNothing()
      .returning();
    if (!membership) return null;
    await tx.update(user).set({ emailVerified: true }).where(eq(user.id, person.id));
    for (const project of row.projects)
      await tx
        .insert(projectMembers)
        .values({ accountId: row.accountId, projectId: project.projectId, userId: person.id, role: project.role })
        .onConflictDoNothing();
    await tx
      .update(orgInvitations)
      .set({ acceptedAt: new Date(), revision: row.revision + 1 })
      .where(eq(orgInvitations.id, row.id));
    const token = randomBytes(32).toString("base64url");
    await tx.insert(session).values({
      id: randomUUID(),
      userId: person.id,
      token,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60_000),
      activeAccountId: row.accountId,
      ipAddress,
    });
    const approved = {
      accountId: row.accountId,
      userId: person.id,
      projectIds: row.projects.map((project) => project.projectId),
    };
    await tx.insert(operations).values({
      accountId: row.accountId,
      userId: person.id,
      name: "invitations.accept",
      scope: "account",
      idempotencyKey: row.id,
      requestHash: digest(row.id),
      status: "done",
      result: approved,
    });
    return { ...approved, token };
  });
  if (!result) throw invalidInvitation();
  return result;
}

export function registerInvitations(app: FastifyInstance, db: Db, auth: Auth, config: ApiConfig) {
  const previewContract = invitationPublicContracts.preview;
  app.post(
    previewContract.path,
    {
      schema: {
        operationId: previewContract.name,
        tags: ["invitations"],
        security: [],
        body: previewContract.input,
        response: { 200: previewContract.output },
      },
    },
    async (request, reply) => {
      if (request.headers.origin && ![config.webOrigin, config.apiOrigin].includes(request.headers.origin))
        throw invalidInvitation();
      reply.header("cache-control", "no-store");
      reply.header("referrer-policy", "no-referrer");
      return preview(db, previewContract.input.parse(request.body));
    },
  );
  const selectContract = invitationSessionContracts.selectAccount;
  app.post(
    selectContract.path,
    {
      schema: {
        operationId: selectContract.name,
        tags: ["invitations"],
        body: selectContract.input,
        response: { 200: selectContract.output },
      },
    },
    async (request, reply) => {
      if (request.headers.origin && ![config.webOrigin, config.apiOrigin].includes(request.headers.origin))
        throw invalidInvitation();
      const caller = await resolveAuth(auth, db, request.headers);
      if (!caller?.sessionId) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
      const { accountId } = selectContract.input.parse(request.body);
      const [membership] = await db
        .select()
        .from(accountMembers)
        .where(and(eq(accountMembers.accountId, accountId), eq(accountMembers.userId, caller.userId)));
      if (!membership) throw notFound("Organization");
      await db
        .update(session)
        .set({ activeAccountId: accountId })
        .where(and(eq(session.id, caller.sessionId), eq(session.userId, caller.userId)));
      reply.header("cache-control", "no-store");
      return { accountId };
    },
  );
  const redeem = async (request: FastifyRequest, reply: FastifyReply, input: unknown) => {
    if (request.headers.origin !== config.webOrigin) throw invalidInvitation();
    const result = await accept(db, acceptInvitationInput.parse(input), request.ip);
    const cookie = (await auth.$context).authCookies.sessionToken;
    const signature = createHmac("sha256", config.authSecret).update(result.token).digest("base64");
    reply.header(
      "set-cookie",
      `${cookie.name}=${encodeURIComponent(`${result.token}.${signature}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${cookie.attributes.secure ? "; Secure" : ""}`,
    );
    reply.header("cache-control", "no-store");
    reply.header("referrer-policy", "no-referrer");
    return acceptInvitationResult.parse(result);
  };
  app.post("/api/invitations/accept", (request, reply) => redeem(request, reply, request.body));
  app.get("/api/invitations/accept", async (request, reply) => {
    const token = (request.query as { token?: unknown }).token;
    reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
    return reply.redirect(
      `${config.webOrigin}/join${typeof token === "string" ? `#token=${encodeURIComponent(token)}` : ""}`,
    );
  });
  if (!config.devPasswords) return;
  app.get("/api/dev/outbox", async (request, reply) => {
    const caller = await resolveAuth(auth, db, request.headers);
    if (!caller) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
    // Sign-in secrets belong to the recipient, never to the organization's admins.
    let admin = true;
    try {
      await requireOrgRole(db, caller, ["owner", "admin"]);
    } catch (error) {
      if (!(error instanceof VelticError) || error.code !== "NOT_FOUND") throw error;
      admin = false;
    }
    reply.header("cache-control", "no-store");
    const rows = await db
      .select()
      .from(emailOutbox)
      .where(
        or(
          and(
            isNull(emailOutbox.invitationId),
            eq(emailOutbox.ownerUserId, caller.userId),
            exists(
              db
                .select({ userId: accountMembers.userId })
                .from(accountMembers)
                .where(
                  and(eq(accountMembers.userId, caller.userId), eq(accountMembers.accountId, emailOutbox.accountId)),
                ),
            ),
          ),
          admin ? and(eq(emailOutbox.accountId, caller.accountId), isNotNull(emailOutbox.invitationId)) : sql`false`,
        ),
      )
      .orderBy(desc(emailOutbox.createdAt))
      .limit(50);
    if (!admin && !rows.length) throw notFound("Outbox");
    return rows.map((row) =>
      invitationOutboxView.parse({
        ...row,
        text: row.text
          .replace("Open /api/", `Open ${config.apiOrigin}/api/`)
          .replace("Open /join", `Open ${config.webOrigin}/join`),
        createdAt: row.createdAt.toISOString(),
      }),
    );
  });
  app.addHook("onResponse", async (request) => {
    if (!request.url.includes("invitations")) return;
    const caller = await resolveAuth(auth, db, request.headers);
    if (!caller) return;
    const rows = await db
      .update(emailOutbox)
      .set({ loggedAt: new Date() })
      .where(
        and(
          eq(emailOutbox.accountId, caller.accountId),
          isNotNull(emailOutbox.invitationId),
          isNull(emailOutbox.loggedAt),
        ),
      )
      .returning();
    for (const email of rows)
      request.log.info(
        {
          to: email.to,
          subject: email.subject,
          text: email.text
            .replace("Open /api/", `Open ${config.apiOrigin}/api/`)
            .replace("Open /join", `Open ${config.webOrigin}/join`),
        },
        "Development email outbox",
      );
  });
}
