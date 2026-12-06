// Secrets
import { authorizeSecrets } from "./domains/secrets/access.ts";
// Instance
import { authorizeInstance } from "./instance-access.ts";
// GitHub App
import { authorizeGithubApp } from "@veltic/gitsvc";
// Desks delivery
import { authorizeDeskDelivery } from "./domains/desk-delivery/access.ts";
// Desks
import { authorizeDeskOperation } from "./domains/desks/access.ts";
import { organizationMember, requireAction, requireOrgRole, schema } from "@veltic/db";
import { contracts, notFound, STARTER_ROLES, VelticError, type OperationContract } from "@veltic/shared";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { OpCtx } from "./op.ts";
// Project deletion
import { authorizeProjectDeletion, getProjectDeletion } from "./domains/projects-delete.ts";

const definitions = new Map<string, OperationContract>(
  Object.values(contracts).map((contract) => [contract.name, contract]),
);
// Product loop
const productAdminActions = new Set([
  "product.create",
  "product.update",
  "product.delete",
  "product.run",
  "product.forget",
  "product.proposeJourneys",
]);
// Integrations
const integrationAdminActions = new Set([
  "integrations.connect",
  "integrations.disconnect",
  "integrations.mapChannel",
  "reviewBots.set",
  "repos.setReviewMirror",
  "sentrySetup.connect",
  "sentrySetup.disconnect",
]);
const comments = new Set(["board.commentOnTask", "board.commentOnReview"]);
const privateReads = new Set(["agents.markSeen", "agents.markCaughtUp"]);
const organizationReads = new Set(["settings.orgSettings", "settings.orgPolicy"]);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const deletedResources = new Set([
  "agents.delete",
  "agents.removeNote",
  "settings.deleteRole",
  "board.revokeInvitation",
  // Product loop and automation scheduler
  "product.delete",
  "settings.automationAction",
]);
type StoredAuthorization = { scope: string; projectId: string | null; result?: unknown };

async function inputProject(ctx: OpCtx, name: string, input: Record<string, unknown>, stored?: StoredAuthorization) {
  if (typeof input.projectId === "string") return input.projectId;
  // Integrations
  if (name === "integrations.revokeMcpToken" && typeof input.tokenId === "string") {
    const [token] = await ctx.db
      .select()
      .from(schema.integrationMcpTokens)
      .where(
        and(
          eq(schema.integrationMcpTokens.id, input.tokenId),
          eq(schema.integrationMcpTokens.accountId, ctx.accountId),
          eq(schema.integrationMcpTokens.ownerUserId, ctx.userId),
        ),
      );
    if (!token?.workspaceId) throw notFound("MCP token");
    await requireAction(ctx.db, ctx, "workspace.write", { workspaceId: token.workspaceId });
  }
  // Automation scheduler
  if (typeof input.automationId === "string") {
    const [row] = await ctx.db
      .select({ projectId: schema.agentWorkspaces.projectId })
      .from(schema.automations)
      .innerJoin(
        schema.agentWorkspaces,
        and(
          eq(schema.agentWorkspaces.id, schema.automations.workspaceId),
          eq(schema.agentWorkspaces.accountId, schema.automations.accountId),
        ),
      )
      .where(and(eq(schema.automations.id, input.automationId), eq(schema.automations.accountId, ctx.accountId)));
    if (row) return row.projectId;
    if (stored) return stored.projectId;
    throw notFound("Automation");
  }
  const lookups = name.startsWith("product.")
    ? ([
        // Product loop
        ["agentId", schema.productAgents],
        ["suggestionId", schema.productSuggestions],
        ["shotId", schema.productShots],
      ] as const)
    : ([
        ["workspaceId", schema.agentWorkspaces],
        ["taskId", schema.tasks],
        ["shareId", schema.sharedChanges],
        ["repoId", schema.repositories],
        ["invitationId", schema.projectInvitations],
        ["roleId", schema.roles],
        ["noteId", schema.agentNotes],
        ["summaryId", schema.runSummaries],
        ["handoffId", schema.teammateHandoffs],
        ["grantId", schema.previewGrants],
        // Integrations
        ["installId", schema.integrationInstalls],
      ] as const);
  for (const [key, table] of lookups) {
    if (typeof input[key] !== "string") continue;
    if (key !== "shotId" && !uuid.test(input[key])) throw notFound("Resource");
    const [row] = await ctx.db
      .select({ projectId: table.projectId })
      .from(table)
      .where(and(eq(table.id, input[key]), eq(table.accountId, ctx.accountId)));
    if (!row) {
      if (!stored) throw notFound("Resource");
      const [existing] = await ctx.db.select({ id: table.id }).from(table).where(eq(table.id, input[key]));
      if (existing) throw notFound("Resource");
      return stored.projectId;
    }
    return row.projectId;
  }
  return null;
}

