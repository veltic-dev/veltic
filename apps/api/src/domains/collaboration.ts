import * as agents from "@veltic/agents";
import * as board from "@veltic/board";
import { requireOwnWorkspace, requireProjectMember, requireProjectRole, schedule, schema } from "@veltic/db";
import {
  contracts,
  notFound,
  staleRevision,
  VelticError,
  type ApprovedRunSummary,
  type RunSummaryContent,
  type TeammateHandoff,
  type WorkspaceBody,
} from "@veltic/shared";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { op, type OpCtx, type OpInput } from "../op.ts";
import { safeSummary, summaryForViewer } from "./collaboration-summary.ts";
import { asMutation, asQuery, t } from "../procedures.ts";

const { runSummaries, teammateHandoffs, sharedChanges, agentEvents, agentWorkspaces, repositories } = schema;
type SummaryRow = typeof runSummaries.$inferSelect;
type HandoffRow = typeof teammateHandoffs.$inferSelect;
const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const lines = (values: unknown[]) =>
  [
    ...new Set(
      values
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim().slice(0, 1000))
        .filter(Boolean),
    ),
  ].slice(0, 80);
const amount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
const badRequest = (message: string) => new VelticError("BAD_REQUEST", message);

function approvedView(row: SummaryRow, userId: string): ApprovedRunSummary {
  if (!row.shareId || !row.candidate || !row.approvedAt) throw notFound("Summary");
  return {
    shareId: row.shareId,
    candidate: row.candidate,
    authorUserId: row.ownerUserId,
    content: summaryForViewer(row.content, row.ownerUserId === userId),
    approvedAt: row.approvedAt.toISOString(),
  };
}

const handoffView = (row: HandoffRow, userId: string): TeammateHandoff => ({
  id: row.id,
  projectId: row.projectId,
  senderUserId: row.senderUserId,
  recipientUserId: row.recipientUserId,
  shareId: row.shareId,
  candidate: row.candidate,
  changes: row.changes as TeammateHandoff["changes"],
  summary: summaryForViewer(row.summary, row.senderUserId === userId),
  status: row.status,
  revision: row.revision,
  createdAt: row.createdAt.toISOString(),
});

async function memberShare(ctx: OpCtx, shareId: string) {
  const [resource] = await ctx.db
    .select({ projectId: sharedChanges.projectId })
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, ctx.accountId)));
  if (!resource) throw notFound("Snapshot");
  await requireProjectMember(ctx.db, ctx, resource.projectId);
  const [row] = await ctx.db
    .select()
    .from(sharedChanges)
    .where(and(eq(sharedChanges.id, shareId), eq(sharedChanges.accountId, ctx.accountId)));
  if (!row) throw notFound("Snapshot");
  return row;
}

async function approvedForShare(ctx: OpCtx, shareId: string) {
  const [row] = await ctx.db
    .select()
    .from(runSummaries)
    .where(and(eq(runSummaries.accountId, ctx.accountId), eq(runSummaries.shareId, shareId)));
  return row?.approvedAt ? row : null;
}

/* Raw event text and user/question data never enter the draft. Older runs without
   structured command facts leave that section empty for their owner to fill in. */
