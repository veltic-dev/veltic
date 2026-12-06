import {
  notFound,
  modelAllowed,
  modelPolicy,
  OPEN_POLICY,
  VelticError,
  strongerProjectRole,
  type AuthContext,
  type AuthorizationAction,
  type AuthorizationResource,
  type OrganizationRole,
  type ProjectRole,
} from "@veltic/shared";
import { and, asc, eq, inArray, sql, type SQLWrapper } from "drizzle-orm";
import type { Executor } from "./client.ts";
import {
  accounts,
  accountMembers,
  agentWorkspaces,
  projectMembers,
  projects,
  teams,
  teamMembers,
  teamProjects,
} from "./schema/index.ts";

export async function organizationMember(db: Executor, ctx: AuthContext) {
  const [row] = await db
    .select()
    .from(accountMembers)
    .where(and(eq(accountMembers.accountId, ctx.accountId), eq(accountMembers.userId, ctx.userId)));
  return row ?? null;
}

export async function requireOrgRole(db: Executor, ctx: AuthContext, roles: readonly OrganizationRole[]) {
  const row = await organizationMember(db, ctx);
  if (!row || row.guest || !roles.includes(row.role)) throw notFound("Organization");
  return row;
}

export async function organizationGuest(db: Executor, ctx: AuthContext) {
  return Boolean((await organizationMember(db, ctx))?.guest);
}

/* Correlated membership checks work for direct and team membership without duplicating
   rows when a person reaches a project through several teams. */
export function projectAccessCondition(
  ctx: { accountId: string | SQLWrapper; userId: string | SQLWrapper },
  projectId: SQLWrapper,
) {
  return sql`exists (select 1 from ${accountMembers} where
    ${accountMembers.accountId} = ${ctx.accountId} and ${accountMembers.userId} = ${ctx.userId})
    and (exists (select 1 from ${projectMembers} where
      ${projectMembers.accountId} = ${ctx.accountId} and ${projectMembers.projectId} = ${projectId}
      and ${projectMembers.userId} = ${ctx.userId})
    or exists (select 1 from ${teamMembers} inner join ${teamProjects}
      on ${teamProjects.teamId} = ${teamMembers.teamId} and ${teamProjects.accountId} = ${teamMembers.accountId}
      where ${teamMembers.accountId} = ${ctx.accountId} and ${teamMembers.userId} = ${ctx.userId}
      and ${teamProjects.projectId} = ${projectId}))`;
}

export async function effectiveProjectIds(db: Executor, ctx: AuthContext) {
  const rows = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)))
    .orderBy(asc(projects.id));
  return rows.map((row) => row.id);
}

export async function effectiveProjectMembers(db: Executor, accountId: string, projectIds: string[]) {
  if (!projectIds.length) return [];
  const direct = await db
    .select({
      projectId: projectMembers.projectId,
      userId: projectMembers.userId,
      role: projectMembers.role,
      orgRole: accountMembers.role,
      guest: accountMembers.guest,
    })
    .from(projectMembers)
    .innerJoin(
      accountMembers,
      and(eq(accountMembers.accountId, projectMembers.accountId), eq(accountMembers.userId, projectMembers.userId)),
    )
    .where(and(eq(projectMembers.accountId, accountId), inArray(projectMembers.projectId, projectIds)));
  const inherited = await db
    .select({
      projectId: teamProjects.projectId,
      userId: teamMembers.userId,
      role: teamProjects.role,
      orgRole: accountMembers.role,
      guest: accountMembers.guest,
    })
    .from(teamProjects)
    .innerJoin(
      teamMembers,
      and(eq(teamMembers.teamId, teamProjects.teamId), eq(teamMembers.accountId, teamProjects.accountId)),
    )
    .innerJoin(
      accountMembers,
      and(eq(accountMembers.accountId, teamMembers.accountId), eq(accountMembers.userId, teamMembers.userId)),
    )
    .where(and(eq(teamProjects.accountId, accountId), inArray(teamProjects.projectId, projectIds)));
  const found = new Map<string, { accountId: string; projectId: string; userId: string; role: ProjectRole }>();
  for (const row of [...direct, ...inherited]) {
    const key = `${row.projectId}:${row.userId}`;
    const limited = row.guest || row.orgRole === "viewer";
    const role = limited && ["admin", "member"].includes(row.role) ? "viewer" : row.role;
    const current = found.get(key);
    found.set(key, {
      accountId,
      projectId: row.projectId,
      userId: row.userId,
      role: current ? strongerProjectRole(current.role, role) : role,
    });
  }
  return [...found.values()].sort((a, b) => a.projectId.localeCompare(b.projectId) || a.userId.localeCompare(b.userId));
}

export async function effectiveProjectRole(db: Executor, ctx: AuthContext, projectId: string) {
  return (
    (await effectiveProjectMembers(db, ctx.accountId, [projectId])).find((row) => row.userId === ctx.userId)?.role ??
    null
  );
}