async function privateResource(ctx: OpCtx, input: Record<string, unknown>, allowDeleted: boolean) {
  const owned = [
    ["noteId", schema.agentNotes],
    ["grantId", schema.previewGrants],
    ["hostId", schema.hosts],
    ["automationId", schema.automations],
    ["suggestionId", schema.instructionSuggestions],
  ] as const;
  for (const [key, table] of owned) {
    if (typeof input[key] !== "string") continue;
    if (!uuid.test(input[key])) throw notFound("Resource");
    const [row] = await ctx.db
      .select({ accountId: table.accountId, ownerUserId: table.ownerUserId })
      .from(table)
      .where(eq(table.id, input[key]));
    if (!row && allowDeleted) continue;
    if (!row || row.accountId !== ctx.accountId || row.ownerUserId !== ctx.userId) throw notFound("Resource");
  }
  if (typeof input.roleId !== "string") return;
  if (STARTER_ROLES.some((role) => role.id === input.roleId)) return;
  if (!uuid.test(input.roleId)) throw notFound("Role");
  const [role] = await ctx.db.select().from(schema.roles).where(eq(schema.roles.id, input.roleId));
  if (!role && allowDeleted) return;
  if (!role || role.accountId !== ctx.accountId || (!role.projectId && role.ownerUserId !== ctx.userId))
    throw notFound("Role");
}

async function teamPermission(ctx: OpCtx, name: string, input: Record<string, unknown>) {
  // People
  if (name === "teams.projectPeople") {
    await requireAction(ctx.db, ctx, "project.read", { projectId: String(input.projectId) });
    return;
  }
  if (name === "teams.setProjectMember") {
    await requireAction(ctx.db, ctx, "project.admin", { projectId: String(input.projectId) });
    return;
  }
  if (name === "teams.spendVisibility") {
    await requireAction(ctx.db, ctx, "organization.spendVisibility");
    return;
  }
  if (name === "teams.members" || name === "teams.updateMember") {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin", "billing"]);
    if (name === "teams.updateMember") {
      if (input.role !== undefined) await requireAction(ctx.db, ctx, "organization.manage");
      if (input.monthlyLimit !== undefined) await requireAction(ctx.db, ctx, "organization.billing");
    }
    return;
  }
  await requireAction(
    ctx.db,
    ctx,
    name === "teams.setSpendVisibility"
      ? "organization.owner"
      : name === "teams.spend"
        ? "organization.spend"
        : name === "teams.audit"
          ? "organization.audit"
          : "organization.manage",
  );
}

async function collaborationPermission(ctx: OpCtx, name: string, input: Record<string, unknown>) {
  if (typeof input.summaryId === "string") {
    const [row] = await ctx.db
      .select()
      .from(schema.runSummaries)
      .where(
        and(
          eq(schema.runSummaries.id, input.summaryId),
          eq(schema.runSummaries.accountId, ctx.accountId),
          eq(schema.runSummaries.ownerUserId, ctx.userId),
        ),
      );
    if (!row?.workspaceId) throw notFound("Summary");
    await requireAction(ctx.db, ctx, "workspace.write", { workspaceId: row.workspaceId });
  }
  if (typeof input.handoffId === "string") {
    const [row] = await ctx.db
      .select()
      .from(schema.teammateHandoffs)
      .where(
        and(eq(schema.teammateHandoffs.id, input.handoffId), eq(schema.teammateHandoffs.accountId, ctx.accountId)),
      );
    if (
      !row ||
      (name === "collaboration.startHandoff"
        ? row.recipientUserId !== ctx.userId
        : ![row.senderUserId, row.recipientUserId].includes(ctx.userId))
    )
      throw notFound("Handoff");
    await requireAction(ctx.db, ctx, name === "collaboration.startHandoff" ? "agent.start" : "project.write", {
      projectId: row.projectId,
    });
    return true;
  }
  if (name === "collaboration.createHandoff" && typeof input.shareId === "string") {
    const [row] = await ctx.db
      .select({ authorUserId: schema.sharedChanges.authorUserId })
      .from(schema.sharedChanges)
      .where(and(eq(schema.sharedChanges.id, input.shareId), eq(schema.sharedChanges.accountId, ctx.accountId)));
    if (row?.authorUserId !== ctx.userId) throw notFound("Snapshot");
  }
  return false;
}

