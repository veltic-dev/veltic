import {
  effectiveProjectIds,
  organizationMember,
  requireOrgRole,
  requireProjectMember,
  requireProjectRole,
  schema,
} from "@veltic/db";
import { notFound, staleRevision, VelticError, type AuthContext, type DeskDefinition } from "@veltic/shared";
import { and, eq } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
export type DeskRow = typeof schema.productAgents.$inferSelect;
export async function authorizeDesk(ctx: OpCtx, row: DeskRow, manage = false) {
  if (row.accountId !== ctx.accountId) throw notFound("Desk");
  const member = await organizationMember(ctx.db, ctx);
  if (!member) throw notFound("Desk");
  if (row.scope === "personal") {
    if (row.ownerUserId !== ctx.userId || (manage && (member.guest || member.role === "viewer")))
      throw notFound("Desk");
    return;
  }
  if (row.scope === "project") {
    if (!row.projectId) throw notFound("Desk");
    if (manage) await requireProjectRole(ctx.db, ctx, row.projectId, "admin");
    else await requireProjectMember(ctx.db, ctx, row.projectId);
    return;
  }
  if (member.guest) throw notFound("Desk");
  if (manage) await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
}
export async function deskCanManage(ctx: OpCtx, row: DeskRow) {
  try {
    await authorizeDesk(ctx, row, true);
    return true;
  } catch {
    return false;
  }
}
export async function authorizeDeskSetup(ctx: OpCtx, row: DeskRow) {
  await authorizeDesk(ctx, row, row.scope === "organization");
}
export async function memberDesk(
  ctx: OpCtx,
  deskId: string,
  expectedRevision?: number,
  manage = false,
  allowDeleted = false,
) {
  const [row] = await ctx.db
    .select()
    .from(schema.productAgents)
    .where(and(eq(schema.productAgents.id, deskId), eq(schema.productAgents.accountId, ctx.accountId)))
    .for("update");
  if (!row || (row.deletedAt && !allowDeleted)) throw notFound("Desk");
  await authorizeDesk(ctx, row, manage);
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("Desk");
  return row;
}
export async function visibleProjects(ctx: OpCtx) {
  return new Set(await effectiveProjectIds(ctx.db, ctx));
}
export async function validateCoverage(
  ctx: OpCtx,
  row: Pick<DeskRow, "scope" | "projectId">,
  definition: DeskDefinition,
) {
  if (definition.tools.includes("private_activity") && row.scope !== "personal")
    throw new VelticError("BAD_REQUEST", "Private agent activity is available only to a personal desk.");
  if (
    row.scope === "project" &&
    (definition.coverage.allProjects || definition.coverage.projectIds.some((p) => p !== row.projectId))
  )
    throw notFound("Covered project");
  for (const projectId of definition.coverage.projectIds) {
    if (row.scope !== "organization") await requireProjectMember(ctx.db, ctx, projectId);
    else {
      const [project] = await ctx.db
        .select({ id: schema.projects.id })
        .from(schema.projects)
        .where(and(eq(schema.projects.id, projectId), eq(schema.projects.accountId, ctx.accountId)));
      if (!project) throw notFound("Covered project");
    }
  }
  if (definition.engine === "walkthrough" && row.scope !== "project") throw notFound("Walkthrough project");
}
const managing = new Set([
  "improve",
  "improvements",
  "tryImprovement",
  "approveImprovement",
  "dismissImprovement",
  "improvementSchedule",
  "create",
  "update",
  "draftRun",
  "promote",
  "rollback",
  "pause",
  "resume",
  "run",
  "delete",
  "forget",
  "deliveryRules",
]);
export async function authorizeDeskOperation(
  ctx: OpCtx,
  name: string,
  input: Record<string, unknown>,
  storedResult?: unknown,
) {
  const action = name.slice("desks.".length);
  if (typeof input.deskId === "string") {
    const row = await memberDesk(ctx, input.deskId, undefined, managing.has(action), action === "delete");
    if (action === "improve" && storedResult !== undefined) {
      const proposalId = (storedResult as { id?: unknown } | null)?.id;
      if (typeof proposalId !== "string") throw notFound("Proposal");
      const { improvementFor } = await import("./improvements.ts");
      await improvementFor(ctx, row, proposalId);
    }
    if (
      ["tryImprovement", "approveImprovement", "dismissImprovement"].includes(action) &&
      typeof input.proposalId === "string"
    ) {
      const { improvementFor } = await import("./improvements.ts");
      await improvementFor(ctx, row, input.proposalId);
    }
    if (["versions", "diffVersions", "memory", "scorecard"].includes(action)) await authorizeDeskSetup(ctx, row);
    if (action === "publishBriefItem") {
      const { authorizeBriefItemPublication } = await import("./publish.ts");
      await authorizeBriefItemPublication(ctx, row, String(input.runId), String(input.itemId));
    }
    return;
  }
  if (typeof input.projectId === "string" && input.scope !== "project")
    await requireProjectMember(ctx.db, ctx, input.projectId);
  if (input.scope === "project") {
    if (typeof input.projectId !== "string") throw notFound("Project");
    if (action === "create") await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    else await requireProjectMember(ctx.db, ctx, input.projectId);
  }
  if (action === "create" && input.scope === "personal") {
    const member = await organizationMember(ctx.db, ctx);
    if (!member || member.guest || member.role === "viewer") throw notFound("Desk");
  }
  if (action === "create" && input.scope === "organization") await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
}
export const deskAuth = (row: DeskRow): AuthContext => ({
  accountId: row.accountId,
  userId: row.ownerUserId ?? row.serviceUserId,
});