export async function requireProjectModel(
  db: Executor,
  ctx: AuthContext,
  projectId: string,
  source: string,
  model: string,
) {
  const [account] = await db
    .select({ settings: accounts.settings })
    .from(accounts)
    .where(eq(accounts.id, ctx.accountId));
  const policy = modelPolicy.safeParse((account?.settings as { models?: unknown } | undefined)?.models);
  if (!modelAllowed(source, model, policy.success ? policy.data : OPEN_POLICY))
    throw new VelticError("BAD_REQUEST", "Choose a model allowed by your organization.");
  const memberships = await db
    .select({ name: teams.name, settings: teams.settings })
    .from(teams)
    .innerJoin(
      teamMembers,
      and(
        eq(teamMembers.teamId, teams.id),
        eq(teamMembers.accountId, ctx.accountId),
        eq(teamMembers.userId, ctx.userId),
      ),
    )
    .innerJoin(
      teamProjects,
      and(
        eq(teamProjects.teamId, teams.id),
        eq(teamProjects.accountId, ctx.accountId),
        eq(teamProjects.projectId, projectId),
      ),
    )
    .where(eq(teams.accountId, ctx.accountId));
  for (const team of memberships) {
    if (team.settings.modelPolicy && !modelAllowed(source, model, team.settings.modelPolicy))
      throw new VelticError("BAD_REQUEST", `Choose a model allowed by ${team.name}.`);
  }
}

export async function can(
  db: Executor,
  ctx: AuthContext,
  action: AuthorizationAction,
  resource: AuthorizationResource = {},
) {
  const member = await organizationMember(db, ctx);
  if (!member) return false;
  // Realtime
  if (action === "account.read") return true;
  if (action === "organization.spendVisibility") return true;
  if (action === "organization.read") return !member.guest;
  if (action === "organization.owner") return !member.guest && member.role === "owner";
  if (action === "organization.manage" || action === "organization.audit")
    return !member.guest && ["owner", "admin"].includes(member.role);
  if (action === "organization.billing") return !member.guest && ["owner", "billing"].includes(member.role);
  if (action === "organization.spend") return !member.guest && ["owner", "admin", "billing"].includes(member.role);
  if (action === "project.create") return !member.guest && member.role !== "viewer";
  let projectId = resource.projectId;
  if (action.startsWith("workspace.")) {
    if (!resource.workspaceId) return false;
    const [workspace] = await db
      .select({ projectId: agentWorkspaces.projectId })
      .from(agentWorkspaces)
      .where(
        and(
          eq(agentWorkspaces.id, resource.workspaceId),
          eq(agentWorkspaces.accountId, ctx.accountId),
          eq(agentWorkspaces.ownerUserId, ctx.userId),
        ),
      );
    if (!workspace) return false;
    projectId = workspace.projectId;
  }
  if (!projectId) return false;
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.accountId, ctx.accountId)));
  if (!project) return false;
  const role = await effectiveProjectRole(db, ctx, projectId);
  if (!role) return false;
  if (["project.read", "project.comment", "workspace.read"].includes(action)) return true;
  if (member.guest || member.role === "viewer") return false;
  if (action === "project.admin") return role === "admin";
  return ["member", "admin"].includes(role);
}

export async function requireAction(
  db: Executor,
  ctx: AuthContext,
  action: AuthorizationAction,
  resource: AuthorizationResource = {},
) {
  if (!(await can(db, ctx, action, resource)))
    throw notFound(resource.workspaceId ? "Workspace" : resource.projectId ? "Project" : "Organization");
}

export async function requireProjectRole(db: Executor, ctx: AuthContext, projectId: string, role: ProjectRole) {
  const action = role === "admin" ? "project.admin" : role === "member" ? "project.write" : "project.read";
  await requireAction(db, ctx, action, { projectId });
  return { id: projectId, accountId: ctx.accountId };
}

/* Every private lookup checks tenant, membership and owner in the query itself. A miss is
   NOT_FOUND whether the row is absent or someone else's. */
export async function requireProjectMember(db: Executor, ctx: AuthContext, projectId: string) {
  const [row] = await db
    .select({ id: projects.id, accountId: projects.accountId })
    .from(projects)
    .where(
      and(eq(projects.id, projectId), eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)),
    );
  if (!row) throw notFound("Project");
  return row;
}

export async function requireOwnWorkspace(db: Executor, ctx: AuthContext, workspaceId: string, { lock = false } = {}) {
  const query = db
    .select({ workspace: agentWorkspaces })
    .from(agentWorkspaces)
    .where(
      and(
        eq(agentWorkspaces.id, workspaceId),
        eq(agentWorkspaces.accountId, ctx.accountId),
        eq(agentWorkspaces.ownerUserId, ctx.userId),
        projectAccessCondition(ctx, agentWorkspaces.projectId),
      ),
    );
  const [row] = await (lock ? query.for("update", { of: agentWorkspaces }) : query);
  if (!row) throw notFound("Workspace");
  return row.workspace;
}
