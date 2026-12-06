import { schema, type Db, type Executor } from "@veltic/db";
import { signinPublicContracts } from "@veltic/shared";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, formCsrfMiddleware, getIP } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ApiConfig } from "./env.ts";
import { pendingInvitations } from "./signin-invitations.ts";
import { canRequestSignin } from "./signin-policy.ts";

const { signinChallenges: challenges, signinRateLimits: limits, user, accountMembers, emailOutbox } = schema;
const WINDOW = 15 * 60_000;
const EXPIRY = 10 * 60_000;
const invalid = () =>
  new APIError("UNAUTHORIZED", { message: "This sign-in link or code is invalid or expired. Request a new email." });

// Atomic counters survive restarts and apply to unknown emails as well as members.
export async function takeLimit(db: Executor, key: string, max: number, windowMs = WINDOW) {
  const now = new Date();
  const [row] = await db
    .insert(limits)
    .values({ key, count: 1, expiresAt: new Date(now.getTime() + windowMs) })
    .onConflictDoUpdate({
      target: limits.key,
      set: {
        count: sql`case when ${limits.expiresAt} <= ${now} then 1 else ${limits.count} + 1 end`,
        expiresAt: sql`case when ${limits.expiresAt} <= ${now} then ${new Date(now.getTime() + windowMs)} else ${limits.expiresAt} end`,
      },
    })
    .returning();
  return row!.count <= max;
}

// Used by both the HTTP endpoint and the container admin command, inside a transaction.
export async function issueSigninLink(
  tx: Executor,
  config: ApiConfig,
  email: string,
  idempotencyKey: string = randomUUID(),
) {
  const hash = (value: string) => createHmac("sha256", config.authSecret).update(value).digest("hex");
  const equal = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
  const emailHash = hash(`email:${email}`);
  if (!(await canRequestSignin(tx, email, config))) return;
  // Serialize initial issuance too, before a challenge row exists.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${emailHash}, 0))`);
  const [reserved] = await tx
    .insert(limits)
    .values({
      key: hash(`request-key:${email}:${idempotencyKey}`),
      count: 1,
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
    })
    .onConflictDoNothing()
    .returning();
  if (!reserved) return;
  const [previous] = await tx.select().from(challenges).where(eq(challenges.emailHash, emailHash));
  const requestHash = hash(`request:${email}:${idempotencyKey}`);
  if (previous?.requestHash === requestHash) return;
  const [person] = await tx
    .select({ id: user.id, accountId: accountMembers.accountId })
    .from(user)
    .innerJoin(accountMembers, eq(accountMembers.userId, user.id))
    .where(sql`lower(${user.email}) = ${email}`)
    .orderBy(asc(accountMembers.createdAt))
    .limit(1);
  const id = randomUUID();
  const token = randomBytes(32).toString("base64url");
  let code = String(randomInt(1_000_000)).padStart(6, "0");
  if (previous) {
    while (equal(previous.codeHash, hash(`code:${email}:${code}`)))
      code = String(randomInt(1_000_000)).padStart(6, "0");
  }
  const issued = {
    id,
    accountId: person?.accountId ?? null,
    ownerUserId: person?.id ?? null,
    email,
    emailHash,
    requestHash,
    tokenHash: hash(`token:${token}`),
    codeHash: hash(`code:${email}:${code}`),
    failedAttempts: 0,
    consumedAt: null,
    expiresAt: new Date(Date.now() + EXPIRY),
    createdAt: new Date(),
    revision: (previous?.revision ?? -1) + 1,
  };
  await tx.insert(challenges).values(issued).onConflictDoUpdate({ target: challenges.emailHash, set: issued });
  const link = `${config.webOrigin}/sign-in#token=${encodeURIComponent(token)}`;
  await tx.insert(emailOutbox).values({
    accountId: person?.accountId ?? null,
    ownerUserId: person?.id ?? null,
    to: email,
    subject: "Sign in to Veltic",
    text: `Sign in to Veltic:\n${link}\n\nOr enter code ${code} with ${email}.\nThe link and code expire in 10 minutes. Using either one invalidates both.\nIf you did not request this email, you can ignore it.`,
  });
  return link;
}