/* Every operation the iPhone app (apps/ios) calls; companion-allowlist.test.ts keeps this in
   step with the app's client. */
export const companionOperations = new Set([
  "account.me",
  "companion.home",
  "projects.list",
  "agents.listMine",
  "agents.get",
  "agents.events",
  "agents.answer",
  "agents.send",
  "agents.pause",
  "agents.resume",
  "agents.start",
  "board.moveTask",
  "board.listTasks",
  "board.getTask",
  "sessions.list",
  "sessions.revoke",
  "projects.overview",
  "settings.orgPolicy",
  "repos.list",
  "board.myTaskAgents",
  "board.reviewsWaiting",
  "agents.changes",
  "agents.livePreview",
  "agents.startWorkspace",
  "agents.stop",
]);

// Phone web adds personal display preferences, target reads and notification rules.
export const phoneWebOperations = new Set([
  ...companionOperations,
  "account.updatePrefs",
  "hosts.list",
  "deskDelivery.preferences",
  "deskDelivery.updatePreferences",
  "deskDelivery.pushKey",
  "deskDelivery.subscribePush",
  "deskDelivery.unsubscribePush",
]);

export async function authorizeClientOperation(ctx: OpCtx, name: string, input?: unknown) {
  if (ctx.sessionId) {
    const [session] = await ctx.db
      .select({ clientId: schema.session.clientId })
      .from(schema.session)
      .where(
        and(
          eq(schema.session.id, ctx.sessionId),
          eq(schema.session.userId, ctx.userId),
          gt(schema.session.expiresAt, new Date()),
        ),
      );
    if (!session) throw new VelticError("UNAUTHORIZED", "Sign in to continue.");
    if (session.clientId && ["veltic-ios", "veltic-pwa"].includes(session.clientId) && name === "realtime.events") {
      const stream = input as { scope?: string; grantId?: string } | undefined;
      if (!stream || !["account", "project", "workspace"].includes(stream.scope ?? "") || stream.grantId)
        throw new VelticError("UNAUTHORIZED", "Open Veltic in your browser to use this stream.");
      return;
    }
    if (session.clientId && ["veltic-ios", "veltic-pwa"].includes(session.clientId) && name === "raw.askChat") return;
    if (session.clientId === "veltic-ios" && !companionOperations.has(name))
      throw new VelticError("UNAUTHORIZED", "Open Veltic in your browser to use this operation.");
    if (session.clientId === "veltic-pwa" && !phoneWebOperations.has(name))
      throw new VelticError("UNAUTHORIZED", "Open Veltic on a computer to use this.");
    if (session.clientId === "veltic-pwa" && name === "account.updatePrefs") {
      const patch = (input as { patch?: Record<string, unknown> } | undefined)?.patch ?? {};
      if (Object.keys(patch).some((key) => !["appearance", "layout", "today"].includes(key)))
        throw new VelticError("UNAUTHORIZED", "Open Veltic on a computer to use this.");
    }
  }
}

/* The registry wraps every operation once, so HTTP, tRPC and internal callers apply the
   same role boundary. Resource functions still enforce private owner authorization. */
