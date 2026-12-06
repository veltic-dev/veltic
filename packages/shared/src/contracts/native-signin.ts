import { z } from "zod";
import { revision, timestamp } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const formatDeviceCode = (input: string) => {
  const code = input
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
};
export const deviceUserCode = z
  .string()
  .transform(formatDeviceCode)
  .pipe(z.string().regex(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/, "Enter the 8-character code from your phone."));
export const deviceDecision = z.object({ userCode: deviceUserCode });
export const deviceVerification = z.object({
  clientId: z.enum(["veltic-ios", "veltic-pwa"]).optional(),
  requestedIp: z.string().optional(),
  requestedAt: z.string().optional(),
});
const client = z.string().min(1).describe("Allowed clients are veltic-ios and veltic-pwa; validated by Better Auth.");
export const deviceAuthError = z.object({
  error: z.enum([
    "authorization_pending",
    "slow_down",
    "expired_token",
    "access_denied",
    "invalid_request",
    "invalid_grant",
    "invalid_client",
    "unauthorized_client",
    "invalid_scope",
  ]),
  error_description: z.string(),
});
export const deviceAuthContracts = {
  code: {
    name: "device.code",
    method: "POST" as const,
    path: "/api/auth/device/code",
    input: z.object({ client_id: client }),
    output: z.object({
      device_code: z.string(),
      user_code: z.string(),
      verification_uri: z.url(),
      verification_uri_complete: z.url(),
      expires_in: z.number(),
      interval: z.number(),
    }),
  },
  session: {
    name: "device.session",
    method: "POST" as const,
    path: "/api/auth/device/session",
    input: z.object({ access_token: z.string().min(1).max(512) }),
    output: z.object({ success: z.literal(true) }),
  },
  token: {
    name: "device.token",
    method: "POST" as const,
    path: "/api/auth/device/token",
    input: z.object({
      grant_type: z.literal("urn:ietf:params:oauth:grant-type:device_code"),
      device_code: z.string(),
      client_id: client,
    }),
    output: z.object({
      access_token: z.string(),
      token_type: z.literal("Bearer"),
      expires_in: z.number().optional(),
      scope: z.string().optional(),
    }),
  },
};
const signedSession = z.object({
  id: z.string(),
  name: z.string(),
  current: z.boolean(),
  createdAt: timestamp,
  lastActiveAt: timestamp,
  revision,
});
const sessionId = z.string().min(1).max(200);
const sessionAction = z.object({ sessionId, expectedRevision: revision, idempotencyKey });
export const nativeSigninContracts = {
  listSessions: query({
    name: "sessions.list",
    path: "/me/sessions",
    summary: "Your signed-in browsers and native apps, without credentials",
    scope: "account",
    input: z.object({}),
    output: z.array(signedSession),
  }),
  revokeSession: mutation({
    name: "sessions.revoke",
    path: "/me/sessions/:sessionId/revoke",
    summary: "Sign out one of your sessions and close its streams",
    scope: "owner",
    input: sessionAction,
    output: z.object({ success: z.literal(true) }),
  }),
  revokeOtherSessions: mutation({
    name: "sessions.revokeOthers",
    path: "/me/sessions/:sessionId/revoke-others",
    summary: "Keep this session and sign out your other sessions",
    scope: "owner",
    input: sessionAction,
    output: z.object({ success: z.literal(true) }),
  }),
};
