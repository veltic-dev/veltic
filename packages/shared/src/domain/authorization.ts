import { z } from "zod";

export const organizationRole = z.enum(["owner", "admin", "billing", "member", "viewer"]);
export const projectRole = z.enum(["admin", "member", "viewer", "guest"]);
export type OrganizationRole = z.infer<typeof organizationRole>;
export type ProjectRole = z.infer<typeof projectRole>;

export const projectRoleRank: Record<ProjectRole, number> = { guest: 0, viewer: 1, member: 2, admin: 3 };
export type AuthorizationAction =
  // Realtime: personal launcher access includes organization Guests.
  | "account.read"
  | "organization.spendVisibility"
  | "organization.read"
  | "organization.manage"
  | "organization.billing"
  | "organization.spend"
  | "organization.audit"
  | "organization.owner"
  | "project.create"
  | "project.read"
  | "project.comment"
  | "project.write"
  | "project.admin"
  | "agent.start"
  | "workspace.read"
  | "workspace.write";

export type AuthorizationResource = { projectId?: string; workspaceId?: string };

export function strongerProjectRole(a: ProjectRole, b: ProjectRole): ProjectRole {
  return projectRoleRank[a] >= projectRoleRank[b] ? a : b;
}
