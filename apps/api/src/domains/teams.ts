import { liveMode } from "@veltic/agents";
import {
  can,
  effectiveProjectIds,
  effectiveProjectMembers,
  requireAction,
  requireOrgRole,
  requireProjectRole,
  schema,
  type Executor,
} from "@veltic/db";
import {
  contracts,
  modelPolicy,
  notFound,
  staleRevision,
  teamSettings,
  VelticError,
  type TeamSettings,
  ORGANIZATION_AUDIT_ACTIONS,
} from "@veltic/shared";
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const {
  accounts,
  accountMembers,
  projects,
  projectMembers,
  teams,
  teamMembers,
  teamProjects,
  memberSpend,
  agentWorkspaces,
  operations,
  user,
} = schema;
const bad = (message: string) => new VelticError("BAD_REQUEST", message);
const round = (n: number) => Math.round(n * 10_000) / 10_000;

async function account(ctx: OpCtx, expectedRevision?: number) {
  const [row] = await ctx.db.select().from(accounts).where(eq(accounts.id, ctx.accountId)).for("update");
  if (!row) throw notFound("Organization");
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("Organization");
  return row;
}
async function checkedTeam(ctx: OpCtx, teamId: string, expectedRevision: number) {
  await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
  const [row] = await ctx.db
    .select()
    .from(teams)
    .where(and(eq(teams.id, teamId), eq(teams.accountId, ctx.accountId)))
    .for("update");
  if (!row) throw notFound("Team");
  if (row.revision !== expectedRevision) throw staleRevision("Team");
  return row;
}
async function view(db: Executor, row: typeof teams.$inferSelect) {
  const [members, grants] = await Promise.all([
    db
      .select()
      .from(teamMembers)
      .where(and(eq(teamMembers.accountId, row.accountId), eq(teamMembers.teamId, row.id)))
      .orderBy(asc(teamMembers.userId)),
    db
      .select({ projectId: teamProjects.projectId, role: teamProjects.role })
      .from(teamProjects)
      .where(and(eq(teamProjects.accountId, row.accountId), eq(teamProjects.teamId, row.id)))
      .orderBy(asc(teamProjects.projectId)),
  ]);
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    settings: teamSettings.parse(row.settings),
    members: members.map((m) => m.userId),
    projects: grants,
  };
}
async function bump(
  ctx: OpCtx,
  row: typeof teams.$inferSelect,
  patch: { name?: string; settings?: TeamSettings } = {},
) {
  const [saved] = await ctx.db
    .update(teams)
    .set({ ...patch, revision: row.revision + 1 })
    .where(eq(teams.id, row.id))
    .returning();
  return view(ctx.db, saved!);
}
async function policy(ctx: OpCtx, settings: TeamSettings) {
  if (!settings.modelPolicy) return settings;
  const row = await account(ctx);
  const doc = row.settings as { models?: unknown };
  const org = modelPolicy.parse(doc.models ?? { kindsOff: [], labsOff: [] });
  return {
    ...settings,
    modelPolicy: {
      kindsOff: [...new Set([...org.kindsOff, ...settings.modelPolicy.kindsOff])],
      labsOff: [...new Set([...org.labsOff, ...settings.modelPolicy.labsOff])],
    },
  };
}
async function member(ctx: OpCtx, userId: string, expectedRevision?: number) {
  const [row] = await ctx.db
    .select({ membership: accountMembers, name: user.name, email: user.email })
    .from(accountMembers)
    .innerJoin(user, eq(user.id, accountMembers.userId))
    .where(and(eq(accountMembers.accountId, ctx.accountId), eq(accountMembers.userId, userId)))
    .for("update", { of: accountMembers });
  if (!row) throw notFound("Member");
  if (expectedRevision !== undefined && row.membership.revision !== expectedRevision) throw staleRevision("Member");
  return row;
}
const memberView = (row: Awaited<ReturnType<typeof member>>) => ({
  ...row.membership,
  name: row.name,
  email: row.email,
});
async function preserveProjectAdmins(ctx: OpCtx, userId: string) {
  const grants = await ctx.db
    .select({ projectId: projectMembers.projectId })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.accountId, ctx.accountId),
        eq(projectMembers.userId, userId),
        eq(projectMembers.role, "admin"),
      ),
    );
  for (const grant of grants) await ensureAdmin(ctx, grant.projectId, userId, "viewer", false);
}

