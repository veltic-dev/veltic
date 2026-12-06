import {
  effectiveProjectMembers,
  organizationMember,
  projectAccessCondition,
  requireAction,
  requireProjectMember,
  schema,
  type Executor,
} from "@veltic/db";
import { notFound, type AuthContext, type MyInvitation, type ProjectMembers } from "@veltic/shared";
import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { badRequest, initials, projectInvitations, projectMembers, projects, type Ctx } from "./common.ts";

/* Project membership. Members share tasks, published code and reviews; a member's private
   workspaces stay theirs. Removing someone revokes their project access at once, because
   every read checks membership. Invitations are pending until the invitee accepts; no
   email is sent. */
const { user } = schema;

export async function membersOf(db: Executor, ctx: AuthContext, projectId: string): Promise<ProjectMembers> {
  const memberships = await effectiveProjectMembers(db, ctx.accountId, [projectId]);
  const members = memberships.length
    ? await db
        .select({ userId: user.id, name: user.name, email: user.email })
        .from(user)
        .where(
          inArray(
            user.id,
            memberships.map((member) => member.userId),
          ),
        )
        .orderBy(asc(user.createdAt), asc(user.id))
    : [];
  const invitations = await db
    .select()
    .from(projectInvitations)
    .where(and(eq(projectInvitations.projectId, projectId), eq(projectInvitations.accountId, ctx.accountId)))
    .orderBy(asc(projectInvitations.createdAt));
  return {
    members: members.map((m) => ({
      ...m,
      initials: initials(m.name),
      role: memberships.find((member) => member.userId === m.userId)!.role,
    })),
    invitations: invitations.map((i) => ({
      id: i.id,
      projectId: i.projectId,
      email: i.email,
      createdAt: i.createdAt.toISOString(),
    })),
  };
}

export async function listProjectMembers({ db, ...ctx }: Ctx, input: { projectId: string }) {
  await requireProjectMember(db, ctx, input.projectId);
  return membersOf(db, ctx, input.projectId);
}

export async function inviteProjectMember({ db, ...ctx }: Ctx, input: { projectId: string; email: string }) {
  await requireAction(db, ctx, "project.write", { projectId: input.projectId });
  const current = await membersOf(db, ctx, input.projectId);
  if (
    current.members.some((m) => m.email.toLowerCase() === input.email) ||
    current.invitations.some((i) => i.email === input.email)
  )
    throw badRequest("That person is already in this project.");
  await db.insert(projectInvitations).values({
    accountId: ctx.accountId,
    projectId: input.projectId,
    email: input.email,
    invitedByUserId: ctx.userId,
  });
  return membersOf(db, ctx, input.projectId);
}

async function memberInvitation(db: Executor, ctx: AuthContext, invitationId: string) {
  const [row] = await db
    .select()
    .from(projectInvitations)
    .where(and(eq(projectInvitations.id, invitationId), eq(projectInvitations.accountId, ctx.accountId)));
  if (!row) throw notFound("Invitation");
  return row;
}

export async function revokeProjectInvitation({ db, ...ctx }: Ctx, input: { invitationId: string }) {
  const invitation = await memberInvitation(db, ctx, input.invitationId);
  await requireAction(db, ctx, "project.write", { projectId: invitation.projectId });
  await db.delete(projectInvitations).where(eq(projectInvitations.id, invitation.id));
  return membersOf(db, ctx, invitation.projectId);
}

export async function removeProjectMember({ db, ...ctx }: Ctx, input: { projectId: string; userId: string }) {
  await requireAction(db, ctx, "project.write", { projectId: input.projectId });
  if (input.userId === ctx.userId) throw badRequest("You can't remove yourself from a project.");
  const current = await effectiveProjectMembers(db, ctx.accountId, [input.projectId]);
  const admins = current.filter((member) => member.role === "admin");
  if (admins.length === 1 && admins[0]?.userId === input.userId)
    throw badRequest("Assign another project Admin first.");
  const removed = await db
    .delete(projectMembers)
    .where(and(eq(projectMembers.projectId, input.projectId), eq(projectMembers.userId, input.userId)))
    .returning();
  if (!removed.length) throw notFound("Member");
  return membersOf(db, ctx, input.projectId);
}

async function myEmail(db: Executor, ctx: AuthContext) {
  const [me] = await db.select({ email: user.email }).from(user).where(eq(user.id, ctx.userId));
  return me?.email.toLowerCase() ?? "";
}

export async function myProjectInvitations({ db, ...ctx }: Ctx): Promise<MyInvitation[]> {
  const email = await myEmail(db, ctx);
  const memberOf = db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)));
  const rows = await db
    .select({ invitation: projectInvitations, projectName: projects.name, invitedBy: user.name })
    .from(projectInvitations)
    .innerJoin(projects, eq(projects.id, projectInvitations.projectId))
    .leftJoin(user, eq(user.id, projectInvitations.invitedByUserId))
    .where(
      and(
        eq(projectInvitations.accountId, ctx.accountId),
        eq(projectInvitations.email, email),
        notInArray(projectInvitations.projectId, memberOf),
      ),
    )
    .orderBy(asc(projectInvitations.createdAt));
  return rows.map(({ invitation, projectName, invitedBy }) => ({
    id: invitation.id,
    projectId: invitation.projectId,
    projectName,
    invitedBy,
    createdAt: invitation.createdAt.toISOString(),
  }));
}

/* Only the person an invitation is addressed to can answer it. */
export async function respondToProjectInvitation(
  { db, ...ctx }: Ctx,
  input: { invitationId: string; accept: boolean },
) {
  const invitation = await memberInvitation(db, ctx, input.invitationId);
  if (invitation.email !== (await myEmail(db, ctx))) throw notFound("Invitation");
  const [project] = await db.select().from(projects).where(eq(projects.id, invitation.projectId));
  if (!project) throw notFound("Invitation");
  const member = await organizationMember(db, ctx);
  if (!member) throw notFound("Invitation");
  if (input.accept)
    await db
      .insert(projectMembers)
      .values({
        accountId: ctx.accountId,
        projectId: project.id,
        userId: ctx.userId,
        role: member.guest ? "guest" : member.role === "viewer" ? "viewer" : "member",
      })
      .onConflictDoNothing();
  await db.delete(projectInvitations).where(eq(projectInvitations.id, invitation.id));
  return { projectId: project.id, projectName: project.name, accepted: input.accept };
}