export function passwordless(db: Db, config: ApiConfig) {
  const hash = (value: string) => createHmac("sha256", config.authSecret).update(value).digest("hex");
  const equal = (left: string, right: string) => timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
  const checkOrigin = (headers: Headers) => {
    const origin = headers.get("origin");
    if (
      (origin && origin !== config.webOrigin && origin !== config.apiOrigin) ||
      headers.get("sec-fetch-site") === "cross-site"
    )
      throw new APIError("FORBIDDEN", { message: "Untrusted sign-in origin." });
  };
  const allowed = async (phase: string, email: string, ip: string, emailMax: number, ipMax: number) => {
    // Always spend both counters, even if one limit has already been reached.
    const emailAllowed = await takeLimit(db, hash(`${phase}:email:${email}`), emailMax);
    const ipAllowed = await takeLimit(db, hash(`${phase}:ip:${ip}`), ipMax);
    const dailyAllowed = await takeLimit(
      db,
      hash(`${phase}:email-day:${email}`),
      phase === "verify" ? 20 : 10,
      24 * 60 * 60_000,
    );
    return emailAllowed && ipAllowed && dailyAllowed;
  };
  return {
    id: "veltic-passwordless",
    endpoints: {
      requestPasswordless: createAuthEndpoint(
        signinPublicContracts.request.authPath,
        {
          method: "POST",
          body: signinPublicContracts.request.input,
          requireHeaders: true,
          use: [formCsrfMiddleware],
          metadata: { noStore: true },
        },
        async (ctx) => {
          checkOrigin(ctx.headers);
          const startedAt = Date.now();
          const acknowledge = async () => {
            // Pad the shorter unknown-email and throttled paths to the same response floor.
            await delay(Math.max(0, 100 - (Date.now() - startedAt)));
            return ctx.json({ status: "ok" as const });
          };
          const { email, idempotencyKey } = ctx.body;
          const ip = getIP(ctx.headers, ctx.context.options) ?? "unknown";
          if (!(await allowed("request", email, ip, 3, 20))) return acknowledge();
          await db.transaction(async (tx) => {
            await issueSigninLink(tx, config, email, idempotencyKey);
          });
          return acknowledge();
        },
      ),
      verifyPasswordless: createAuthEndpoint(
        signinPublicContracts.verify.authPath,
        {
          method: "POST",
          body: signinPublicContracts.verify.input,
          requireHeaders: true,
          use: [formCsrfMiddleware],
          metadata: { noStore: true },
        },
        async (ctx) => {
          checkOrigin(ctx.headers);
          const input = ctx.body;
          const ip = getIP(ctx.headers, ctx.context.options) ?? "unknown";
          // Link guesses have no email; they still consume an IP budget.
          const withinLimits =
            "email" in input
              ? await allowed("verify", input.email, ip, 15, 50)
              : await takeLimit(db, hash(`verify:ip:${ip}`), 50);
          if (!withinLimits) throw invalid();
          const verified = await db.transaction(async (tx) => {
            const [candidate] = await tx
              .select()
              .from(challenges)
              .where(
                "token" in input
                  ? eq(challenges.tokenHash, hash(`token:${input.token}`))
                  : eq(challenges.emailHash, hash(`email:${input.email}`)),
              );
            if (!candidate) return null;
            await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${candidate.emailHash}, 0))`);
            const [row] = await tx.select().from(challenges).where(eq(challenges.id, candidate.id)).for("update");
            if (!row || row.consumedAt || row.expiresAt <= new Date() || row.failedAttempts >= 5) return null;
            if ("code" in input && !equal(row.codeHash, hash(`code:${input.email}:${input.code}`))) {
              await tx
                .update(challenges)
                .set({ failedAttempts: row.failedAttempts + 1, revision: row.revision + 1 })
                .where(eq(challenges.id, row.id));
              return null;
            }
            let [person] = await tx
              .select()
              .from(user)
              .where(row.ownerUserId ? eq(user.id, row.ownerUserId) : sql`lower(${user.email}) = ${row.email}`)
              .for("update");
            const email = person?.email.toLowerCase() ?? row.email;
            if (!email || hash(`email:${email}`) !== row.emailHash) return null;
            if ("token" in input && !(await takeLimit(tx, hash(`verify:email:${email}`), 15))) return null;
            if (row.ownerUserId && row.accountId) {
              const [member] = await tx
                .select({ id: accountMembers.userId })
                .from(accountMembers)
                .where(and(eq(accountMembers.userId, row.ownerUserId), eq(accountMembers.accountId, row.accountId)));
              if (!person || !member) return null;
            }
            if (!person) {
              [person] = await tx
                .insert(user)
                .values({ id: randomUUID(), name: email.split("@")[0]!, email, emailVerified: true })
                .onConflictDoNothing()
                .returning();
              if (!person)
                [person] = await tx
                  .select()
                  .from(user)
                  .where(sql`lower(${user.email}) = ${email}`)
                  .for("update");
            }
            if (!person) return null;
            const [membership] = await tx
              .select()
              .from(accountMembers)
              .where(eq(accountMembers.userId, person.id))
              .orderBy(asc(accountMembers.createdAt))
              .limit(1);
            let accountId = row.accountId ?? membership?.accountId;
            const createdAccount = !accountId;
            if (!accountId) {
              const [account] = await tx
                .insert(schema.accounts)
                .values({ name: `${person.name}'s organization`, slug: `org-${randomUUID()}`, ownerUserId: person.id })
                .returning();
              accountId = account!.id;
              await tx.insert(accountMembers).values({ accountId, userId: person.id, role: "owner" });
            }
            await tx
              .update(emailOutbox)
              .set({ accountId, ownerUserId: person.id })
              .where(and(eq(emailOutbox.to, email), isNull(emailOutbox.accountId), isNull(emailOutbox.ownerUserId)));
            await tx
              .update(challenges)
              .set({ accountId, ownerUserId: person.id, consumedAt: new Date(), revision: row.revision + 1 })
              .where(and(eq(challenges.id, row.id), isNull(challenges.consumedAt)));
            if (!person.emailVerified) {
              // An unverified password must not retain access after email ownership is proven.
              await tx.delete(schema.authAccount).where(eq(schema.authAccount.userId, person.id));
              await tx.delete(schema.session).where(eq(schema.session.userId, person.id));
              await tx.update(user).set({ emailVerified: true }).where(eq(user.id, person.id));
            }
            return { userId: person.id, createdAccount };
          });
          if (!verified) throw invalid();
          const { userId, createdAccount } = verified;
          const person = await ctx.context.internalAdapter.findUserById(userId);
          if (!person) throw invalid();
          // Commit the single-use consume before minting a normal Better Auth session.
          // A failed session write requires a new email, and can never replay a credential.
          const session = await ctx.context.internalAdapter.createSession(userId);
          if (!session)
            throw new APIError("INTERNAL_SERVER_ERROR", { message: "Could not create session. Request a new email." });
          const invitations = await pendingInvitations(db, userId);
          await setSessionCookie(ctx, { session, user: person });
          return ctx.json({ token: session.token, createdAccount, pendingInvitations: invitations });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
