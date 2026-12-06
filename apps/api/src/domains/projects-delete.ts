import { stopLiveWorkspace } from "@veltic/agents";
import {
  can,
  effectiveProjectRole,
  organizationMember,
  schedule,
  schema,
  type Executor,
  type JobHandler,
} from "@veltic/db";
import { deleteProjectGit, stopProjectReviewChecks } from "@veltic/gitsvc";
import { deleteWorkspaceBackups, driverFor } from "@veltic/sandbox";
import { notFound, staleRevision, VelticError, type ProjectDeletion, type WorkspaceBody } from "@veltic/shared";
import { id } from "@veltic/shared";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { OpCtx } from "../op.ts";
import { scrubProjectRecords } from "./projects-delete-data.ts";

const { projects, projectDeletions, agentWorkspaces, jobs, sandboxes } = schema;
const DELETE_JOB = "projects.delete";
const FAILED_MESSAGE = "Project deletion failed. Retry to finish removing its data.";
const view = (row: typeof projectDeletions.$inferSelect): ProjectDeletion => ({
  projectId: row.projectId,
  jobId: row.jobId,
  status: row.status,
  error: row.error,
});

export async function authorizeProjectDeletion(ctx: OpCtx, projectId: string, allowCompleted = false) {
  const member = await organizationMember(ctx.db, ctx);
  if (!member || member.guest) throw notFound("Project");
  const [project] = await ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), eq(projects.id, projectId)));
  if (!project) {
    if (allowCompleted) {
      const [previous] = await ctx.db
        .select()
        .from(projectDeletions)
        .where(
          and(
            eq(projectDeletions.accountId, ctx.accountId),
            eq(projectDeletions.projectId, projectId),
            eq(projectDeletions.requestedByUserId, ctx.userId),
            eq(projectDeletions.status, "succeeded"),
          ),
        );
      if (previous) return;
    }
    throw notFound("Project");
  }
  if (["owner", "admin"].includes(member.role)) return;
  if (!(await can(ctx.db, ctx, "project.admin", { projectId }))) throw notFound("Project");
}

export async function getProjectDeletion(ctx: OpCtx, input: { projectId: string; jobId: string }) {
  const [row] = await ctx.db
    .select()
    .from(projectDeletions)
    .where(
      and(
        eq(projectDeletions.accountId, ctx.accountId),
        eq(projectDeletions.projectId, input.projectId),
        eq(projectDeletions.jobId, input.jobId),
      ),
    );
  if (!row) throw notFound("Project deletion");
  const member = await organizationMember(ctx.db, ctx);
  if (!member || member.guest) throw notFound("Project deletion");
  if (row.requestedByUserId !== ctx.userId && !["owner", "admin"].includes(member.role))
    await authorizeProjectDeletion(ctx, input.projectId);
  return view(row);
}

