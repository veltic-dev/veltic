// Desks compatibility
import { ensureDeskVersion, newDeskVersion } from "./desks/versions.ts";
import { legacyDefinition } from "./desks/templates.ts";
import { deskSuggestionOrigin } from "./desks/origin.ts";
import { createTask } from "@veltic/board";
import { requireProjectMember, requireProjectRole, schedule, schema } from "@veltic/db";
import { contracts, notFound, SOURCES, staleRevision, VelticError } from "@veltic/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { agentOps } from "./agents.ts";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { nextCadence, reserveRun } from "./product/jobs.ts";
import { proposeJourneys, publishedRepositories } from "./product/runners.ts";
import {
  agentView,
  memberAgent,
  memberSuggestion,
  productAgents,
  productAgentRuns,
  productAgentMemory,
  productSuggestions,
  productShots,
  productImpactChecks,
  remember,
  runView,
  runsWithSuggestions,
  scorecard,
  suggestionView,
  type SuggestionRow,
} from "./product/store.ts";

async function accept(ctx: OpCtx, row: SuggestionRow) {
  await requireProjectRole(ctx.db, ctx, row.projectId, "member");
  if (row.status === "accepted") return row;
  const origin = await deskSuggestionOrigin(ctx, row.agentId, row.id);
  const task = await createTask(ctx, {
    projectId: row.projectId,
    title: row.title,
    description:
      `${row.problem}\n\nProposed change: ${row.proposedChange}\n\nExpected impact: ${row.predictedMetric}\n\nEvidence:\n${row.evidence.map((e) => `${e.kind}: ${e.note}${e.url ? ` (${e.url})` : ""}${e.quote ? `\n${e.quote}` : ""}`).join("\n")}`.slice(
        0,
        5000,
      ),
    repos: [],
    status: "todo",
  });
  await ctx.db
    .update(schema.tasks)
    .set({
      extras: {
        suggestionId: row.id,
        suggestionFingerprint: row.fingerprint,
        deskId: origin.deskId,
        deskName: origin.deskName,
        ...(origin.deskRunId ? { deskRunId: origin.deskRunId } : {}),
        severity: row.severity,
      },
    })
    .where(eq(schema.tasks.id, task.id));
  const [changed] = await ctx.db
    .update(productSuggestions)
    .set({ status: "accepted", taskId: task.id, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(productSuggestions.id, row.id))
    .returning();
  await ctx.db
    .update(schema.deskMemory)
    .set({ taskId: task.id })
    .where(and(eq(schema.deskMemory.accountId, ctx.accountId), eq(schema.deskMemory.suggestionId, row.id)));
  return changed!;
}
export const productOps = {
  impacts: op(contracts.listProductImpacts, async (ctx, input) => {
    await requireProjectMember(ctx.db, ctx, input.projectId);
    const rows = await ctx.db
      .select()
      .from(productImpactChecks)
      .where(
        and(
          eq(productImpactChecks.accountId, ctx.accountId),
          eq(productImpactChecks.projectId, input.projectId),
          ...(input.taskId ? [eq(productImpactChecks.taskId, input.taskId)] : []),
        ),
      )
      .orderBy(desc(productImpactChecks.scheduledFor));
    return rows.map((row) => ({ ...row, scheduledFor: row.scheduledFor.toISOString() }));
  }),
  agents: op(contracts.listProductAgents, async (ctx, input) => {
    await requireProjectMember(ctx.db, ctx, input.projectId);
    return (
      await ctx.db
        .select()
        .from(productAgents)
        .where(
          and(
            eq(productAgents.accountId, ctx.accountId),
            eq(productAgents.projectId, input.projectId),
            isNull(productAgents.deletedAt),
          ),
        )
        .orderBy(desc(productAgents.createdAt))
    ).map(agentView);
  }),
  create: op(contracts.createProductAgent, async (ctx, input) => {
    await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    const serviceUserId = `product-${randomUUID()}`;
    await ctx.db
      .insert(schema.user)
      .values({ id: serviceUserId, name: input.name, email: `${serviceUserId}@service.veltic.invalid` });
    const now = new Date();
    const [row] = await ctx.db
      .insert(productAgents)
      .values({
        accountId: ctx.accountId,
        projectId: input.projectId,
        serviceUserId,
        kind: input.kind,
        name: input.name,
        settings: input.settings,
        nextRunAt: now,
      })
      .returning();
    await ensureDeskVersion(ctx.db, row!, ctx.userId);
    await schedule(ctx.db, {
      accountId: ctx.accountId,
      kind: "product.tick",
      payload: { agentId: row!.id, scheduledFor: now.toISOString() },
      runAt: now,
    });
    return agentView(row!);
  }),
  update: op(contracts.updateProductAgent, async (ctx, input) => {
    const row = await memberAgent(ctx, input.agentId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, row.projectId, "admin");
    const originalVersion = await ensureDeskVersion(ctx.db, row, ctx.userId);
    const card = await scorecard(ctx.db, row);
    if (input.settings.monthlyCap < card.monthlySpentUsd + card.monthlyReservedUsd - 1e-9)
      throw new VelticError("BAD_REQUEST", "The monthly cap must cover spend and existing run reservations.");
    const held = await ctx.db
      .select({ reservedUsd: productAgentRuns.reservedUsd })
      .from(productAgentRuns)
      .where(
        and(eq(productAgentRuns.agentId, row.id), inArray(productAgentRuns.status, ["queued", "running", "uncertain"])),
      );
    if (held.some((run) => run.reservedUsd > input.settings.perRun + 1e-9))
      throw new VelticError("BAD_REQUEST", "The per-run limit must cover existing run reservations.");
    const now = new Date();
    const resume = row.status === "paused" && input.status === "active";
    const reschedule =
      resume ||
      ["cadence", "timezone", "dayOfWeek", "time"].some(
        (key) => row.settings[key as keyof typeof row.settings] !== input.settings[key as keyof typeof input.settings],
      );
    const nextRunAt = reschedule
      ? nextCadence({ ...row, settings: input.settings, cadenceMultiplier: 1 }, now)
      : row.nextRunAt;
    const [changed] = await ctx.db
      .update(productAgents)
      .set({
        name: input.name,
        settings: input.settings,
        status: input.status,
        cadenceMultiplier: 1,
        pauseReason: input.status === "paused" ? input.reason || "Paused by an Admin" : null,
        nextRunAt,
        revision: row.revision + 1,
        updatedAt: now,
      })
      .where(eq(productAgents.id, row.id))
      .returning();
    const definition = originalVersion.definition.legacyKind
      ? legacyDefinition(row.kind, input.settings, row.projectId)
      : { ...originalVersion.definition, settings: input.settings };
    const version = await newDeskVersion(ctx.db, row, definition, ctx.userId, "Updated from Project agents");
    await ctx.db.update(productAgents).set({ activeVersionId: version.id }).where(eq(productAgents.id, row.id));
    if (reschedule && nextRunAt)
      await schedule(ctx.db, {
        accountId: ctx.accountId,
        kind: "product.tick",
        payload: { agentId: row.id, scheduledFor: nextRunAt.toISOString() },
        runAt: nextRunAt,
      });
    return agentView(changed!);
  }),
  delete: op(contracts.deleteProductAgent, async (ctx, input) => {
    const row = await memberAgent(ctx, input.agentId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, row.projectId, "admin");
    await ctx.db
      .update(productAgents)
      .set({ deletedAt: new Date(), status: "paused", pauseReason: "Deleted", revision: row.revision + 1 })
      .where(eq(productAgents.id, row.id));
    return { deleted: true };
  }),
  run: op(contracts.runProductAgent, async (ctx, input) => {
    const row = await memberAgent(ctx, input.agentId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, row.projectId, "admin");
    if (row.status === "paused") throw new VelticError("BAD_REQUEST", row.pauseReason ?? "This agent is paused.");
    const [active] = await ctx.db
      .select()
      .from(productAgentRuns)
      .where(
        and(
          eq(productAgentRuns.agentId, row.id),
          eq(productAgentRuns.accountId, ctx.accountId),
          inArray(productAgentRuns.status, ["queued", "running", "uncertain"]),
        ),
      )
      .orderBy(desc(productAgentRuns.scheduledFor))
      .limit(1);
    if (active) return runView(active);
    const now = new Date();
    const run = await reserveRun(ctx.db, row, row.nextRunAt && row.nextRunAt <= now ? row.nextRunAt : now);
    return runView(run);
  }),
  proposeJourneys: op(contracts.proposeProductJourneys, async (ctx, input) => {
    let projectId: string;
    if (input.agentId) {
      const agent = await memberAgent(ctx, input.agentId, input.expectedRevision);
      await requireProjectRole(ctx.db, ctx, agent.projectId, "admin");
      if (agent.kind !== "walkthrough") throw new VelticError("BAD_REQUEST", "Only Preview Walkthrough uses journeys.");
      projectId = agent.projectId;
    } else {
      projectId = input.projectId!;
      await requireProjectRole(ctx.db, ctx, projectId, "admin");
      const [project] = await ctx.db
        .select()
        .from(schema.projects)
        .where(and(eq(schema.projects.id, projectId), eq(schema.projects.accountId, ctx.accountId)))
        .for("update");
      if (!project) throw notFound("Project");
      if (project.revision !== input.expectedRevision) throw staleRevision("Project");
    }
    const repos = await publishedRepositories({ db: ctx.db, accountId: ctx.accountId, projectId });
    if (!repos.length) throw new VelticError("BAD_REQUEST", "Add a published repository before proposing journeys.");
    return { journeys: proposeJourneys(repos) };
  }),
  runs: op(contracts.listProductRuns, async (ctx, input) => {
    const agent = await memberAgent(ctx, input.agentId);
    const runs = await ctx.db
      .select()
      .from(productAgentRuns)
      .where(and(eq(productAgentRuns.agentId, input.agentId), eq(productAgentRuns.accountId, ctx.accountId)))
      .orderBy(desc(productAgentRuns.scheduledFor))
      .limit(20);
    return runsWithSuggestions(
      ctx.db,
      agent,
      runs.filter((r) => !r.draft || r.draft === ctx.userId),
    );
  }),
  memory: op(contracts.listProductMemory, async (ctx, input) => {
    await memberAgent(ctx, input.agentId);
    return (
      await ctx.db
        .select()
        .from(productAgentMemory)
        .where(and(eq(productAgentMemory.agentId, input.agentId), eq(productAgentMemory.accountId, ctx.accountId)))
    ).map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
  }),
  forget: op(contracts.forgetProductMemory, async (ctx, input) => {
    const agent = await memberAgent(ctx, input.agentId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, agent.projectId, "admin");
    const [memory] = await ctx.db
      .select()
      .from(productAgentMemory)
      .where(
        and(
          eq(productAgentMemory.id, input.memoryId),
          eq(productAgentMemory.agentId, agent.id),
          eq(productAgentMemory.accountId, ctx.accountId),
        ),
      );
    if (!memory || !memory.key.startsWith("rejected:")) throw notFound("Rejected idea");
    // Match rejection's suggestion-before-memory lock order.
    await ctx.db
      .update(productSuggestions)
      .set({
        rejectReason: null,
        revisitCondition: null,
        revision: sql`${productSuggestions.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(productSuggestions.agentId, agent.id),
          eq(productSuggestions.accountId, ctx.accountId),
          eq(productSuggestions.fingerprint, memory.key.slice("rejected:".length)),
          eq(productSuggestions.status, "rejected"),
        ),
      );
    await ctx.db.delete(productAgentMemory).where(eq(productAgentMemory.id, memory.id));
    const [changed] = await ctx.db
      .update(productAgents)
      .set({ revision: agent.revision + 1, updatedAt: new Date() })
      .where(eq(productAgents.id, agent.id))
      .returning();
    return agentView(changed!);
  }),
  scorecard: op(contracts.productScorecard, async (ctx, input) => {
    const agent = await memberAgent(ctx, input.agentId);
    const card = await scorecard(ctx.db, agent);
    const runs = await ctx.db.select().from(productAgentRuns).where(eq(productAgentRuns.agentId, agent.id));
    return {
      ...card,
      runs: card.runs.filter((r) => {
        const run = runs.find((stored) => stored.id === r.id);
        return !run?.draft || run.draft === ctx.userId;
      }),
    };
  }),
  suggestions: op(contracts.listProductSuggestions, async (ctx, input) => {
    await requireProjectMember(ctx.db, ctx, input.projectId);
    const [account] = await ctx.db
      .select({ name: schema.accounts.name })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, ctx.accountId));
    const suggestions = (
      await ctx.db
        .select({ suggestion: productSuggestions, agentName: productAgents.name, agentKind: productAgents.kind })
        .from(productSuggestions)
        .innerJoin(
          productAgents,
          and(eq(productAgents.id, productSuggestions.agentId), eq(productAgents.accountId, ctx.accountId)),
        )
        .where(and(eq(productSuggestions.projectId, input.projectId), eq(productSuggestions.accountId, ctx.accountId)))
        .orderBy(desc(productSuggestions.createdAt))
    ).map(({ suggestion, ...source }) => ({ ...suggestionView(suggestion), ...source }));
    return Promise.all(
      suggestions.map(async (suggestion) => {
        const origin = await deskSuggestionOrigin(ctx, suggestion.agentId, suggestion.id);
        return {
          ...suggestion,
          deskScope: origin.deskScope,
          ...(origin.deskTemplate ? { deskTemplate: origin.deskTemplate } : {}),
          ...(origin.deskRunId ? { deskRunId: origin.deskRunId } : {}),
          ...(origin.deskScope === "organization" ? { deskOrganizationName: account?.name ?? "Organization" } : {}),
        };
      }),
    );
  }),
  accept: op(contracts.acceptProductSuggestion, async (ctx, input) =>
    suggestionView(await accept(ctx, await memberSuggestion(ctx, input.suggestionId, input.expectedRevision))),
  ),
  reject: op(contracts.rejectProductSuggestion, async (ctx, input) => {
    const row = await memberSuggestion(ctx, input.suggestionId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, row.projectId, "member");
    if (row.status === "accepted") throw new VelticError("BAD_REQUEST", "This suggestion already has a task.");
    const [changed] = await ctx.db
      .update(productSuggestions)
      .set({
        status: "rejected",
        rejectReason: input.reason,
        revisitCondition: input.revisitCondition ?? null,
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(productSuggestions.id, row.id))
      .returning();
    await remember(
      ctx.db,
      { id: row.agentId, accountId: row.accountId, projectId: row.projectId },
      `rejected:${row.fingerprint}`,
      {
        title: row.title,
        reason: input.reason,
        revisitCondition: input.revisitCondition ?? null,
        evidence: row.evidence,
      },
    );
    await ctx.db
      .update(schema.deskMemory)
      .set({ kind: "dismissed" })
      .where(and(eq(schema.deskMemory.accountId, ctx.accountId), eq(schema.deskMemory.suggestionId, row.id)));
    return suggestionView(changed!);
  }),
  snooze: op(contracts.snoozeProductSuggestion, async (ctx, input) => {
    const row = await memberSuggestion(ctx, input.suggestionId, input.expectedRevision);
    await requireProjectRole(ctx.db, ctx, row.projectId, "member");
    if (row.status === "accepted") throw new VelticError("BAD_REQUEST", "This suggestion already has a task.");
    if (input.until && new Date(input.until) <= new Date())
      throw new VelticError("BAD_REQUEST", "Choose a future date.");
    const [changed] = await ctx.db
      .update(productSuggestions)
      .set({
        status: "snoozed",
        snoozedUntil: input.until ? new Date(input.until) : null,
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(productSuggestions.id, row.id))
      .returning();
    if (input.until)
      await schedule(ctx.db, {
        accountId: ctx.accountId,
        kind: "product.unsnooze",
        payload: { suggestionId: row.id, revision: changed!.revision },
        runAt: new Date(input.until),
      });
    return suggestionView(changed!);
  }),
  prototype: op(contracts.prototypeProductSuggestion, async (ctx, input) => {
    const row = await accept(ctx, await memberSuggestion(ctx, input.suggestionId, input.expectedRevision));
    const repos = await ctx.db
      .select({ id: schema.repositories.id })
      .from(schema.repositories)
      .where(and(eq(schema.repositories.accountId, ctx.accountId), eq(schema.repositories.projectId, row.projectId)));
    if (!repos.length) throw new VelticError("BAD_REQUEST", "Add a published repository before building a prototype.");
    const workspace = await agentOps.startAgent.run(ctx, {
      projectId: row.projectId,
      taskId: row.taskId!,
      name: input.name ?? row.title.slice(0, 70),
      prompt:
        input.prompt ??
        `${row.problem}\n\nImplement: ${row.proposedChange}\n\nVerify: ${row.predictedMetric}\n\nEvidence:\n${row.evidence.map((e) => e.note).join("\n")}`.slice(
          0,
          5000,
        ),
      source: input.source ?? "veltic",
      model: input.model ?? SOURCES[input.source ?? "veltic"]?.models[0] ?? "",
      target: input.target ?? "managed",
      /* cleanup area */
      ...(input.targetId ? { targetId: input.targetId } : {}),
      ...(input.hostId ? { hostId: input.hostId } : {}),
      ...(input.roleId ? { roleId: input.roleId } : {}),
      ...(input.collaboratorId ? { collaboratorId: input.collaboratorId } : {}),
      ...(input.workflow ? { workflow: input.workflow } : {}),
      limit: input.limit,
      workMode: input.workMode ?? "build",
      repoIds: input.repoIds ?? repos.map((r) => r.id),
    });
    return { suggestion: suggestionView(row), workspace };
  }),
  shot: op(contracts.productShot, async (ctx, input) => {
    const [row] = await ctx.db
      .select()
      .from(productShots)
      .where(and(eq(productShots.id, input.shotId), eq(productShots.accountId, ctx.accountId)));
    if (!row) throw notFound("Screenshot");
    await requireProjectMember(ctx.db, ctx, row.projectId);
    const [run] = await ctx.db
      .select()
      .from(productAgentRuns)
      .where(and(eq(productAgentRuns.id, row.runId), eq(productAgentRuns.accountId, ctx.accountId)));
    if (!run || (run.draft && run.draft !== ctx.userId)) throw notFound("Screenshot");
    return row;
  }),
};
export const productRouter = t.router({
  impacts: asQuery(productOps.impacts),
  agents: asQuery(productOps.agents),
  create: asMutation(productOps.create),
  update: asMutation(productOps.update),
  delete: asMutation(productOps.delete),
  run: asMutation(productOps.run),
  proposeJourneys: asMutation(productOps.proposeJourneys),
  runs: asQuery(productOps.runs),
  memory: asQuery(productOps.memory),
  forget: asMutation(productOps.forget),
  scorecard: asQuery(productOps.scorecard),
  suggestions: asQuery(productOps.suggestions),
  accept: asMutation(productOps.accept),
  reject: asMutation(productOps.reject),
  snooze: asMutation(productOps.snooze),
  prototype: asMutation(productOps.prototype),
  shot: asQuery(productOps.shot),
});
