import { schema, type Db } from "@veltic/db";
import type { AuthContext } from "@veltic/shared";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { fromNodeHeaders } from "better-auth/node";
import { bearer } from "better-auth/plugins";
import { APIError, createAuthMiddleware, getIP } from "better-auth/api";
import { instancePassword } from "@veltic/shared";
import { createHash } from "node:crypto";
import { passwordSigninEnabled } from "./passwords.ts";
import { takeLimit } from "./signin-auth.ts";
import { reservePasswordAttempt, resetPasswordBackoff } from "./password-backoff.ts";
import { and, asc, eq, lt } from "drizzle-orm";
import type { IncomingHttpHeaders } from "node:http";
import type { ApiConfig } from "./env.ts";
// Sign-in
import { passwordless } from "./signin-auth.ts";
// Native sign-in
import { nativeSignin } from "./native-signin.ts";

/* Better Auth with database sessions, so deleting a session revokes it everywhere. The
   bearer plugin lets the iOS app send the same session token as a header. */
export function createAuth(db: Db, config: ApiConfig) {
  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: {
        user: schema.user,
        session: schema.session,
        account: schema.authAccount,
        verification: schema.verification,
        deviceCode: schema.deviceCode,
      },
    }),
    secret: config.authSecret,
    baseURL: config.apiOrigin,
    basePath: "/api/auth",
    trustedOrigins: [config.webOrigin],
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12 },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (!["/sign-in/email", "/change-password", "/set-password", "/reset-password"].includes(ctx.path)) return;
        if (!(await passwordSigninEnabled(db, config)))
          throw new APIError("FORBIDDEN", { message: "Password sign-in is disabled for this instance." });
        if (!config.devPasswords) {
          const ip = getIP(ctx.headers ?? new Headers(), ctx.context.options) ?? "unknown";
          const key = createHash("sha256").update(`password:${ip}`).digest("hex");
          if (!(await takeLimit(db, key, 20)))
            throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Try again later." });
          if (ctx.path === "/sign-in/email") {
            const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
            if (!(await reservePasswordAttempt(db, config.authSecret, email)))
              throw new APIError("TOO_MANY_REQUESTS", { message: "Too many attempts. Try again later." });
          }
        }
        if (ctx.path !== "/sign-in/email") {
          const result = instancePassword.safeParse(ctx.body?.newPassword ?? ctx.body?.password);
          if (!result.success)
            throw new APIError("BAD_REQUEST", {
              message: result.error.issues[0]?.message ?? "Choose a stronger password.",
            });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-in/email" && ctx.context.newSession && !config.devPasswords) {
          const email = typeof ctx.body?.email === "string" ? ctx.body.email.trim().toLowerCase() : "";
          await resetPasswordBackoff(db, config.authSecret, email);
        }
      }),
    },
    // The Fastify edge overwrites this header with request.ip.
    advanced: {
      ipAddress: { ipAddressHeaders: ["x-veltic-client-ip"] },
      // Better Auth otherwise prepends __Secure-. Host cookies reject Domain attributes.
      ...(config.production
        ? {
            useSecureCookies: false,
            cookiePrefix: "__Host-veltic",
            defaultCookieAttributes: { secure: true, path: "/", httpOnly: true },
          }
        : {}),
    },
    // TODO: add Better Auth's passkey plugin when its separate dependency is reviewed.
    plugins: [bearer(), passwordless(db, config), nativeSignin(db, config)],
  });
}
export type Auth = ReturnType<typeof createAuth>;

/* The caller's identity comes only from the server session, never from input. */
export async function resolveAuth(auth: Auth, db: Db, headers: IncomingHttpHeaders): Promise<AuthContext | null> {
  if (/^Bearer (?:vlt_pat_|vh_)/i.test(headers.authorization ?? "")) return null;
  const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
  if (!session) return null;
  const [stored] = await db
    .select({ activeAccountId: schema.session.activeAccountId, lastActiveAt: schema.session.lastActiveAt })
    .from(schema.session)
    .where(eq(schema.session.id, session.session.id));
  if (!stored) return null;
  // Track activity separately from Better Auth's rolling expiry timestamp.
  if (stored.lastActiveAt.getTime() < Date.now() - 60_000)
    await db
      .update(schema.session)
      .set({ lastActiveAt: new Date() })
      .where(
        and(eq(schema.session.id, session.session.id), lt(schema.session.lastActiveAt, new Date(Date.now() - 60_000))),
      );
  if (stored?.activeAccountId) {
    const [selected] = await db
      .select({ accountId: schema.accountMembers.accountId })
      .from(schema.accountMembers)
      .where(
        and(
          eq(schema.accountMembers.userId, session.user.id),
          eq(schema.accountMembers.accountId, stored.activeAccountId),
        ),
      );
    if (selected) return { userId: session.user.id, accountId: selected.accountId, sessionId: session.session.id };
  }
  const [membership] = await db
    .select({ accountId: schema.accountMembers.accountId })
    .from(schema.accountMembers)
    .where(eq(schema.accountMembers.userId, session.user.id))
    .orderBy(asc(schema.accountMembers.createdAt))
    .limit(1);
  return membership
    ? { userId: session.user.id, accountId: membership.accountId, sessionId: session.session.id }
    : null;
}
