// Desk improvements
import {
  IMPROVEMENT_WEEK_MS,
  queueImprovement,
  improvementFor,
  improvementView,
  reviewedDefinition,
} from "./desks/improvements.ts";
import { queueImprovementTrial } from "./desks/improvement-trial.ts";
import { requireOrgRole, requireProjectRole, schedule, schema } from "@veltic/db";
import { contracts, deskDefinition, notFound, staleRevision, VelticError, type DeskDefinition } from "@veltic/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { op, type OpCtx } from "../op.ts";
import { asMutation, asQuery, t } from "../procedures.ts";
import { nextCadence, reserveRun } from "./product/jobs.ts";
import { scorecard } from "./product/store.ts";
import {
  authorizeDesk,
  authorizeDeskSetup,
  memberDesk,
  validateCoverage,
  visibleProjects,
  type DeskRow,
} from "./desks/access.ts";
import { deskRunView, filteredBrief, visibleBriefs } from "./desks/briefs.ts";
import { DESK_TEMPLATES } from "./desks/templates.ts";
import { deskPresentation } from "./desks/presentation.ts";
import { publishBriefItem } from "./desks/publish.ts";
import { deskHistory } from "./desks/history.ts";
import { visibleDeskMemory } from "./desks/memory.ts";
import {
  checkVersionBudget,
  deskView,
  diffDefinitions,
  ensureDeskVersion,
  getVersion,
  newDeskVersion,
  versionView,
} from "./desks/versions.ts";