async function draftSummary(ctx: OpCtx, input: OpInput<typeof contracts.draftRunSummary>) {
  const workspace = await requireOwnWorkspace(ctx.db, ctx, input.workspaceId, { lock: true });
  if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
  const events = await ctx.db
    .select({ kind: agentEvents.kind, data: agentEvents.data })
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.accountId, ctx.accountId),
        eq(agentEvents.workspaceId, workspace.id),
        eq(agentEvents.ownerUserId, ctx.userId),
      ),
    )
    .orderBy(asc(agentEvents.seq));
  const facts = events.filter((event) => !["user", "agent", "question"].includes(event.kind));
  const plans = events
    .filter((event) => !["user", "question"].includes(event.kind))
    .flatMap((event) => {
      const plan = obj(event.data).plan;
      return Array.isArray(plan) ? plan.map((item) => (typeof item === "string" ? item : obj(item).text)) : [];
    });
  const usage = obj(obj(workspace.body).usage);
  const model = amount(usage.model);
  const compute = amount(usage.compute);
  const content: RunSummaryContent = {
    plan: lines(plans),
    commands: lines(
      facts
        .filter((event) => event.kind === "command")
        .map((event) => {
          const data = obj(event.data);
          return typeof data.command === "string"
            ? `${data.command}${data.simulated ? " (simulated)" : ""}`
            : undefined;
        }),
    ),
    checks: facts
      .filter((event) => event.kind === "check")
      .slice(-80)
      .map((event) => {
        const data = obj(event.data);
        const status = data.checkStatus;
        return {
          name:
            typeof data.checkName === "string"
              ? data.checkName.slice(0, 200)
              : typeof data.revision === "number"
                ? `Checks at working revision ${data.revision}`
                : "Recorded checks",
          status: status === "passed" || status === "failed" || status === "pending" ? status : "unknown",
        };
      }),
    cost: { model, compute, total: Math.round((model + compute) * 10_000) / 10_000 },
    decisions: lines(facts.filter((event) => event.kind === "decision").map((event) => obj(event.data).decision)),
  };
  const [row] = await ctx.db
    .insert(runSummaries)
    .values({
      accountId: ctx.accountId,
      projectId: workspace.projectId,
      ownerUserId: ctx.userId,
      workspaceId: workspace.id,
      workspaceRevision: workspace.revision,
      content,
    })
    .returning();
  if (!row) throw notFound("Summary");
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    workspaceRevision: row.workspaceRevision,
    content: safeSummary(content, (obj(workspace.body).repos ?? []) as string[]),
    revision: row.revision,
  };
}