export async function deleteProject(
  ctx: OpCtx,
  input: { projectId: string; confirmation: string; expectedRevision: number },
) {
  const [project] = await ctx.db
    .select()
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), eq(projects.id, input.projectId)))
    .for("update");
  if (!project) throw notFound("Project");
  if (input.confirmation !== project.name)
    throw new VelticError("BAD_REQUEST", "Type the project name exactly to delete it.");
  if (project.revision !== input.expectedRevision) throw staleRevision("This project");
  const settings = project.settings as { deletion?: { jobId: string } } & Record<string, unknown>;
  if (settings.deletion) {
    const current = await getProjectDeletion(ctx, { projectId: project.id, jobId: settings.deletion.jobId });
    if (current.status !== "failed") return current;
    await ctx.db
      .update(projectDeletions)
      .set({ status: "pending", error: null, completedAt: null })
      .where(eq(projectDeletions.jobId, current.jobId));
    await schedule(ctx.db, {
      accountId: ctx.accountId,
      kind: DELETE_JOB,
      payload: { jobId: current.jobId, projectId: project.id },
    });
    return { ...current, status: "pending" as const, error: null };
  }
  const [job] = await ctx.db
    .insert(jobs)
    .values({ accountId: ctx.accountId, kind: DELETE_JOB, runAt: new Date(), payload: { projectId: project.id } })
    .returning();
  const [deletion] = await ctx.db
    .insert(projectDeletions)
    .values({ accountId: ctx.accountId, projectId: project.id, jobId: job!.id, requestedByUserId: ctx.userId })
    .returning();
  await ctx.db
    .update(jobs)
    .set({ payload: { projectId: project.id, jobId: job!.id } })
    .where(eq(jobs.id, job!.id));
  await ctx.db
    .update(projects)
    .set({
      settings: { ...settings, deletion: { jobId: job!.id } },
      revision: project.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(projects.id, project.id));

  const workspaces = await ctx.db
    .select()
    .from(agentWorkspaces)
    .where(and(eq(agentWorkspaces.accountId, ctx.accountId), eq(agentWorkspaces.projectId, project.id)))
    .for("update");
  for (const workspace of workspaces) {
    const body = structuredClone(workspace.body as WorkspaceBody);
    body.projectDeletion = true;
    body.generation = (body.generation ?? 0) + 1;
    delete body.pending;
    if (body.live) body.live = { ...body.live, turn: "idle", queue: [], stopPending: false };
    await ctx.db
      .update(agentWorkspaces)
      .set({ status: "stopped", body, revision: workspace.revision + 1, updatedAt: new Date() })
      .where(eq(agentWorkspaces.id, workspace.id));
  }
  const ids = workspaces.map((workspace) => workspace.id);
  if (ids.length) {
    await ctx.db
      .update(schema.gitTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(schema.gitTokens.accountId, ctx.accountId), inArray(schema.gitTokens.workspaceId, ids)));
    await ctx.db
      .update(schema.integrationMcpTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(schema.integrationMcpTokens.accountId, ctx.accountId),
          inArray(schema.integrationMcpTokens.workspaceId, ids),
        ),
      );
    await ctx.db
      .update(schema.automations)
      .set({
        body: sql`${schema.automations.body} || '{"status":"paused","nextRun":null}'::jsonb`,
        revision: sql`${schema.automations.revision} + 1`,
      })
      .where(and(eq(schema.automations.accountId, ctx.accountId), inArray(schema.automations.workspaceId, ids)));
  }
  await ctx.db
    .update(schema.previewGrants)
    .set({ revokedAt: new Date() })
    .where(and(eq(schema.previewGrants.accountId, ctx.accountId), eq(schema.previewGrants.projectId, project.id)));
  await ctx.db
    .update(schema.productAgents)
    .set({
      status: "paused",
      deletedAt: new Date(),
      nextRunAt: null,
      revision: sql`${schema.productAgents.revision} + 1`,
    })
    .where(and(eq(schema.productAgents.accountId, ctx.accountId), eq(schema.productAgents.projectId, project.id)));
  await ctx.db
    .update(schema.productAgentRuns)
    .set({ status: "stopped", reservedUsd: 0, completedAt: new Date() })
    .where(
      and(
        eq(schema.productAgentRuns.accountId, ctx.accountId),
        eq(schema.productAgentRuns.projectId, project.id),
        eq(schema.productAgentRuns.status, "queued"),
      ),
    );
  return view(deletion!);
}

async function removeProjectData(db: Executor, accountId: string, projectId: string, workspaceIds: string[]) {
  const removeRealtime = await scrubProjectRecords(db, accountId, projectId, workspaceIds);
  /* Billing records retain dated amounts after their source data is removed. */
  await db
    .update(schema.memberSpend)
    .set({ projectId: null, workspaceId: null, productRunId: null })
    .where(and(eq(schema.memberSpend.accountId, accountId), eq(schema.memberSpend.projectId, projectId)));
  await db
    .delete(schema.deskDeliveries)
    .where(and(eq(schema.deskDeliveries.accountId, accountId), eq(schema.deskDeliveries.projectId, projectId)));
  await db
    .delete(schema.deskInbox)
    .where(and(eq(schema.deskInbox.accountId, accountId), eq(schema.deskInbox.projectId, projectId)));
  await db
    .delete(schema.productSuggestions)
    .where(and(eq(schema.productSuggestions.accountId, accountId), eq(schema.productSuggestions.projectId, projectId)));
  await db
    .delete(schema.productImpactChecks)
    .where(
      and(eq(schema.productImpactChecks.accountId, accountId), eq(schema.productImpactChecks.projectId, projectId)),
    );
  await db
    .delete(schema.productAgentMemory)
    .where(and(eq(schema.productAgentMemory.accountId, accountId), eq(schema.productAgentMemory.projectId, projectId)));
  await db
    .delete(schema.productAgentRuns)
    .where(and(eq(schema.productAgentRuns.accountId, accountId), eq(schema.productAgentRuns.projectId, projectId)));
  if (workspaceIds.length)
    await db
      .delete(sandboxes)
      .where(and(eq(sandboxes.accountId, accountId), inArray(sandboxes.workspaceId, workspaceIds)));
  await db.delete(projects).where(and(eq(projects.accountId, accountId), eq(projects.id, projectId)));
  await removeRealtime();
}