async function activate(ctx: OpCtx, row: DeskRow, versionId: string) {
  const version = await getVersion(ctx.db, row, versionId);
  await validateCoverage(ctx, row, version.definition);
  await checkVersionBudget(ctx.db, row, version.definition);
  if (version.proposalId) {
    const [approved] = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(
        and(
          eq(schema.deskImprovements.id, version.proposalId),
          eq(schema.deskImprovements.approvedVersionId, version.id),
          eq(schema.deskImprovements.status, "approved"),
        ),
      );
    if (!approved)
      throw new VelticError("BAD_REQUEST", "Approve this proposal in Improve this desk before using its version.");
  }
  const d = version.definition;
  const nextRunAt = d.triggers.includes("schedule")
    ? nextCadence({ ...row, settings: d.settings, cadenceMultiplier: d.cadenceMultiplier }, new Date())
    : null;
  const [changed] = await ctx.db
    .update(schema.productAgents)
    .set({
      activeVersionId: version.id,
      coverage: d.coverage,
      settings: d.settings,
      cadenceMultiplier: d.cadenceMultiplier,
      nextRunAt,
      revision: row.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(schema.productAgents.id, row.id))
    .returning();
  if (nextRunAt && row.status !== "paused")
    await schedule(ctx.db, {
      accountId: ctx.accountId,
      kind: "product.tick",
      payload: { agentId: row.id, scheduledFor: nextRunAt.toISOString() },
      runAt: nextRunAt,
    });
  return changed!;
}
async function updateVersion(
  ctx: OpCtx,
  row: DeskRow,
  definition: DeskDefinition,
  note?: string,
  promote = true,
  name?: string,
) {
  definition = { ...definition, legacyKind: undefined };
  await validateCoverage(ctx, row, definition);
  await ensureDeskVersion(ctx.db, row, ctx.userId);
  const version = await newDeskVersion(ctx.db, row, definition, ctx.userId, note);
  const changed = promote
    ? await activate(ctx, row, version.id)
    : (
        await ctx.db
          .update(schema.productAgents)
          .set({ revision: row.revision + 1 })
          .where(eq(schema.productAgents.id, row.id))
          .returning()
      )[0]!;
  if (name) {
    await ctx.db.update(schema.productAgents).set({ name }).where(eq(schema.productAgents.id, row.id));
    changed.name = name;
  }
  return { desk: deskView(changed), version: versionView(version) };
}
async function queue(ctx: OpCtx, row: DeskRow, versionId?: string, draft = false) {
  const version = versionId
    ? await getVersion(ctx.db, row, versionId)
    : await ensureDeskVersion(ctx.db, row, ctx.userId);
  const d = version.definition;
  if (!draft && row.status === "paused") throw new VelticError("BAD_REQUEST", "Resume this desk before running it.");
  const run = await reserveRun(ctx.db, { ...row, settings: d.settings }, new Date(), false, undefined, {
    versionId: version.id,
    ...(draft ? { draftEditorUserId: ctx.userId } : {}),
  });
  const [actor] = await ctx.db
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, ctx.userId));
  const inputs = [
    ...run.inputs,
    { kind: "desk_run_reason", key: "manual", data: { reason: `Run by ${actor?.name ?? "an editor"}` } },
  ];
  await ctx.db.update(schema.productAgentRuns).set({ inputs }).where(eq(schema.productAgentRuns.id, run.id));
  await ctx.db
    .update(schema.productAgents)
    .set({ revision: sql`${schema.productAgents.revision} + 1` })
    .where(eq(schema.productAgents.id, row.id));
  return deskRunView(ctx, row, { ...run, inputs });
}
export const deskOps = {
  // Desk improvements
  improve: op(contracts.improveDesk, async (ctx, input) =>
    queueImprovement(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision, true)),
  ),
  improvements: op(contracts.deskImprovements, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, undefined, true);
    const proposals = await ctx.db
      .select()
      .from(schema.deskImprovements)
      .where(and(eq(schema.deskImprovements.deskId, row.id), eq(schema.deskImprovements.accountId, ctx.accountId)))
      .orderBy(desc(schema.deskImprovements.createdAt))
      .limit(30);
    const visible = [];
    for (const proposal of proposals) {
      try {
        await improvementFor(ctx, row, proposal.id);
      } catch {
        continue;
      }
      visible.push(await improvementView(ctx, row, proposal));
    }
    return visible;
  }),
  tryImprovement: op(contracts.tryDeskImprovement, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const proposal = await improvementFor(ctx, row, input.proposalId, input.proposalRevision);
    const definition = await reviewedDefinition(ctx, row, proposal, input.definition);
    return queueImprovementTrial(ctx, row, proposal, definition);
  }),
  approveImprovement: op(contracts.approveDeskImprovement, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const proposal = await improvementFor(ctx, row, input.proposalId, input.proposalRevision);
    const definition = await reviewedDefinition(ctx, row, proposal, input.definition);
    const [author] = await ctx.db.select().from(schema.user).where(eq(schema.user.id, ctx.userId));
    const version = await newDeskVersion(
      ctx.db,
      row,
      { ...definition, legacyKind: undefined },
      ctx.userId,
      `Proposed by the desk, approved by ${author?.name ?? "an editor"}`,
      proposal.id,
    );
    await ctx.db
      .update(schema.deskImprovements)
      .set({
        status: "approved",
        approvedByUserId: ctx.userId,
        approvedVersionId: version.id,
        proposalRevision: proposal.proposalRevision + 1,
      })
      .where(eq(schema.deskImprovements.id, proposal.id));
    const changed = await activate(ctx, row, version.id);
    return { desk: deskView(changed), version: versionView(version) };
  }),
  dismissImprovement: op(contracts.dismissDeskImprovement, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const proposal = await improvementFor(ctx, row, input.proposalId, input.proposalRevision);
    if (proposal.status !== "ready" && proposal.status !== "failed")
      throw new VelticError("BAD_REQUEST", "Only an open proposal can be dismissed.");
    const [changed] = await ctx.db
      .update(schema.deskImprovements)
      .set({ status: "dismissed", dismissReason: input.reason, proposalRevision: proposal.proposalRevision + 1 })
      .where(eq(schema.deskImprovements.id, proposal.id))
      .returning();
    await ctx.db
      .update(schema.productAgents)
      .set({ revision: row.revision + 1 })
      .where(eq(schema.productAgents.id, row.id));
    return improvementView(ctx, row, changed!);
  }),
  improvementSchedule: op(contracts.deskImprovementSchedule, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const [changed] = await ctx.db
      .update(schema.productAgents)
      .set({
        improvementWeekly: input.enabled,
        improvementUserId: input.enabled ? ctx.userId : null,
        nextImprovementAt: input.enabled ? new Date(Date.now() + IMPROVEMENT_WEEK_MS) : null,
        revision: row.revision + 1,
      })
      .where(eq(schema.productAgents.id, row.id))
      .returning();
    return deskView(changed!);
  }),
  templates: op(contracts.deskTemplates, async () =>
    DESK_TEMPLATES.map((template) => ({ ...template, scopes: [...template.scopes] })),
  ),
  list: op(contracts.listDesks, async (ctx, input) => {
    if (input.scope === "project" && !input.projectId) throw new VelticError("BAD_REQUEST", "Choose a project.");
    const rows = await ctx.db
      .select()
      .from(schema.productAgents)
      .where(
        and(
          eq(schema.productAgents.accountId, ctx.accountId),
          eq(schema.productAgents.scope, input.scope),
          isNull(schema.productAgents.deletedAt),
        ),
      );
    const visible = [];
    for (let row of rows) {
      if (
        input.projectId &&
        (input.scope === "project"
          ? row.projectId !== input.projectId
          : !row.coverage.allProjects && !row.coverage.projectIds.includes(input.projectId))
      )
        continue;
      try {
        await authorizeDesk(ctx, row);
      } catch {
        continue;
      }
      if (!row.activeVersionId) {
        const version = await ensureDeskVersion(ctx.db, row);
        row = { ...row, activeVersionId: version.id };
      }
      visible.push(await deskPresentation(ctx, row));
    }
    return visible;
  }),
  create: op(contracts.createDesk, async (ctx, input) => {
    const template = DESK_TEMPLATES.find((candidate) => candidate.id === input.templateId);
    if (!template || !(template.scopes as readonly string[]).includes(input.scope))
      throw new VelticError("BAD_REQUEST", "Choose a template supported by this scope.");
    if (input.scope === "project") {
      if (!input.projectId) throw notFound("Project");
      await requireProjectRole(ctx.db, ctx, input.projectId, "admin");
    } else if (input.projectId) throw new VelticError("BAD_REQUEST", "Only a project desk has a project owner.");
    if (input.scope === "organization") await requireOrgRole(ctx.db, ctx, ["owner", "admin"]);
    const base = input.definition ?? template.definition;
    const definition = deskDefinition.parse({
      ...base,
      legacyKind: undefined,
      coverage: {
        ...base.coverage,
        ...(input.scope === "project"
          ? { allProjects: false, projectIds: [input.projectId] }
          : input.scope === "organization" && !input.definition
            ? { allProjects: true }
            : {}),
      },
    });
    await validateCoverage(ctx, { scope: input.scope, projectId: input.projectId ?? null }, definition);
    const serviceUserId = `desk-${randomUUID()}`;
    await ctx.db
      .insert(schema.user)
      .values({ id: serviceUserId, name: input.name, email: `${serviceUserId}@service.veltic.invalid` });
    const [row] = await ctx.db
      .insert(schema.productAgents)
      .values({
        accountId: ctx.accountId,
        scope: input.scope,
        projectId: input.projectId,
        ownerUserId: input.scope === "personal" ? ctx.userId : null,
        coverage: definition.coverage,
        name: input.name,
        serviceUserId,
        kind:
          definition.engine === "walkthrough"
            ? "walkthrough"
            : definition.template === "competitors"
              ? "competitors"
              : "market",
        settings: definition.settings,
      })
      .returning();
    const version = await newDeskVersion(ctx.db, row!, definition, ctx.userId, "Created from template");
    const changed = await activate(ctx, row!, version.id);
    // Creation starts at revision zero, matching other resources.
    await ctx.db.update(schema.productAgents).set({ revision: 0 }).where(eq(schema.productAgents.id, row!.id));
    return deskView({ ...changed, revision: 0 });
  }),
  update: op(contracts.updateDesk, async (ctx, input) =>
    updateVersion(
      ctx,
      await memberDesk(ctx, input.deskId, input.expectedRevision, true),
      input.definition,
      input.note,
      input.promote,
      input.name,
    ),
  ),
  versions: op(contracts.deskVersions, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId);
    await authorizeDeskSetup(ctx, row);
    await ensureDeskVersion(ctx.db, row);
    return deskHistory(ctx, row);
  }),
  diffVersions: op(contracts.diffDeskVersions, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId);
    await authorizeDeskSetup(ctx, row);
    const before = await getVersion(ctx.db, row, input.fromVersionId),
      after = await getVersion(ctx.db, row, input.toVersionId);
    return diffDefinitions(before.definition, after.definition);
  }),
  draftRun: op(contracts.draftDeskRun, async (ctx, input) =>
    queue(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision, true), input.versionId, true),
  ),
  promote: op(contracts.promoteDeskVersion, async (ctx, input) =>
    deskView(await activate(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision, true), input.versionId)),
  ),
  rollback: op(contracts.rollbackDeskVersion, async (ctx, input) =>
    deskView(await activate(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision, true), input.versionId)),
  ),
  pause: op(contracts.pauseDesk, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const [actor] = await ctx.db
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, ctx.userId));
    const [changed] = await ctx.db
      .update(schema.productAgents)
      .set({
        status: "paused",
        pauseReason: `Paused by ${actor?.name ?? "an editor"}`,
        revision: row.revision + 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.productAgents.id, row.id))
      .returning();
    return deskView(changed!);
  }),
  resume: op(contracts.resumeDesk, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true),
      version = await ensureDeskVersion(ctx.db, row);
    const active = await activate(ctx, { ...row, status: "active" }, version.id);
    await ctx.db
      .update(schema.productAgents)
      .set({ status: "active", pauseReason: null })
      .where(eq(schema.productAgents.id, row.id));
    return deskView({ ...active, status: "active", pauseReason: null });
  }),
  run: op(contracts.runDesk, async (ctx, input) =>
    queue(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision, true)),
  ),
  delete: op(contracts.deleteDesk, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    await ctx.db
      .update(schema.productAgents)
      .set({ deletedAt: new Date(), status: "paused", nextRunAt: null, revision: row.revision + 1 })
      .where(eq(schema.productAgents.id, row.id));
    return { deleted: true as const };
  }),
  runs: op(contracts.listDeskRuns, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId);
    const runs = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(and(eq(schema.productAgentRuns.agentId, row.id), eq(schema.productAgentRuns.accountId, ctx.accountId)))
      .orderBy(desc(schema.productAgentRuns.createdAt))
      .limit(100);
    const result = [];
    for (const run of runs) {
      if (run.purpose === "improvement" || (run.draft && run.draft !== ctx.userId)) continue;
      result.push(await deskRunView(ctx, row, run));
    }
    return result;
  }),
  brief: op(contracts.getDeskBrief, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId);
    const [run] = await ctx.db
      .select()
      .from(schema.productAgentRuns)
      .where(
        and(
          eq(schema.productAgentRuns.id, input.runId),
          eq(schema.productAgentRuns.agentId, row.id),
          eq(schema.productAgentRuns.accountId, ctx.accountId),
        ),
      );
    if (!run) throw notFound("Brief");
    return filteredBrief(ctx, row, run);
  }),
  publishBriefItem: op(contracts.publishDeskBriefItem, async (ctx, input) =>
    publishBriefItem(ctx, await memberDesk(ctx, input.deskId, input.expectedRevision), input),
  ),
  morning: op(contracts.morningBrief, async (ctx) => {
    const [read] = await ctx.db
      .select()
      .from(schema.deskReadStates)
      .where(
        and(eq(schema.deskReadStates.accountId, ctx.accountId), eq(schema.deskReadStates.ownerUserId, ctx.userId)),
      );
    const through = new Date();
    const allBriefs = await visibleBriefs(ctx, null, through);
    const briefs = allBriefs.filter((brief) => !read?.readThrough || new Date(brief.createdAt) > read.readThrough);
    const urgent: Array<import("@veltic/shared").DeskBriefItem & { deskId: string; deskName: string; runId: string }> =
      [];
    for (const brief of allBriefs)
      for (const item of brief.items) {
        if (item.finding.severity !== "p0") continue;
        let taskId = item.taskId;
        if (item.suggestionId) {
          const [suggestion] = await ctx.db
            .select()
            .from(schema.productSuggestions)
            .where(
              and(
                eq(schema.productSuggestions.id, item.suggestionId),
                eq(schema.productSuggestions.accountId, ctx.accountId),
              ),
            );
          if (suggestion && ["rejected", "snoozed"].includes(suggestion.status)) continue;
          taskId ??= suggestion?.taskId ?? undefined;
        }
        if (taskId) {
          const [task] = await ctx.db
            .select({ status: schema.tasks.status })
            .from(schema.tasks)
            .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.accountId, ctx.accountId)));
          if (task?.status === "done") continue;
        }
        if (
          !urgent.some(
            (entry) => entry.deskId === brief.deskId && entry.finding.fingerprint === item.finding.fingerprint,
          )
        )
          urgent.push({ ...item, deskId: brief.deskId, deskName: brief.deskName, runId: brief.runId });
      }
    const groups = new Map<
      string,
      {
        product: string;
        projectId?: string;
        items: Array<import("@veltic/shared").DeskBriefItem & { deskId: string; deskName: string; runId: string }>;
      }
    >();
    const listed = new Set<string>();
    for (const brief of briefs)
      for (const item of brief.items) {
        if (item.change === "repeated") continue;
        const identity = `${brief.deskId}:${item.product.projectId ?? item.product.url ?? item.product.name}:${item.finding.fingerprint}`;
        if (listed.has(identity)) continue;
        listed.add(identity);
        const key = item.product.projectId ?? item.product.url ?? item.product.name;
        const group = groups.get(key) ?? {
          product: item.product.name,
          ...(item.product.projectId ? { projectId: item.product.projectId } : {}),
          items: [],
        };
        group.items.push({ ...item, deskId: brief.deskId, deskName: brief.deskName, runId: brief.runId });
        groups.set(key, group);
      }
    const deskCounts = [];
    for (const deskId of new Set(allBriefs.map((b) => b.deskId))) {
      const row = await memberDesk(ctx, deskId);
      const memories = await visibleDeskMemory(ctx, row);
      const newItems = [...groups.values()].flatMap((g) => g.items).filter((i) => i.deskId === deskId);
      const fresh = new Set(
        newItems.map((i) => `${i.product.projectId ?? i.product.url ?? i.product.name}:${i.finding.fingerprint}`),
      );
      const open = new Set(
        memories
          .filter((m) => m.kind === "reported" && !fresh.has(`${m.productKey}:${m.fingerprint}`))
          .map((m) => `${m.productKey}:${m.fingerprint}`),
      );
      // Historical briefs predate semantic memory; retain their open-repeat counts.
      for (const brief of allBriefs.filter((b) => b.deskId === deskId)) {
        for (const item of brief.items.filter((i) => i.change === "repeated")) {
          const identity = `${item.product.projectId ?? item.product.url ?? item.product.name}:${item.finding.fingerprint}`;
          if (fresh.has(identity) || memories.some((m) => m.fingerprint === item.finding.fingerprint)) continue;
          if (item.taskId) {
            const [task] = await ctx.db
              .select()
              .from(schema.tasks)
              .where(and(eq(schema.tasks.id, item.taskId), eq(schema.tasks.accountId, ctx.accountId)));
            if (task?.status === "done") continue;
          }
          if (item.suggestionId) {
            const [suggestion] = await ctx.db
              .select()
              .from(schema.productSuggestions)
              .where(
                and(
                  eq(schema.productSuggestions.id, item.suggestionId),
                  eq(schema.productSuggestions.accountId, ctx.accountId),
                ),
              );
            if (suggestion?.status === "rejected") continue;
          }
          open.add(identity);
        }
      }
      deskCounts.push({ deskId, deskName: row.name, newCount: newItems.length, stillOpenCount: open.size });
    }
    return {
      revision: read?.revision ?? 0,
      through: through.toISOString(),
      readThrough: read?.readThrough?.toISOString() ?? null,
      deskCounts,
      urgent,
      groups: [...groups.values()]
        .map((g) => ({
          ...g,
          items: g.items.sort(
            (a, b) =>
              a.finding.severity.localeCompare(b.finding.severity) || a.finding.title.localeCompare(b.finding.title),
          ),
        }))
        .sort(
          (a, b) =>
            (a.items[0]?.finding.severity ?? "p3").localeCompare(b.items[0]?.finding.severity ?? "p3") ||
            a.product.localeCompare(b.product),
        ),
      briefs,
    };
  }),
  readMorning: op(contracts.readMorningBrief, async (ctx, input) => {
    await ctx.db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`desk-read:${ctx.accountId}:${ctx.userId}`},0))`,
    );
    const [read] = await ctx.db
      .select()
      .from(schema.deskReadStates)
      .where(
        and(eq(schema.deskReadStates.accountId, ctx.accountId), eq(schema.deskReadStates.ownerUserId, ctx.userId)),
      );
    if ((read?.revision ?? 0) !== input.expectedRevision) throw staleRevision("Morning brief");
    const through = new Date(input.through);
    if (through > new Date()) throw new VelticError("BAD_REQUEST", "Read time must not be in the future.");
    const readThrough = read?.readThrough && read.readThrough > through ? read.readThrough : through;
    const revision = (read?.revision ?? 0) + 1;
    await ctx.db
      .insert(schema.deskReadStates)
      .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, readThrough, revision })
      .onConflictDoUpdate({
        target: [schema.deskReadStates.accountId, schema.deskReadStates.ownerUserId],
        set: { readThrough, revision },
      });
    return { revision, readThrough: readThrough.toISOString() };
  }),
  memory: op(contracts.deskMemory, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId),
      allowed = await visibleProjects(ctx);
    await authorizeDeskSetup(ctx, row);
    const semantic = await visibleDeskMemory(ctx, row);
    const legacy = (
      await ctx.db
        .select()
        .from(schema.productAgentMemory)
        .where(
          and(eq(schema.productAgentMemory.agentId, row.id), eq(schema.productAgentMemory.accountId, ctx.accountId)),
        )
    )
      .filter(
        (m) =>
          row.scope !== "organization" ||
          !m.key.startsWith("product:") ||
          !/^[0-9a-f-]{36}:/.test(m.key.slice(8)) ||
          allowed.has(m.key.split(":")[1]!),
      )
      .map((m) => ({ ...m, updatedAt: m.updatedAt.toISOString() }));
    return [
      ...semantic.map(({ embedding: _embedding, accountId: _accountId, ...m }) => ({
        id: m.id,
        agentId: m.deskId,
        key: `finding:${m.productKey}:${m.fingerprint}`,
        value: { ...m, firstSeen: m.firstSeen.toISOString(), lastSeen: m.lastSeen.toISOString() },
        updatedAt: m.lastSeen.toISOString(),
      })),
      ...legacy,
    ];
  }),
  forget: op(contracts.forgetDeskMemory, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true);
    const [memory] = await ctx.db
      .select()
      .from(schema.productAgentMemory)
      .where(
        and(
          eq(schema.productAgentMemory.id, input.memoryId),
          eq(schema.productAgentMemory.agentId, row.id),
          eq(schema.productAgentMemory.accountId, ctx.accountId),
        ),
      );
    if (!memory) {
      const [semantic] = await ctx.db
        .select()
        .from(schema.deskMemory)
        .where(
          and(
            eq(schema.deskMemory.id, input.memoryId),
            eq(schema.deskMemory.deskId, row.id),
            eq(schema.deskMemory.accountId, ctx.accountId),
          ),
        );
      if (!semantic) throw notFound("Memory");
      await ctx.db.delete(schema.deskMemory).where(eq(schema.deskMemory.id, semantic.id));
      const [changed] = await ctx.db
        .update(schema.productAgents)
        .set({ revision: row.revision + 1 })
        .where(eq(schema.productAgents.id, row.id))
        .returning();
      return deskView(changed!);
    }
    if (/^(?:product:[0-9a-f-]{36}:)?rejected:/.test(memory.key))
      await ctx.db
        .update(schema.productSuggestions)
        .set({
          rejectReason: null,
          revisitCondition: null,
          revision: sql`${schema.productSuggestions.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(schema.productSuggestions.accountId, ctx.accountId),
            eq(schema.productSuggestions.agentId, row.id),
            eq(schema.productSuggestions.fingerprint, memory.key.slice(memory.key.indexOf("rejected:") + 9)),
          ),
        );
    await ctx.db.delete(schema.productAgentMemory).where(eq(schema.productAgentMemory.id, memory.id));
    const [changed] = await ctx.db
      .update(schema.productAgents)
      .set({ revision: row.revision + 1 })
      .where(eq(schema.productAgents.id, row.id))
      .returning();
    return deskView(changed!);
  }),
  scorecard: op(contracts.deskScorecard, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId);
    await authorizeDeskSetup(ctx, row);
    const card = await scorecard(ctx.db, row);
    const runs = await ctx.db.select().from(schema.productAgentRuns).where(eq(schema.productAgentRuns.agentId, row.id));
    const allowed = await visibleProjects(ctx);
    const visibleSuggestions = new Set(
      (
        await ctx.db
          .select({ id: schema.productSuggestions.id, projectId: schema.productSuggestions.projectId })
          .from(schema.productSuggestions)
          .where(eq(schema.productSuggestions.agentId, row.id))
      )
        .filter((s) => allowed.has(s.projectId))
        .map((s) => s.id),
    );
    // The compatibility scorecard has project run fields; expose filtered summaries only.
    return {
      ...card,
      runs: card.runs
        .filter(
          (r) =>
            !runs.find((run) => run.id === r.id)?.draft || runs.find((run) => run.id === r.id)?.draft === ctx.userId,
        )
        .map((r) => ({
          ...r,
          projectId: r.projectId ?? "00000000-0000-4000-8000-000000000000",
          summary: row.scope === "organization" ? r.status : r.summary,
          suggestionIds: r.suggestionIds.filter((id) => visibleSuggestions.has(id)),
        })),
    };
  }),
  deliveryRules: op(contracts.setDeskDelivery, async (ctx, input) => {
    const row = await memberDesk(ctx, input.deskId, input.expectedRevision, true),
      version = await ensureDeskVersion(ctx.db, row);
    return updateVersion(ctx, row, { ...version.definition, delivery: input.delivery }, "Updated delivery rules");
  }),
};
export const deskRouter = t.router({
  // Desk improvements
  improve: asMutation(deskOps.improve),
  improvements: asQuery(deskOps.improvements),
  tryImprovement: asMutation(deskOps.tryImprovement),
  approveImprovement: asMutation(deskOps.approveImprovement),
  dismissImprovement: asMutation(deskOps.dismissImprovement),
  improvementSchedule: asMutation(deskOps.improvementSchedule),
  // Morning brief.
  templates: asQuery(deskOps.templates),
  list: asQuery(deskOps.list),
  create: asMutation(deskOps.create),
  update: asMutation(deskOps.update),
  versions: asQuery(deskOps.versions),
  diffVersions: asQuery(deskOps.diffVersions),
  draftRun: asMutation(deskOps.draftRun),
  promote: asMutation(deskOps.promote),
  rollback: asMutation(deskOps.rollback),
  pause: asMutation(deskOps.pause),
  resume: asMutation(deskOps.resume),
  run: asMutation(deskOps.run),
  delete: asMutation(deskOps.delete),
  runs: asQuery(deskOps.runs),
  brief: asQuery(deskOps.brief),
  publishBriefItem: asMutation(deskOps.publishBriefItem),
  morning: asQuery(deskOps.morning),
  readMorning: asMutation(deskOps.readMorning),
  memory: asQuery(deskOps.memory),
  forget: asMutation(deskOps.forget),
  scorecard: asQuery(deskOps.scorecard),
  deliveryRules: asMutation(deskOps.deliveryRules),
});