export async function authorizeOperation(ctx: OpCtx, name: string, raw: unknown, stored?: StoredAuthorization) {
  const contract = definitions.get(name);
  if (!contract) return;
  const input = raw as Record<string, unknown>;
  const member = await organizationMember(ctx.db, ctx);
  if (!member) throw notFound("Organization");
  // Instance permission is checked again for idempotent mutation replays.
  if (name.startsWith("instance.")) {
    if (name !== "instance.access") await authorizeInstance(ctx);
    return;
  }
  // Access tokens remain personal, including when replaying a revoked token's operation.
  if (name.startsWith("accessTokens.")) {
    if (name === "accessTokens.revoke") {
      const [token] = await ctx.db
        .select({ id: schema.accessTokens.id })
        .from(schema.accessTokens)
        .where(
          and(
            eq(schema.accessTokens.id, String(input.tokenId)),
            eq(schema.accessTokens.accountId, ctx.accountId),
            eq(schema.accessTokens.ownerUserId, ctx.userId),
          ),
        );
      if (!token) throw notFound("Access token");
    }
    return;
  }
  // Native sign-in: even cached mutation results require the session's owner.
  if (name.startsWith("sessions.") && typeof input.sessionId === "string") {
    const [session] = await ctx.db
      .select()
      .from(schema.session)
      .where(and(eq(schema.session.id, input.sessionId), eq(schema.session.userId, ctx.userId)));
    if (!session && !stored) throw notFound("Session");
    if (name === "sessions.revokeOthers" && input.sessionId !== ctx.sessionId) throw notFound("Session");
    return;
  }
  // Observability settings and header names are restricted to organization administrators.
  if (name.startsWith("observability.")) return requireAction(ctx.db, ctx, "organization.manage");
  // GitHub App
  if (name.startsWith("githubApp.")) return authorizeGithubApp(ctx, name);
  // Project deletion
  if (name === "projects.delete") return authorizeProjectDeletion(ctx, String(input.projectId), Boolean(stored));
  if (name === "projects.deletion") {
    await getProjectDeletion(ctx, { projectId: String(input.projectId), jobId: String(input.jobId) });
    return;
  }
  // Secrets
  if (name.startsWith("secrets.")) return authorizeSecrets(ctx, name, input, stored);
  // Desks
  if (name.startsWith("deskDelivery.")) return authorizeDeskDelivery(ctx, name, input);
  if (name.startsWith("desks.")) return authorizeDeskOperation(ctx, name, input, stored?.result);
  // Sandbox safety and durability
  if (name === "sandboxes.policy" || name === "sandboxes.setPolicy") {
    await requireAction(ctx.db, ctx, name === "sandboxes.policy" ? "organization.read" : "organization.manage");
    return;
  }
  if (name.startsWith("teams.")) return teamPermission(ctx, name, input);
  // Usage: organization totals for billing administrators, never member content.
  if (name.startsWith("usage.")) return requireAction(ctx.db, ctx, "organization.spend");
  // Sign-in invitations are addressed to a verified person across organizations.
  if (name === "signin.respondInvitation") {
    const [invitation] = await ctx.db
      .select({ id: schema.orgInvitations.id })
      .from(schema.orgInvitations)
      .innerJoin(
        schema.user,
        and(
          eq(schema.user.id, ctx.userId),
          eq(schema.user.emailVerified, true),
          sql`lower(${schema.user.email}) = ${schema.orgInvitations.email}`,
        ),
      )
      .where(eq(schema.orgInvitations.id, String(input.invitationId)));
    if (!invitation) throw notFound("Invitation");
    return;
  }
  if (name.startsWith("invitations.")) {
    await requireAction(
      ctx.db,
      ctx,
      name === "invitations.create" && input.role === "billing" ? "organization.owner" : "organization.manage",
    );
    return;
  }
  if (name.startsWith("collaboration.") && (await collaborationPermission(ctx, name, input))) return;
  /* Guests only see their project: no organization settings, devices or compute (they
     start nothing, and the instance's domain, version and runner are not theirs to see). */
  if (
    member.guest &&
    ((contract.scope === "account" && name.startsWith("settings.") && name !== "settings.updateProfile") ||
      name.startsWith("hosts.") ||
      name.startsWith("compute."))
  )
    throw notFound("Organization");
  // Model provider keys: cached operation results retain the organization permission check.
  if (["settings.saveProviderKey", "settings.deleteProviderKey", "settings.checkProviderKey"].includes(name)) {
    if (input.scope === "organization") await requireAction(ctx.db, ctx, "organization.manage");
    return;
  }
  if (organizationReads.has(name)) {
    await requireAction(ctx.db, ctx, "organization.read");
    return;
  }
  if (["settings.inviteMember", "settings.cancelInvitation"].includes(name)) {
    await requireAction(ctx.db, ctx, "organization.manage");
    return;
  }
  if (name === "settings.saveInstructions" && input.layer === "organization") {
    await requireAction(ctx.db, ctx, "organization.manage");
    return;
  }
  if (name === "settings.updateOrgSettings") {
    const patch = input.patch as Record<string, unknown>;
    const billing = Object.keys(patch).some((key) => key === "billingEmail");
    const settings = Object.keys(patch).some((key) => key !== "billingEmail");
    if (billing) await requireAction(ctx.db, ctx, "organization.billing");
    if (settings) await requireAction(ctx.db, ctx, "organization.manage");
    return;
  }
  if (name === "projects.create") {
    await requireAction(ctx.db, ctx, "project.create");
    return;
  }
  if (name === "board.respondToInvitation") return;
  const deleted =
    stored && deletedResources.has(name) && (name !== "settings.automationAction" || input.action === "delete")
      ? stored
      : undefined;
  if (contract.scope === "owner") await privateResource(ctx, input, Boolean(deleted));
  const projectId = await inputProject(ctx, name, input, deleted);
  if (contract.scope === "owner" && typeof input.workspaceId === "string") {
    if (deleted?.scope === "owner") {
      const [existing] = await ctx.db
        .select({ id: schema.agentWorkspaces.id })
        .from(schema.agentWorkspaces)
        .where(eq(schema.agentWorkspaces.id, input.workspaceId));
      if (!existing) {
        if (!deleted.projectId) throw notFound("Workspace");
        await requireAction(ctx.db, ctx, "project.write", { projectId: deleted.projectId });
        return;
      }
    }
    await requireAction(
      ctx.db,
      ctx,
      contract.kind === "mutation" && !privateReads.has(name) ? "workspace.write" : "workspace.read",
      { workspaceId: input.workspaceId },
    );
    // Sandbox safety and durability
    if (contract.kind === "mutation" && name !== "sandboxes.restore" && !privateReads.has(name)) {
      const [restore] = await ctx.db
        .select({ id: schema.sandboxRestores.id })
        .from(schema.sandboxRestores)
        .where(
          and(
            eq(schema.sandboxRestores.workspaceId, input.workspaceId),
            eq(schema.sandboxRestores.accountId, ctx.accountId),
            eq(schema.sandboxRestores.ownerUserId, ctx.userId),
            inArray(schema.sandboxRestores.status, ["pending", "running"]),
          ),
        )
        .limit(1);
      if (restore)
        throw new VelticError(
          "IN_PROGRESS",
          "Workspace restore is in progress. Wait for its result before changing this workspace.",
        );
    }
    return;
  }
  if (projectId) {
    const action =
      productAdminActions.has(name) || integrationAdminActions.has(name)
        ? "project.admin"
        : ["agents.start", "agents.startDefault", "settings.startAutomation"].includes(name)
          ? "agent.start"
          : comments.has(name)
            ? "project.comment"
            : contract.kind === "mutation" && name !== "ask.ask"
              ? "project.write"
              : "project.read";
    await requireAction(ctx.db, ctx, action, { projectId });
  }
}