async function approveSummary(ctx: OpCtx, input: OpInput<typeof contracts.approveRunSummary>) {
  const [summary] = await ctx.db
    .select()
    .from(runSummaries)
    .where(
      and(
        eq(runSummaries.id, input.summaryId),
        eq(runSummaries.accountId, ctx.accountId),
        eq(runSummaries.ownerUserId, ctx.userId),
      ),
    )
    .for("update");
  if (!summary?.workspaceId) throw notFound("Summary");
  await requireOwnWorkspace(ctx.db, ctx, summary.workspaceId);
  if (summary.revision !== input.expectedRevision) throw staleRevision("Summary");
  if (summary.approvedAt)
    throw badRequest("This summary is already approved. Draft another summary for a new candidate.");
  const share = await memberShare(ctx, input.shareId);
  await requireProjectRole(ctx.db, ctx, share.projectId, "member");
  if (
    share.authorUserId !== ctx.userId ||
    share.sourceWorkspaceId !== summary.workspaceId ||
    share.projectId !== summary.projectId
  )
    throw notFound("Snapshot");
  if (await approvedForShare(ctx, share.id))
    throw badRequest("This published candidate already has an approved summary.");
  const published = await board.getSharedChange(ctx, { shareId: share.id });
  const [saved] = await ctx.db
    .update(runSummaries)
    .set({
      shareId: share.id,
      candidate: published.candidate,
      content: safeSummary(input.content, [...new Set(published.files.map((file) => file.repo))]),
      approvedAt: new Date(),
      revision: summary.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(runSummaries.id, summary.id))
    .returning();
  await schedule(ctx.db, { accountId: ctx.accountId, kind: "repos.mirrorReview", payload: { shareId: share.id } });
  return approvedView(saved!, ctx.userId);
}

async function approvedSummary(ctx: OpCtx, input: { shareId: string }) {
  await memberShare(ctx, input.shareId);
  const row = await approvedForShare(ctx, input.shareId);
  return row ? approvedView(row, ctx.userId) : null;
}

async function createHandoff(ctx: OpCtx, input: OpInput<typeof contracts.createTeammateHandoff>) {
  await requireProjectRole(ctx.db, ctx, input.projectId, "member");
  if (input.recipientUserId === ctx.userId) throw badRequest("Choose another project member.");
  await requireProjectMember(ctx.db, { ...ctx, userId: input.recipientUserId }, input.projectId);
  let shareId = input.shareId;
  if (!shareId) {
    if (!input.workspaceId || !input.taskId || !input.files?.length || !input.summary)
      throw badRequest("Choose a published snapshot, or provide selected files and an approved summary.");
    const workspace = await requireOwnWorkspace(ctx.db, ctx, input.workspaceId, { lock: true });
    if (workspace.projectId !== input.projectId) throw notFound("Workspace");
    if (workspace.revision !== input.expectedRevision) throw staleRevision("Workspace");
    const share = await board.shareChanges(ctx, {
      workspaceId: workspace.id,
      taskId: input.taskId,
      files: input.files,
      expectedRevision: input.expectedRevision,
      expectedUpdatedAt: input.expectedUpdatedAt,
    });
    shareId = share.id;
    await ctx.db.insert(runSummaries).values({
      accountId: ctx.accountId,
      projectId: input.projectId,
      ownerUserId: ctx.userId,
      workspaceId: workspace.id,
      workspaceRevision: workspace.revision,
      shareId,
      candidate: share.candidate,
      content: safeSummary(input.summary, [...new Set(share.files.map((file) => file.repo))]),
      approvedAt: new Date(),
    });
  }
  const share = await memberShare(ctx, shareId);
  if (share.projectId !== input.projectId || share.authorUserId !== ctx.userId) throw notFound("Snapshot");
  if (input.shareId && share.revision !== input.expectedRevision) throw staleRevision("Snapshot");
  const approved = await approvedForShare(ctx, share.id);
  if (!approved) throw badRequest("Approve a run summary for this snapshot before handing it off.");
  const body = obj(share.body);
  const review = await board.getSharedChange(ctx, { shareId: share.id });
  if (review.candidate !== approved.candidate) throw staleRevision("Approved snapshot");
  const [row] = await ctx.db
    .insert(teammateHandoffs)
    .values({
      accountId: ctx.accountId,
      projectId: share.projectId,
      senderUserId: ctx.userId,
      recipientUserId: input.recipientUserId,
      shareId: share.id,
      candidate: review.candidate,
      changes: body.changes ?? [],
      summary: safeSummary(approved.content, [...new Set(review.files.map((file) => file.repo))]),
    })
    .returning();
  if (!row) throw notFound("Handoff");
  return handoffView(row, ctx.userId);
}

async function handoffForActor(ctx: OpCtx, handoffId: string) {
  const [row] = await ctx.db
    .select()
    .from(teammateHandoffs)
    .where(
      and(
        eq(teammateHandoffs.id, handoffId),
        eq(teammateHandoffs.accountId, ctx.accountId),
        or(eq(teammateHandoffs.senderUserId, ctx.userId), eq(teammateHandoffs.recipientUserId, ctx.userId)),
      ),
    )
    .for("update");
  if (!row) throw notFound("Handoff");
  await requireProjectMember(ctx.db, ctx, row.projectId);
  return row;
}

async function handoffs(ctx: OpCtx, input: { projectId: string }) {
  await requireProjectMember(ctx.db, ctx, input.projectId);
  const rows = await ctx.db
    .select()
    .from(teammateHandoffs)
    .where(
      and(
        eq(teammateHandoffs.accountId, ctx.accountId),
        eq(teammateHandoffs.projectId, input.projectId),
        or(eq(teammateHandoffs.senderUserId, ctx.userId), eq(teammateHandoffs.recipientUserId, ctx.userId)),
      ),
    )
    .orderBy(asc(teammateHandoffs.createdAt), asc(teammateHandoffs.id));
  return rows.map((row) => handoffView(row, ctx.userId));
}

async function startHandoff(ctx: OpCtx, input: OpInput<typeof contracts.startTeammateHandoff>) {
  const handoff = await handoffForActor(ctx, input.handoffId);
  if (handoff.recipientUserId !== ctx.userId) throw notFound("Handoff");
  await requireProjectRole(ctx.db, ctx, handoff.projectId, "member");
  if (handoff.revision !== input.expectedRevision) throw staleRevision("Handoff");
  if (handoff.status !== "pending") throw badRequest("This handoff is no longer pending.");
  const published = handoffView(handoff, ctx.userId);
  const repoSlugs = [...new Set(published.changes.map((change) => change.repo))];
  const repos = await ctx.db
    .select({ id: repositories.id })
    .from(repositories)
    .where(
      and(
        eq(repositories.accountId, ctx.accountId),
        eq(repositories.projectId, handoff.projectId),
        inArray(repositories.slug, repoSlugs),
      ),
    );
  if (!repoSlugs.length || repos.length !== repoSlugs.length) throw notFound("Published repositories");
  const share = await memberShare(ctx, handoff.shareId);
  const workspace = await agents.start(ctx, {
    ...input.agent,
    prompt: `${input.agent.prompt}\n\nPublished candidate ${handoff.candidate}. Approved run summary:\n${JSON.stringify(published.summary)}`,
    projectId: handoff.projectId,
    taskId: share.taskId,
    repoIds: repos.map((repo) => repo.id),
  });
  const stored = await requireOwnWorkspace(ctx.db, ctx, workspace.id, { lock: true });
  const body = stored.body as WorkspaceBody;
  const files = structuredClone(body.files);
  for (const change of published.changes) files[change.repo] = { ...files[change.repo], [change.file]: change.content };
  const handoffContext = {
    handoffId: handoff.id,
    shareId: handoff.shareId,
    candidate: handoff.candidate,
    summary: published.summary,
  };
  body.files = files;
  Object.assign(body, { handoff: handoffContext });
  await agents.compactWorkspaceFiles(ctx.db, stored, body);
  const [saved] = await ctx.db
    .update(agentWorkspaces)
    .set({ body })
    .where(and(eq(agentWorkspaces.id, workspace.id), eq(agentWorkspaces.ownerUserId, ctx.userId)))
    .returning();
  await ctx.db.insert(agentEvents).values({
    accountId: ctx.accountId,
    workspaceId: workspace.id,
    ownerUserId: ctx.userId,
    seq: 2,
    kind: "handoff",
    text: `Started from published candidate ${handoff.candidate}.`,
    data: handoffContext,
  });
  await ctx.db
    .update(teammateHandoffs)
    .set({
      status: "accepted",
      revision: handoff.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(teammateHandoffs.id, handoff.id));
  return { ...workspace, body: agents.workspaceViewBody(saved!.body as Record<string, unknown>) };
}

async function cancelHandoff(ctx: OpCtx, input: OpInput<typeof contracts.cancelTeammateHandoff>) {
  const row = await handoffForActor(ctx, input.handoffId);
  if (row.revision !== input.expectedRevision) throw staleRevision("Handoff");
  if (row.status !== "pending") throw badRequest("This handoff is no longer pending.");
  const [saved] = await ctx.db
    .update(teammateHandoffs)
    .set({
      status: "cancelled",
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(teammateHandoffs.id, row.id))
    .returning();
  return handoffView(saved!, ctx.userId);
}

export const collaborationOps = {
  draftSummary: op(contracts.draftRunSummary, draftSummary),
  approveSummary: op(contracts.approveRunSummary, approveSummary),
  approvedSummary: op(contracts.approvedRunSummary, approvedSummary),
  createHandoff: op(contracts.createTeammateHandoff, createHandoff),
  handoffs: op(contracts.listTeammateHandoffs, handoffs),
  startHandoff: op(contracts.startTeammateHandoff, startHandoff),
  cancelHandoff: op(contracts.cancelTeammateHandoff, cancelHandoff),
};

export const collaborationRouter = t.router({
  draftSummary: asMutation(collaborationOps.draftSummary),
  approveSummary: asMutation(collaborationOps.approveSummary),
  approvedSummary: asQuery(collaborationOps.approvedSummary),
  createHandoff: asMutation(collaborationOps.createHandoff),
  handoffs: asQuery(collaborationOps.handoffs),
  startHandoff: asMutation(collaborationOps.startHandoff),
  cancelHandoff: asMutation(collaborationOps.cancelHandoff),
});
