import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";

export const invitationOrganizationRole = z.enum(["admin", "billing", "member", "viewer"]);
export const invitationProject = z.object({
  projectId: id,
  role: z.enum(["admin", "member", "viewer", "guest"]).default("member"),
});
export const invitationProjects = z
  .array(invitationProject)
  .max(100)
  .refine(
    (projects) => new Set(projects.map((project) => project.projectId)).size === projects.length,
    "Choose each project once.",
  );
export type InvitationProjects = z.infer<typeof invitationProjects>;
export const invitationEmail = z.email().trim().toLowerCase();
export const invitationView = z.object({
  id,
  email: invitationEmail,
  role: invitationOrganizationRole,
  guest: z.boolean(),
  projects: invitationProjects,
  invitedByUserId: z.string(),
  status: z.enum(["pending", "accepted", "revoked", "expired"]),
  expiresAt: timestamp,
  codeExpiresAt: timestamp,
  createdAt: timestamp,
  revision,
});
export type InvitationView = z.infer<typeof invitationView>;

export const acceptInvitationInput = z.union([
  z.object({ token: z.string().min(32).max(200) }),
  z.object({ invitationId: id, email: invitationEmail, code: z.string().regex(/^\d{6}$/) }),
]);
export const acceptInvitationResult = z.object({ accountId: id, userId: z.string(), projectIds: z.array(id) });
export const invitationPreviewInput = acceptInvitationInput;
export const invitationPreview = z.object({
  id,
  accountName: z.string(),
  accountMark: z.object({ color: z.string(), icon: z.string(), image: z.string() }),
  inviterName: z.string(),
  role: invitationOrganizationRole,
  guest: z.boolean(),
  projects: z.array(z.object({ id, name: z.string(), role: invitationProject.shape.role })),
  expiresAt: timestamp,
});
export const invitationOutboxView = z.object({
  id,
  invitationId: id.nullable(),
  to: invitationEmail,
  subject: z.string(),
  text: z.string(),
  createdAt: timestamp,
});

// Hosting
export const emailDeliveryStatus = z.enum(["pending", "sent", "failed"]);
export type EmailDeliveryStatus = z.infer<typeof emailDeliveryStatus>;