async function hasActiveProjectDesks(db: Executor, accountId: string, projectId: string) {
  const { productAgentRuns: runs, productAgents: desks, deskVersions: versions } = schema;
  const active = await db
    .select({ run: runs, desk: desks, definition: versions.definition })
    .from(runs)
    .innerJoin(desks, and(eq(desks.id, runs.agentId), eq(desks.accountId, runs.accountId)))
    .leftJoin(
      versions,
      and(
        eq(versions.id, sql`coalesce(${runs.versionId}, ${desks.activeVersionId})`),
        eq(versions.accountId, runs.accountId),
      ),
    )
    .where(and(eq(runs.accountId, accountId), eq(runs.status, "running"), isNull(runs.completedAt)));
  for (const { run, desk, definition } of active) {
    if (run.projectId === projectId || desk.projectId === projectId) return true;
    const captured =
      run.inputs.some((input) => {
        if (input.projectId === projectId) return true;
        if (input.kind !== "private_activity" || !input.data || typeof input.data !== "object") return false;
        const activities = (input.data as { activities?: unknown }).activities;
        return (
          Array.isArray(activities) &&
          activities.some(
            (item: unknown) =>
              item && typeof item === "object" && (item as { projectId?: string }).projectId === projectId,
          )
        );
      }) ||
      run.brief?.items.some((item) => item.product.projectId === projectId) ||
      run.brief?.checked.some((item) => item.projectId === projectId);
    if (captured) return true;
    if (run.projectId || desk.projectId) continue;
    const coverage = definition?.coverage ?? desk.coverage;
    const privateActivity = definition?.tools.includes("private_activity") ?? false;
    if (!privateActivity && !coverage.allProjects && !coverage.projectIds.includes(projectId)) continue;
    if (desk.scope !== "personal") return true;
    if (desk.ownerUserId && (await effectiveProjectRole(db, { accountId, userId: desk.ownerUserId }, projectId)))
      return true;
  }
  return false;
}

