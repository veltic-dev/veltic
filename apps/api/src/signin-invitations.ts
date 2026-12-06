import { schema, type Executor } from "@veltic/db";
import { invitationProjects, pendingSigninInvitations } from "@veltic/shared";
import { and, asc, eq, gt, inArray, isNull, notExists, sql } from "drizzle-orm";

export async function pendingInvitations(db: Executor, userId: string) {
  const { orgInvitations: invites, accounts, user, accountMembers, projects } = schema;
  const rows = await db
    .select({
      id: invites.id,
      accountId: invites.accountId,
      accountName: accounts.name,
      settings: accounts.settings,
      projects: invites.projects,
      role: invites.role,
      expiresAt: invites.expiresAt,
      revision: invites.revision,
    })
    .from(invites)
    .innerJoin(accounts, eq(accounts.id, invites.accountId))
    .innerJoin(
      user,
      and(eq(user.id, userId), eq(user.emailVerified, true), sql`lower(${user.email}) = ${invites.email}`),
    )
    .where(
      and(
        isNull(invites.acceptedAt),
        isNull(invites.revokedAt),
        gt(invites.expiresAt, new Date()),
        notExists(
          db
            .select({ id: accountMembers.userId })
            .from(accountMembers)
            .where(and(eq(accountMembers.accountId, invites.accountId), eq(accountMembers.userId, userId))),
        ),
      ),
    )
    .orderBy(asc(invites.createdAt));
  const invitations = await Promise.all(
    rows.map(async ({ settings, projects: grants, ...row }) => {
      const access = invitationProjects.parse(grants);
      const invitedProjects = access.length
        ? await db
            .select({ id: projects.id, name: projects.name })
            .from(projects)
            .where(
              and(
                eq(projects.accountId, row.accountId),
                inArray(
                  projects.id,
                  access.map((grant) => grant.projectId),
                ),
              ),
            )
        : [];
      const accountSettings = (settings ?? {}) as Record<string, unknown>;
      const identity = (accountSettings.identity ?? accountSettings) as Record<string, unknown>;
      const text = (key: string, fallback = "") => (typeof identity[key] === "string" ? identity[key] : fallback);
      return {
        ...row,
        accountMark: { color: text("color", "slate"), icon: text("icon"), image: text("image") },
        projects: access.flatMap((grant) => {
          const project = invitedProjects.find((item) => item.id === grant.projectId);
          return project ? [{ ...project, role: grant.role }] : [];
        }),
        expiresAt: row.expiresAt.toISOString(),
      };
    }),
  );
  return pendingSigninInvitations.parse(invitations);
}
