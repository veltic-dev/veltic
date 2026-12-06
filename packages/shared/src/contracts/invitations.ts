import { z } from "zod";
import { id, revision } from "../domain/common.ts";
import {
  invitationEmail,
  invitationOrganizationRole,
  invitationProjects,
  invitationView,
  invitationPreview,
  invitationPreviewInput,
  acceptInvitationInput,
  acceptInvitationResult,
} from "../domain/invitations.ts";
import { idempotencyKey, mutation, query } from "./helpers.ts";

export const invitationPublicContracts = {
  preview: {
    name: "invitations.preview",
    method: "POST",
    path: "/api/invitations/preview",
    input: invitationPreviewInput,
    output: invitationPreview,
  },
  accept: {
    name: "invitations.accept",
    method: "POST",
    path: "/api/invitations/accept",
    input: acceptInvitationInput,
    output: acceptInvitationResult,
  },
} as const;
export type InvitationCredentials = z.input<typeof invitationPublicContracts.preview.input>;

// Session selection assigns an authenticated preference, outside the product ledger.
export const invitationSessionContracts = {
  selectAccount: {
    name: "invitations.selectAccount",
    method: "POST",
    path: "/api/invitations/select-account",
    input: z.object({ accountId: id }),
    output: z.object({ accountId: id }),
  },
} as const;

export const invitationContracts = {
  listInvitations: query({
    name: "invitations.list",
    path: "/organization/join-invitations",
    summary: "Organization invitations, without sign-in secrets",
    scope: "account",
    input: z.object({}),
    output: z.array(invitationView),
  }),
  createInvitation: mutation({
    name: "invitations.create",
    path: "/organization/join-invitations",
    summary: "Invite a person by emailed link or code",
    scope: "account",
    input: z.object({
      email: invitationEmail,
      role: invitationOrganizationRole.default("member"),
      guest: z.boolean().default(false),
      projects: invitationProjects.default([]),
      expectedRevision: revision,
      idempotencyKey,
    }),
    output: invitationView,
  }),
  resendInvitation: mutation({
    name: "invitations.resend",
    path: "/organization/join-invitations/:invitationId/resend",
    summary: "Replace an invitation's link and code",
    scope: "account",
    input: z.object({ invitationId: id, expectedRevision: revision, idempotencyKey }),
    output: invitationView,
  }),
  revokeInvitation: mutation({
    name: "invitations.revoke",
    path: "/organization/join-invitations/:invitationId/revoke",
    summary: "Revoke an unused invitation",
    scope: "account",
    input: z.object({ invitationId: id, expectedRevision: revision, idempotencyKey }),
    output: invitationView,
  }),
};
