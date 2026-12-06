import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { invitationOrganizationRole, invitationPreview } from "./invitations.ts";

export const signinEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const pendingSigninInvitation = z.object({
  id,
  accountId: id,
  accountName: z.string(),
  accountMark: invitationPreview.shape.accountMark,
  projects: invitationPreview.shape.projects,
  role: invitationOrganizationRole,
  expiresAt: timestamp,
  revision,
});
export const pendingSigninInvitations = z.array(pendingSigninInvitation);
export const signinResult = z.object({
  token: z.string(),
  createdAccount: z.boolean(),
  pendingInvitations: pendingSigninInvitations,
});
export const invitationResponse = z.object({
  accountId: id,
  projectIds: z.array(id),
  response: z.enum(["accept", "decline"]),
  revision,
});
