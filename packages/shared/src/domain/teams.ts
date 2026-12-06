import { z } from "zod";
import { id, revision, timestamp } from "./common.ts";
import { modelPolicy } from "./settings.ts";
import { organizationRole, projectRole } from "./authorization.ts";

export const teamSettings = z
  .object({
    monthlyBudget: z.number().nonnegative().max(1_000_000).nullable().optional(),
    modelPolicy: modelPolicy.optional(),
  })
  .strict();
export type TeamSettings = z.infer<typeof teamSettings>;
export const ORGANIZATION_AUDIT_ACTIONS = {
  account: [
    // Desks
    "desks.create",
    "desks.update",
    "desks.promote",
    "desks.rollback",
    "desks.pause",
    "desks.resume",
    "desks.delete",
    "desks.deliveryRules",
    // Secrets
    "secrets.set",
    "secrets.delete",
    "secrets.importEnv",
    "secrets.setMany",
    "teams.create",
    "teams.update",
    "teams.delete",
    "teams.setMember",
    "teams.setProject",
    "teams.updateMember",
    "teams.removeMember",
    "teams.setSpendVisibility",
    "invitations.create",
    "invitations.resend",
    "invitations.revoke",
    "invitations.accept",
    "invitations.decline",
    "settings.updateOrgSettings",
    "settings.inviteMember",
    "settings.cancelInvitation",
    "settings.saveInstructions",
    "projects.create",
    "sandboxes.setPolicy",
  ],
  project: [
    // Desks
    "desks.create",
    "desks.update",
    "desks.promote",
    "desks.rollback",
    "desks.pause",
    "desks.resume",
    "desks.delete",
    "desks.deliveryRules",
    // Secrets
    "secrets.set",
    "secrets.delete",
    "secrets.importEnv",
    "secrets.setMany",
    "teams.setProjectMember",
    "settings.updateProjectSettings",
    "settings.updateRepoSettings",
    "settings.saveInstructions",
    "settings.saveRole",
    "projects.startBuilding",
    "board.moveTask",
    "board.createTask",
    "board.updateTask",
    "board.commentOnTask",
    "board.inviteMember",
    "board.revokeInvitation",
    "board.respondToInvitation",
    "board.removeMember",
    "board.shareChanges",
    "board.commentOnReview",
    "board.resolveThread",
    "board.runChecks",
    "board.merge",
    "board.interruptMerge",
    "board.sendFeedback",
    "repos.create",
    "repos.import",
    "repos.update",
    "repos.syncGithub",
    "repos.disconnectGithub",
    "repos.restoreGithub",
    "repos.simulateGithubPush",
    "repos.importIssue",
    "integrations.connect",
    "integrations.disconnect",
    "integrations.mapChannel",
    "integrations.simulate",
    "integrations.importNotionPage",
    "product.create",
    "product.update",
    "product.delete",
    "product.run",
    "product.accept",
    "product.reject",
    "product.snooze",
    "product.prototype",
    "product.forget",
    "product.proposeJourneys",
    "agents.shareApp",
    "agents.revokeAppLink",
    "agents.pinAppLink",
    "agents.setAppLinkOptions",
  ],
} as const;
export const teamView = z.object({
  id,
  name: z.string(),
  settings: teamSettings,
  revision,
  members: z.array(z.string()),
  projects: z.array(z.object({ projectId: id, role: projectRole })),
});
export const membershipView = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: organizationRole,
  guest: z.boolean(),
  monthlyLimit: z.number().nullable(),
  revision,
});
export const projectPeopleView = z.object({
  projectId: id,
  revision,
  canManage: z.boolean(),
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      email: z.string(),
      role: projectRole,
      directRole: projectRole.nullable(),
      viaTeams: z.array(z.object({ id, name: z.string(), role: projectRole })),
      guest: z.boolean(),
    }),
  ),
});
export const spendVisibility = z.object({ showMemberSpend: z.boolean(), revision });
const spendTotal = z.object({ id: z.string(), name: z.string(), total: z.number(), limit: z.number().nullable() });
export const memberSpendView = z.object({
  month: z.string(),
  includesHistoricalEstimate: z.boolean(),
  currency: z.literal("USD"),
  total: z.number(),
  members: z.array(spendTotal),
  projects: z.array(spendTotal),
  teams: z.array(spendTotal),
  desks: z.array(spendTotal.extend({ scopeName: z.string() })),
});
export const auditPage = z.object({
  items: z.array(
    z.object({
      id,
      actorId: z.string(),
      projectId: id.nullable(),
      kind: z.string(),
      scope: z.enum(["account", "project"]),
      createdAt: timestamp,
      // Secrets: sanitized labels only, never operation inputs or encrypted payloads.
      secretNames: z.array(z.string()).optional(),
    }),
  ),
  nextCursor: z.string().nullable(),
});