async function ensureAdmin(ctx: OpCtx, projectId: string, userId: string, role: string, present: boolean) {
  if (present && role === "admin") return;
  const [old] = await ctx.db
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.accountId, ctx.accountId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, userId),
      ),
    );
  if (old?.role !== "admin") return;
  const others = await ctx.db
    .select()
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.accountId, ctx.accountId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.role, "admin"),
        ne(projectMembers.userId, userId),
      ),
    );
  if (!others.length) throw bad("Assign another project Admin first.");
}

export const teamOps = {
  projectPeople: op(contracts.projectPeople, async (ctx, { projectId }) => {
    await requireProjectRole(ctx.db, ctx, projectId, "viewer");
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.accountId, ctx.accountId)));
    const effective = await effectiveProjectMembers(ctx.db, ctx.accountId, [projectId]);
    const direct = await ctx.db
      .select()
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.accountId, ctx.accountId)));
    const inherited = await ctx.db
      .select({
        userId: teamMembers.userId,
        id: teams.id,
        name: teams.name,
        role: teamProjects.role,
      })
      .from(teamProjects)
      .innerJoin(teams, and(eq(teams.id, teamProjects.teamId), eq(teams.accountId, ctx.accountId)))
      .innerJoin(teamMembers, and(eq(teamMembers.teamId, teams.id), eq(teamMembers.accountId, ctx.accountId)))
      .where(and(eq(teamProjects.projectId, projectId), eq(teamProjects.accountId, ctx.accountId)))
      .orderBy(asc(teams.name));
    const people = effective.length
      ? await ctx.db
          .select({
            userId: user.id,
            name: user.name,
            email: user.email,
            guest: accountMembers.guest,
          })
          .from(accountMembers)
          .innerJoin(user, eq(user.id, accountMembers.userId))
          .where(
            and(
              eq(accountMembers.accountId, ctx.accountId),
              inArray(
                user.id,
                effective.map((m) => m.userId),
              ),
            ),
          )
          .orderBy(asc(accountMembers.createdAt))
      : [];
    return {
      projectId,
      revision: project!.revision,
      canManage: await can(ctx.db, ctx, "project.admin", { projectId }),
      members: people.map((person) => ({
        ...person,
        role: effective.find((m) => m.userId === person.userId)!.role,
        directRole: direct.find((m) => m.userId === person.userId)?.role ?? null,
        viaTeams: inherited.filter((m) => m.userId === person.userId).map(({ id, name, role }) => ({ id, name, role })),
      })),
    };
  }),
  list: op(contracts.listTeams, async (ctx) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    const rows = await ctx.db
      .select()
      .from(teams)
      .where(eq(teams.accountId, ctx.accountId))
      .orderBy(asc(teams.createdAt));
    return Promise.all(rows.map((row) => view(ctx.db, row)));
  }),
  create: op(contracts.createTeam, async (ctx, input) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    const org = await account(ctx, input.expectedRevision);
    const [row] = await ctx.db
      .insert(teams)
      .values({ accountId: ctx.accountId, name: input.name, settings: await policy(ctx, input.settings) })
      .returning();
    await ctx.db
      .update(accounts)
      .set({ revision: org.revision + 1 })
      .where(eq(accounts.id, org.id));
    return view(ctx.db, row!);
  }),
  update: op(contracts.updateTeam, async (ctx, input) => {
    const row = await checkedTeam(ctx, input.teamId, input.expectedRevision);
    return bump(ctx, row, {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.settings ? { settings: await policy(ctx, input.settings) } : {}),
    });
  }),
  delete: op(contracts.deleteTeam, async (ctx, input) => {
    const row = await checkedTeam(ctx, input.teamId, input.expectedRevision);
    await ctx.db.delete(teams).where(eq(teams.id, row.id));
    return { revision: row.revision + 1 };
  }),
  setMember: op(contracts.setTeamMember, async (ctx, input) => {
    const row = await checkedTeam(ctx, input.teamId, input.expectedRevision);
    const target = await member(ctx, input.userId);
    if (target.membership.guest) throw bad("Guests have direct project membership only.");
    if (input.present)
      await ctx.db
        .insert(teamMembers)
        .values({ accountId: ctx.accountId, teamId: row.id, userId: input.userId })
        .onConflictDoNothing();
    else
      await ctx.db.delete(teamMembers).where(and(eq(teamMembers.teamId, row.id), eq(teamMembers.userId, input.userId)));
    return bump(ctx, row);
  }),
  setProject: op(contracts.setTeamProject, async (ctx, input) => {
    const row = await checkedTeam(ctx, input.teamId, input.expectedRevision);
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.accountId, ctx.accountId)));
    if (!project) throw notFound("Project");
    if (input.present)
      await ctx.db
        .insert(teamProjects)
        .values({ accountId: ctx.accountId, teamId: row.id, projectId: project.id, role: input.role })
        .onConflictDoUpdate({ target: [teamProjects.teamId, teamProjects.projectId], set: { role: input.role } });
    else
      await ctx.db
        .delete(teamProjects)
        .where(and(eq(teamProjects.teamId, row.id), eq(teamProjects.projectId, project.id)));
    return bump(ctx, row);
  }),
  members: op(contracts.listMembers, async (ctx) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin", "billing"]);
    const rows = await ctx.db
      .select({ membership: accountMembers, name: user.name, email: user.email })
      .from(accountMembers)
      .innerJoin(user, eq(user.id, accountMembers.userId))
      .where(eq(accountMembers.accountId, ctx.accountId))
      .orderBy(asc(accountMembers.createdAt));
    return rows.map(memberView);
  }),
  updateMember: op(contracts.updateMember, async (ctx, input) => {
    const actor = await requireOrgRole(ctx.db, ctx, ["owner", "admin", "billing"]);
    const row = await member(ctx, input.userId, input.expectedRevision);
    if (row.membership.role === "owner" || input.role === "owner")
      throw bad("Organization ownership cannot be changed here.");
    if (actor.role === "admin" && (input.role === "billing" || row.membership.role === "billing"))
      throw notFound("Billing");
    if (input.role !== undefined && actor.role === "billing") throw notFound("Member");
    if (input.monthlyLimit !== undefined && actor.role === "admin") throw notFound("Billing");
    if (row.membership.guest && input.role && input.role !== "viewer")
      throw bad("Guests use the organization Viewer role.");
    if (input.role === "viewer") await preserveProjectAdmins(ctx, input.userId);
    if (input.role === "viewer")
      await ctx.db
        .update(projectMembers)
        .set({ role: "viewer" })
        .where(
          and(
            eq(projectMembers.accountId, ctx.accountId),
            eq(projectMembers.userId, input.userId),
            inArray(projectMembers.role, ["admin", "member"]),
          ),
        );
    const [saved] = await ctx.db
      .update(accountMembers)
      .set({
        ...(input.role ? { role: input.role } : {}),
        ...(input.monthlyLimit !== undefined ? { monthlyLimit: input.monthlyLimit } : {}),
        revision: row.membership.revision + 1,
      })
      .where(and(eq(accountMembers.accountId, ctx.accountId), eq(accountMembers.userId, input.userId)))
      .returning();
    return { ...saved!, name: row.name, email: row.email };
  }),
  removeMember: op(contracts.removeMember, async (ctx, input) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    const row = await member(ctx, input.userId, input.expectedRevision);
    if (row.membership.role === "owner") throw bad("The organization owner cannot be removed.");
    await preserveProjectAdmins(ctx, input.userId);
    await ctx.db
      .delete(projectMembers)
      .where(and(eq(projectMembers.accountId, ctx.accountId), eq(projectMembers.userId, input.userId)));
    await ctx.db
      .delete(accountMembers)
      .where(and(eq(accountMembers.accountId, ctx.accountId), eq(accountMembers.userId, input.userId)));
    return { revision: row.membership.revision + 1 };
  }),
  setProjectMember: op(contracts.setProjectMember, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    const [project] = await ctx.db
      .select()
      .from(projects)
      .where(and(eq(projects.id, input.projectId), eq(projects.accountId, ctx.accountId)))
      .for("update");
    if (!project || project.revision !== input.expectedRevision) throw staleRevision("Project");
    const target = await member(ctx, input.userId);
    if ((target.membership.role === "viewer" || target.membership.guest) && !["viewer", "guest"].includes(input.role))
      throw bad("Organization Viewers can only be project Viewers or Guests.");
    await ensureAdmin(ctx, project.id, input.userId, input.role, input.present);
    if (input.present)
      await ctx.db
        .insert(projectMembers)
        .values({ accountId: ctx.accountId, projectId: project.id, userId: input.userId, role: input.role })
        .onConflictDoUpdate({ target: [projectMembers.projectId, projectMembers.userId], set: { role: input.role } });
    else
      await ctx.db
        .delete(projectMembers)
        .where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, input.userId)));
    await ctx.db
      .update(projects)
      .set({ revision: project.revision + 1 })
      .where(eq(projects.id, project.id));
    return { revision: project.revision + 1 };
  }),
  spendVisibility: op(contracts.spendVisibility, async (ctx) => {
    await requireAction(ctx.db, ctx, "organization.spendVisibility");
    const row = await account(ctx);
    return {
      showMemberSpend: (row.settings as { showMemberSpend?: boolean }).showMemberSpend !== false,
      revision: row.revision,
    };
  }),
  setSpendVisibility: op(contracts.setSpendVisibility, async (ctx, input) => {
    await requireOrgRole(ctx.db, ctx, ["owner"]);
    const row = await account(ctx, input.expectedRevision);
    await ctx.db
      .update(accounts)
      .set({
        settings: { ...(row.settings as object), showMemberSpend: input.showMemberSpend },
        revision: row.revision + 1,
      })
      .where(eq(accounts.id, row.id));
    return { showMemberSpend: input.showMemberSpend, revision: row.revision + 1 };
  }),
  spend: op(contracts.memberSpend, async (ctx) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin", "billing"]);
    const org = await account(ctx);
    if ((org.settings as { showMemberSpend?: boolean }).showMemberSpend === false) throw notFound("Member spend");
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const entries = await ctx.db
      .select({
        ownerUserId: memberSpend.ownerUserId,
        projectId: memberSpend.projectId,
        amount: memberSpend.amount,
        source: memberSpend.source,
        productRunId: memberSpend.productRunId,
        workspaceId: memberSpend.workspaceId,
        engine: sql<string | null>`${agentWorkspaces.body}->>'engine'`,
      })
      .from(memberSpend)
      .leftJoin(
        agentWorkspaces,
        and(eq(agentWorkspaces.id, memberSpend.workspaceId), eq(agentWorkspaces.accountId, memberSpend.accountId)),
      )
      .where(
        and(
          eq(memberSpend.accountId, ctx.accountId),
          gte(memberSpend.createdAt, start),
          lt(memberSpend.createdAt, end),
        ),
      )
      /* In live mode scripted agents' figures are simulated and never count, as in usage.organization. */
      .then((rows) => (liveMode() ? rows.filter((e) => !e.workspaceId || e.engine === "live") : rows));
    const members = await ctx.db
      .select({ userId: accountMembers.userId, monthlyLimit: accountMembers.monthlyLimit, name: user.name })
      .from(accountMembers)
      .innerJoin(user, eq(user.id, accountMembers.userId))
      .where(eq(accountMembers.accountId, ctx.accountId));
    const projectRows = await ctx.db.select().from(projects).where(eq(projects.accountId, ctx.accountId));
    const teamRows = await ctx.db.select().from(teams).where(eq(teams.accountId, ctx.accountId));
    const grants = await ctx.db.select().from(teamProjects).where(eq(teamProjects.accountId, ctx.accountId));
    // Desk billing lists shared desks only. Personal desk spend stays in member totals.
    const visibleProjects = new Set(await effectiveProjectIds(ctx.db, ctx));
    const deskRows = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(
        and(
          eq(schema.productAgents.accountId, ctx.accountId),
          inArray(schema.productAgents.scope, ["organization", "project"]),
        ),
      );
    const deskRuns = await ctx.db
      .select({ id: schema.productAgentRuns.id, deskId: schema.productAgentRuns.agentId })
      .from(schema.productAgentRuns)
      .where(
        and(
          eq(schema.productAgentRuns.accountId, ctx.accountId),
          inArray(
            schema.productAgentRuns.id,
            entries.flatMap((entry) => (entry.productRunId ? [entry.productRunId] : [])),
          ),
        ),
      );
    const sum = (rows: typeof entries) => round(rows.reduce((total, e) => total + e.amount, 0));
    return {
      month: start.toISOString().slice(0, 7),
      includesHistoricalEstimate: entries.some((e) => e.source === "baseline"),
      currency: "USD" as const,
      total: sum(entries),
      members: members.map((m) => ({
        id: m.userId,
        name: m.name,
        total: sum(entries.filter((e) => e.ownerUserId === m.userId)),
        limit: m.monthlyLimit,
      })),
      projects: projectRows.map((p) => ({
        id: p.id,
        name: p.name,
        total: sum(entries.filter((e) => e.projectId === p.id)),
        limit: null,
      })),
      teams: teamRows.map((team) => ({
        id: team.id,
        name: team.name,
        total: sum(entries.filter((e) => grants.some((g) => g.teamId === team.id && g.projectId === e.projectId))),
        limit: team.settings.monthlyBudget ?? null,
      })),
      desks: deskRows
        .filter((desk) => desk.scope === "organization" || (desk.projectId && visibleProjects.has(desk.projectId)))
        .map((desk) => {
          const runIds = new Set(deskRuns.filter((run) => run.deskId === desk.id).map((run) => run.id));
          return {
            id: desk.id,
            name: desk.name,
            scopeName:
              desk.scope === "organization"
                ? org.name
                : projectRows.find((project) => project.id === desk.projectId)!.name,
            total: sum(entries.filter((entry) => entry.productRunId && runIds.has(entry.productRunId))),
            limit: desk.settings.monthlyCap,
          };
        }),
    };
  }),
  audit: op(contracts.organizationAudit, async (ctx, input) => {
    await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    let cursor: { at: Date; id: string } | undefined;
    if (input.cursor) {
      const [at, id] = input.cursor.split("|");
      if (!at || !id || !Number.isFinite(Date.parse(at)) || !/^[a-f0-9-]{36}$/.test(id))
        throw bad("Invalid audit cursor.");
      cursor = { at: new Date(at), id };
    }
    const rows = await ctx.db
      .select({
        id: operations.id,
        actorId: operations.userId,
        projectId: operations.projectId,
        kind: operations.name,
        scope: operations.scope,
        createdAt: operations.createdAt,
        // Secrets: select only variable names from already sanitized results.
        secretNames: sql<
          string[] | null
        >`case when ${operations.name} in ('secrets.set', 'secrets.delete', 'secrets.importEnv', 'secrets.setMany') then
          case when jsonb_typeof(${operations.result}) = 'array' then array(select item->>'name' from jsonb_array_elements(${operations.result}) item)
          else array[${operations.result}->>'name'] end else null end`,
      })
      .from(operations)
      .where(
        and(
          eq(operations.accountId, ctx.accountId),
          or(
            and(eq(operations.scope, "account"), inArray(operations.name, ORGANIZATION_AUDIT_ACTIONS.account)),
            and(
              eq(operations.scope, "project"),
              isNotNull(operations.projectId),
              inArray(operations.name, ORGANIZATION_AUDIT_ACTIONS.project),
            ),
          ),
          eq(operations.status, "done"),
          input.actor ? eq(operations.userId, input.actor) : undefined,
          input.projectId ? eq(operations.projectId, input.projectId) : undefined,
          input.kind ? eq(operations.name, input.kind) : undefined,
          input.from ? gte(operations.createdAt, new Date(input.from)) : undefined,
          input.to ? lte(operations.createdAt, new Date(input.to)) : undefined,
          cursor
            ? or(
                lt(operations.createdAt, cursor.at),
                and(eq(operations.createdAt, cursor.at), lt(operations.id, cursor.id)),
              )
            : undefined,
        ),
      )
      .orderBy(desc(operations.createdAt), desc(operations.id))
      .limit(input.limit + 1);
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ secretNames, ...r }) => ({
        ...r,
        scope: r.scope as "account" | "project",
        createdAt: r.createdAt.toISOString(),
        ...(secretNames ? { secretNames } : {}),
      })),
      nextCursor: rows.length > input.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
    };
  }),
};
export const teamsRouter = t.router({
  projectPeople: asQuery(teamOps.projectPeople),
  list: asQuery(teamOps.list),
  create: asMutation(teamOps.create),
  update: asMutation(teamOps.update),
  delete: asMutation(teamOps.delete),
  setMember: asMutation(teamOps.setMember),
  setProject: asMutation(teamOps.setProject),
  members: asQuery(teamOps.members),
  updateMember: asMutation(teamOps.updateMember),
  removeMember: asMutation(teamOps.removeMember),
  setProjectMember: asMutation(teamOps.setProjectMember),
  spendVisibility: asQuery(teamOps.spendVisibility),
  setSpendVisibility: asMutation(teamOps.setSpendVisibility),
  spend: asQuery(teamOps.spend),
  audit: asQuery(teamOps.audit),
});