/* Mutations serialize with whole-project deletion before touching any project resource. */
export async function guardProjectMutation(ctx: OpCtx, contract: OperationContract, raw: unknown) {
  if (contract.kind !== "mutation") return;
  if (contract.name.startsWith("invitations.") || contract.name.startsWith("signin.")) return;
  const input = raw as Record<string, unknown>;
  let projectId = await inputProject(ctx, contract.name, input);
  if (!projectId && contract.name.startsWith("desks.") && typeof input.deskId === "string") {
    const [row] = await ctx.db
      .select({ projectId: schema.productAgents.projectId })
      .from(schema.productAgents)
      .where(and(eq(schema.productAgents.accountId, ctx.accountId), eq(schema.productAgents.id, input.deskId)));
    projectId = row?.projectId ?? null;
  }
  if (!projectId && contract.name === "secrets.answer") {
    const workspaceId = String(input.questionId).split(":")[0]!;
    const [row] = await ctx.db
      .select({ projectId: schema.agentWorkspaces.projectId })
      .from(schema.agentWorkspaces)
      .where(and(eq(schema.agentWorkspaces.accountId, ctx.accountId), eq(schema.agentWorkspaces.id, workspaceId)));
    projectId = row?.projectId ?? null;
  }
  if (!projectId && contract.name.startsWith("secrets.") && typeof input.id === "string") {
    const [row] = await ctx.db
      .select({ projectId: schema.secrets.projectId })
      .from(schema.secrets)
      .where(and(eq(schema.secrets.accountId, ctx.accountId), eq(schema.secrets.id, input.id)));
    projectId = row?.projectId ?? null;
  }
  if (!projectId) return;
  if (contract.name === "projects.delete") {
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${projectId}::text || ':project-deletion', 0))`,
    );
    return;
  }
  await ctx.db.execute(
    sql`select pg_advisory_xact_lock_shared(hashtextextended(${projectId}::text || ':project-deletion', 0))`,
  );
  const [project] = await ctx.db
    .select({ settings: schema.projects.settings })
    .from(schema.projects)
    .where(and(eq(schema.projects.accountId, ctx.accountId), eq(schema.projects.id, projectId)));
  if (!project) throw notFound("Project");
  // Owner work can be retained during teardown, but its shared start path refuses compute.
  if (["agents.send", "secrets.answer"].includes(contract.name)) return;
  if ((project.settings as { deletion?: unknown }).deletion)
    throw new VelticError("IN_PROGRESS", "This project is being deleted.");
}