export const projectDeletionJobs: Record<string, JobHandler> = {
  [DELETE_JOB]: async (db, job) => {
    const [deletion] = await db
      .select()
      .from(projectDeletions)
      .where(and(eq(projectDeletions.accountId, job.accountId), eq(projectDeletions.jobId, String(job.payload.jobId))))
      .for("update");
    if (!deletion || deletion.status !== "pending") return;
    const [project] = await db
      .select()
      .from(projects)
      .where(and(eq(projects.accountId, job.accountId), eq(projects.id, deletion.projectId)));
    if (!project) {
      await db
        .update(projectDeletions)
        .set({ status: "succeeded", completedAt: new Date() })
        .where(eq(projectDeletions.jobId, deletion.jobId));
      return;
    }
    const [importing] = await db
      .select({ id: schema.projectImports.projectId })
      .from(schema.projectImports)
      .where(
        and(
          eq(schema.projectImports.accountId, job.accountId),
          eq(schema.projectImports.projectId, project.id),
          gt(schema.projectImports.leaseExpiresAt, new Date()),
        ),
      );
    if (importing) {
      await schedule(db, {
        accountId: job.accountId,
        kind: DELETE_JOB,
        payload: { jobId: deletion.jobId, projectId: project.id },
        delayMs: 1000,
      });
      return;
    }
    const workspaces = await db
      .select()
      .from(agentWorkspaces)
      .where(and(eq(agentWorkspaces.accountId, job.accountId), eq(agentWorkspaces.projectId, project.id)));
    const deleted = await db
      .select({ result: schema.operations.result })
      .from(schema.operations)
      .where(
        and(
          eq(schema.operations.accountId, job.accountId),
          eq(schema.operations.projectId, project.id),
          eq(schema.operations.name, "agents.delete"),
        ),
      );
    const historical = deleted.flatMap((operation) => {
      const parsed = id.safeParse((operation.result as { id?: unknown } | null)?.id);
      return parsed.success ? [parsed.data] : [];
    });
    const workspaceIds = [...new Set([...workspaces.map((row) => row.id), ...historical])];
    try {
      for (const workspaceId of workspaceIds) await stopLiveWorkspace(workspaceId);
      await stopProjectReviewChecks(job.accountId, project.id);
      /* Another process may still be finishing a check transaction and its final cleanup. */
      await db
        .select({ id: schema.sharedChanges.id })
        .from(schema.sharedChanges)
        .where(and(eq(schema.sharedChanges.accountId, job.accountId), eq(schema.sharedChanges.projectId, project.id)))
        .for("update");
      const checks = await db
        .select()
        .from(schema.reviewSandboxes)
        .where(
          and(eq(schema.reviewSandboxes.accountId, job.accountId), eq(schema.reviewSandboxes.projectId, project.id)),
        )
        .for("update");
      for (const check of checks) {
        const driver = driverFor(check.driver);
        if ((await driver.status(check)) === "running") await driver.stop(check);
        await driver.destroy(check);
        await db.delete(schema.reviewSandboxes).where(eq(schema.reviewSandboxes.workspaceId, check.workspaceId));
      }
      const current = workspaceIds.length
        ? await db.select().from(agentWorkspaces).where(inArray(agentWorkspaces.id, workspaceIds))
        : [];
      if (
        current.some((row) => {
          const body = row.body as WorkspaceBody;
          return body.modelReservation || body.automationBudget?.inFlight;
        })
      ) {
        await schedule(db, {
          accountId: job.accountId,
          kind: DELETE_JOB,
          payload: { jobId: deletion.jobId, projectId: project.id },
          delayMs: 1000,
        });
        return;
      }
      if (await hasActiveProjectDesks(db, job.accountId, project.id)) {
        await schedule(db, {
          accountId: job.accountId,
          kind: DELETE_JOB,
          payload: { jobId: deletion.jobId, projectId: project.id },
          delayMs: 1000,
        });
        return;
      }
      const boxes = workspaceIds.length
        ? await db
            .select()
            .from(sandboxes)
            .where(and(eq(sandboxes.accountId, job.accountId), inArray(sandboxes.workspaceId, workspaceIds)))
        : [];
      for (const box of boxes) {
        const driver = driverFor(box.driver);
        const ref = { ...box, headers: box.headers as Record<string, string> };
        if ((await driver.status(ref)) === "running") await driver.stop(ref);
        await driver.destroy(ref);
        if (box.driver === "host") {
          const [pending] = await db
            .select({ id: schema.hostDeletes.id })
            .from(schema.hostDeletes)
            .where(
              and(eq(schema.hostDeletes.accountId, job.accountId), eq(schema.hostDeletes.workspaceId, box.workspaceId)),
            );
          if (pending) {
            await schedule(db, {
              accountId: job.accountId,
              kind: DELETE_JOB,
              payload: { jobId: deletion.jobId, projectId: project.id },
              delayMs: 1000,
            });
            return;
          }
        }
      }
      const backups = workspaceIds.length
        ? await db
            .select()
            .from(schema.sandboxBackups)
            .where(
              and(
                eq(schema.sandboxBackups.accountId, job.accountId),
                inArray(schema.sandboxBackups.workspaceId, workspaceIds),
              ),
            )
        : [];
      for (const workspaceId of workspaceIds)
        await deleteWorkspaceBackups({
          accountId: job.accountId,
          workspaceId,
          backupIds: backups.filter((backup) => backup.workspaceId === workspaceId).map((backup) => backup.id),
        });
      const repos = await db
        .select({ id: schema.repositories.id })
        .from(schema.repositories)
        .where(and(eq(schema.repositories.accountId, job.accountId), eq(schema.repositories.projectId, project.id)));
      await deleteProjectGit(
        job.accountId,
        repos.map((repo) => repo.id),
        workspaceIds,
        (await db.select({ id: schema.user.id }).from(schema.user)).map((user) => user.id),
      );
      await db.transaction(async (tx) => {
        await removeProjectData(tx, job.accountId, project.id, workspaceIds);
        await tx
          .update(projectDeletions)
          .set({ status: "succeeded", error: null, completedAt: new Date() })
          .where(eq(projectDeletions.jobId, deletion.jobId));
      });
    } catch {
      await db
        .update(projectDeletions)
        .set({ status: "failed", error: FAILED_MESSAGE, completedAt: new Date() })
        .where(eq(projectDeletions.jobId, deletion.jobId));
    }
  },
};
