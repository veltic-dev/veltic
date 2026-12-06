import { z } from "zod";
import { pendingSigninInvitations, signinEmail, signinResult, invitationResponse } from "../domain/signin.ts";
import { id, revision } from "../domain/common.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

// Public authentication endpoints sit outside the authenticated operation ledger.
// They consume credentials once; replaying a verification never mints a session.
export const signinPublicContracts = {
  request: {
    name: "signin.request",
    method: "POST",
    path: "/auth/passwordless/request",
    authPath: "/passwordless/request",
    summary: "Email a sign-in or sign-up link and code",
    input: z.object({ email: signinEmail, idempotencyKey }),
    output: z.object({ status: z.literal("ok") }),
  },
  verify: {
    name: "signin.verify",
    method: "POST",
    path: "/auth/passwordless/verify",
    authPath: "/passwordless/verify",
    summary: "Consume a sign-in link or code and issue a session",
    input: z.union([
      z.object({ token: z.string().min(32).max(200) }),
      z.object({ email: signinEmail, code: z.string().regex(/^\d{6}$/) }),
    ]),
    output: signinResult,
  },
} as const;

export type RequestSigninInput = z.input<typeof signinPublicContracts.request.input>;
export type VerifySigninInput = z.input<typeof signinPublicContracts.verify.input>;

export const signinContracts = {
  respondSigninInvitation: mutation({
    name: "signin.respondInvitation",
    path: "/me/pending-invitations/:invitationId/respond",
    summary: "Join or decline an invitation for your verified email",
    scope: "account",
    input: z.object({
      invitationId: id,
      response: z.enum(["accept", "decline"]),
      expectedRevision: revision,
      idempotencyKey,
    }),
    output: invitationResponse,
  }),
  pendingSigninInvitations: query({
    name: "signin.pendingInvitations",
    path: "/me/pending-invitations",
    summary: "Pending organization invitations addressed to your verified email",
    scope: "account",
    input: z.object({}),
    output: pendingSigninInvitations,
  }),
};
