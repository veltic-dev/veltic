import { schema, type Db, type Executor } from "@veltic/db";
import { deviceAuthContracts, formatDeviceCode } from "@veltic/shared";
import { APIError, createAuthEndpoint, createAuthMiddleware, getIP, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { deviceAuthorization } from "better-auth/plugins";
import type { DeviceAuthorizationGrant } from "better-auth/plugins/device-authorization";
import { and, asc, eq, gt, lt } from "drizzle-orm";
import { randomInt } from "node:crypto";
import type { ApiConfig } from "./env.ts";
import { takeLimit } from "./signin-auth.ts";

const phoneClients = new Set(["veltic-ios", "veltic-pwa"]);
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export async function cleanupDeviceCodes(db: Executor) {
  await db.delete(schema.deviceCode).where(lt(schema.deviceCode.expiresAt, new Date()));
}

export function nativeSignin(db: Db, config: ApiConfig) {
  const grant: DeviceAuthorizationGrant<Record<never, never>, { requestedIp?: string; requestedAt?: string }> = {
    requestSchemaFields: {},
    deviceCodeSchemaFields: {
      accountId: { type: "string", required: false },
      requestedIp: { type: "string", required: false },
      requestedAt: { type: "date", required: false },
    },
    authorizeRequest: async ({ ctx, request }) => {
      const ip = getIP(ctx.headers ?? new Headers(), ctx.context.options) ?? "unknown";
      if (!(await takeLimit(db, `device-code:${ip}`, 10, 60_000)))
        throw new APIError("TOO_MANY_REQUESTS", {
          error: "slow_down",
          error_description: "Too many code requests. Try again in a minute.",
        });
      if (!request.client_id || !phoneClients.has(request.client_id))
        throw new APIError("BAD_REQUEST", { error: "invalid_client", error_description: "Invalid client ID" });
      return { clientId: request.client_id, deviceCodeFields: { requestedIp: ip, requestedAt: new Date() } };
    },
    assertSessionRedemption: ({ ctx, deviceCode }) => {
      // Capture the binding from the exact record the plugin will consume, after approval.
      if (deviceCode.status === "approved" && !deviceCode.accountId)
        throw new APIError("BAD_REQUEST", {
          error: "access_denied",
          error_description: "Request a new code and approve it in your browser.",
        });
      (ctx.context as { nativeDeviceAccountId?: unknown }).nativeDeviceAccountId = deviceCode.accountId;
      (ctx.context as { nativeDeviceClientId?: unknown }).nativeDeviceClientId = deviceCode.clientId;
    },
    getVerificationContext: (code) => ({
      clientId: code.clientId,
      ...(typeof code.requestedIp === "string" ? { requestedIp: code.requestedIp } : {}),
      ...(code.requestedAt instanceof Date ? { requestedAt: code.requestedAt.toISOString() } : {}),
    }),
  };
  const plugin = deviceAuthorization({
    grant,
    expiresIn: "10m",
    interval: "5s",
    userCodeLength: 8,
    generateUserCode: () =>
      formatDeviceCode(Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("")),
    verificationUri: `${config.webOrigin}/device`,
    validateClient: (clientId) => phoneClients.has(clientId),
  });
  return {
    ...plugin,
    endpoints: {
      ...plugin.endpoints,
      deviceSession: createAuthEndpoint(
        "/device/session",
        {
          method: "POST",
          requireHeaders: true,
          body: deviceAuthContracts.session.input,
          metadata: { noStore: true },
        },
        async (ctx) => {
          if (ctx.headers.get("origin") !== config.webOrigin || ctx.headers.get("sec-fetch-site") === "cross-site")
            throw new APIError("FORBIDDEN", { message: "Untrusted sign-in origin." });
          const [stored] = await db
            .select({ id: schema.session.id })
            .from(schema.session)
            .where(
              and(
                eq(schema.session.token, ctx.body.access_token),
                eq(schema.session.clientId, "veltic-pwa"),
                gt(schema.session.expiresAt, new Date()),
              ),
            );
          const existing = stored ? await ctx.context.internalAdapter.findSession(ctx.body.access_token) : null;
          if (!existing || existing.session.expiresAt <= new Date())
            throw new APIError("UNAUTHORIZED", { message: "Request a new phone code." });
          await setSessionCookie(ctx, existing, false, {
            maxAge: Math.max(0, Math.floor((existing.session.expiresAt.getTime() - Date.now()) / 1000)),
            httpOnly: true,
            secure: config.production,
            sameSite: "lax",
          });
          ctx.setHeader("Cache-Control", "no-store");
          return ctx.json({ success: true });
        },
      ),
    },
    hooks: {
      before: [
        {
          matcher: (ctx: { path?: string }) =>
            !["/get-session", "/sign-out", "/device/token", "/device/session"].includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const bearer = /^Bearer (.+)$/i.exec(ctx.headers?.get("authorization") ?? "")?.[1];
            if (bearer) {
              const [phone] = await db
                .select({ clientId: schema.session.clientId })
                .from(schema.session)
                .where(eq(schema.session.token, bearer));
              if (phone?.clientId && phoneClients.has(phone.clientId))
                throw new APIError("FORBIDDEN", { message: "Open Veltic in your browser to manage sign-in." });
            }
            const signedIn = await getSessionFromCtx(ctx);
            if (!signedIn) return;
            const [stored] = await db
              .select({ clientId: schema.session.clientId })
              .from(schema.session)
              .where(eq(schema.session.id, signedIn.session.id));
            if (stored?.clientId && phoneClients.has(stored.clientId))
              throw new APIError("FORBIDDEN", { message: "Open Veltic in your browser to manage sign-in." });
          }),
        },
        {
          matcher: (ctx: { path?: string }) => ctx.path?.startsWith("/device") ?? false,
          handler: createAuthMiddleware(async (ctx) => {
            if (["/device/approve", "/device/deny"].includes(ctx.path ?? "")) {
              const origin = ctx.headers?.get("origin");
              if (origin !== config.webOrigin || ctx.headers?.get("sec-fetch-site") === "cross-site")
                throw new APIError("FORBIDDEN", {
                  error: "access_denied",
                  error_description: "Untrusted approval origin.",
                });
            }
            if (ctx.path === "/device/code" && (ctx.body.user_id || ctx.body.scope))
              throw new APIError("BAD_REQUEST", {
                error: "invalid_request",
                error_description: "This client requests access only after browser approval.",
              });
            if (ctx.body?.userCode) ctx.body.userCode = formatDeviceCode(ctx.body.userCode);
            if (ctx.query?.user_code) ctx.query.user_code = formatDeviceCode(ctx.query.user_code);
            if (ctx.path !== "/device/approve") return;
            const signedIn = await getSessionFromCtx(ctx);
            if (!signedIn) return;
            const [stored] = await db.select().from(schema.session).where(eq(schema.session.id, signedIn.session.id));
            const memberships = await db
              .select()
              .from(schema.accountMembers)
              .where(eq(schema.accountMembers.userId, signedIn.user.id))
              .orderBy(asc(schema.accountMembers.createdAt));
            const accountId =
              memberships.find((m) => m.accountId === stored?.activeAccountId)?.accountId ?? memberships[0]?.accountId;
            if (!accountId)
              throw new APIError("FORBIDDEN", {
                error: "access_denied",
                error_description: "You no longer belong to this organization.",
              });
            await db
              .update(schema.deviceCode)
              .set({ accountId })
              .where(
                and(
                  eq(schema.deviceCode.userCode, ctx.body.userCode),
                  eq(schema.deviceCode.userId, signedIn.user.id),
                  eq(schema.deviceCode.status, "pending"),
                ),
              );
          }),
        },
      ],
      after: [
        {
          matcher: (ctx: { path?: string }) => ["/device/session", "/get-session"].includes(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as { session?: { id?: string; token?: string } } | null;
            if (ctx.path === "/get-session") {
              if (!returned?.session?.id) return;
              const [stored] = await db
                .select({ clientId: schema.session.clientId })
                .from(schema.session)
                .where(eq(schema.session.id, returned.session.id));
              if (stored?.clientId !== "veltic-pwa") return;
              const { token: _token, ...session } = returned.session;
              ctx.context.returned = { ...returned, session };
            }
            // bearer() exposes signed cookies in a script-readable header by default.
            ctx.context.responseHeaders?.delete("set-auth-token");
            const exposed = ctx.context.responseHeaders?.get("access-control-expose-headers");
            if (exposed)
              ctx.context.responseHeaders?.set(
                "access-control-expose-headers",
                exposed
                  .split(",")
                  .filter((header) => header.trim().toLowerCase() !== "set-auth-token")
                  .join(","),
              );
          }),
        },
        {
          matcher: (ctx: { path?: string }) => ctx.path === "/device/token",
          handler: createAuthMiddleware(async (ctx) => {
            const issued = ctx.context.newSession;
            if (!issued) return;
            // Better Auth issues the database session itself. Keep its selected organization.
            await db
              .update(schema.session)
              .set({
                clientId: (ctx.context as { nativeDeviceClientId?: string }).nativeDeviceClientId ?? "veltic-ios",
                activeAccountId: (ctx.context as { nativeDeviceAccountId?: string }).nativeDeviceAccountId ?? null,
              })
              .where(eq(schema.session.id, issued.session.id));
          }),
        },
      ],
    },
  };
}
