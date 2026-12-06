import { requireProjectMember, schedule, schema, type Executor } from "@veltic/db";
import {
  notFound,
  productFinding,
  staleRevision,
  type ProductAgentSettings,
  type ProductFinding,
} from "@veltic/shared";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";

export const {
  productAgents,
  productAgentRuns,
  productAgentMemory,
  productSuggestions,
  productShots,
  productImpactChecks,
} = schema;
export type AgentRow = typeof productAgents.$inferSelect;
export type SuggestionRow = typeof productSuggestions.$inferSelect;
export const agentView = (row: AgentRow) => ({
  ...row,
  projectId: row.projectId!,
  nextRunAt: row.nextRunAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});
export const runView = (row: typeof productAgentRuns.$inferSelect, suggestionIds: string[] = []) => ({
  ...row,
  projectId: row.projectId!,
  suggestionIds,
  scheduledFor: row.scheduledFor.toISOString(),
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
});
export const suggestionView = (row: SuggestionRow) => ({
  ...row,
  checkDate: row.checkDate?.toISOString(),
  snoozedUntil: row.snoozedUntil?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
export async function memberAgent(ctx: OpCtx, agentId: string, expectedRevision?: number) {
  const [row] = await ctx.db
    .select()
    .from(productAgents)
    .where(
      and(eq(productAgents.id, agentId), eq(productAgents.accountId, ctx.accountId), isNull(productAgents.deletedAt)),
    )
    .for("update");
  if (!row || row.scope !== "project" || !row.projectId) throw notFound("Project agent");
  await requireProjectMember(ctx.db, ctx, row.projectId);
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("Project agent");
  return { ...row, projectId: row.projectId };
}
export async function memberSuggestion(ctx: OpCtx, suggestionId: string, expectedRevision: number) {
  const [row] = await ctx.db
    .select()
    .from(productSuggestions)
    .where(and(eq(productSuggestions.id, suggestionId), eq(productSuggestions.accountId, ctx.accountId)))
    .for("update");
  if (!row) throw notFound("Suggestion");
  await requireProjectMember(ctx.db, ctx, row.projectId);
  if (row.revision !== expectedRevision) throw staleRevision("Suggestion");
  return row;
}
export async function remember(
  db: Executor,
  agent: Pick<AgentRow, "id" | "accountId" | "projectId">,
  key: string,
  value: unknown,
) {
  const [parent] = await db.select({ projectId: productAgents.projectId, scope: productAgents.scope }).from(productAgents).where(and(eq(productAgents.id, agent.id), eq(productAgents.accountId, agent.accountId)));
  if (!parent) throw notFound("Desk");
  // Board triage supplies its finding's product, while memory inherits the desk scope.
  const scopedKey = parent.scope !== "project" && agent.projectId ? `product:${agent.projectId}:${key}` : key;
  await db
    .insert(productAgentMemory)
    .values({ accountId: agent.accountId, projectId: parent.projectId, agentId: agent.id, key: scopedKey, value })
    .onConflictDoUpdate({
      target: [productAgentMemory.agentId, productAgentMemory.key],
      set: { value, updatedAt: new Date() },
    });
}
export function monthKey(date: Date, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit" }).format(date);
}
export async function scorecard(db: Executor, agent: AgentRow, now = new Date()) {
  const suggestions = await db
    .select()
    .from(productSuggestions)
    .where(and(eq(productSuggestions.agentId, agent.id), eq(productSuggestions.accountId, agent.accountId)));
  const runs = await db
    .select()
    .from(productAgentRuns)
    .where(and(eq(productAgentRuns.agentId, agent.id), eq(productAgentRuns.accountId, agent.accountId)))
    .orderBy(desc(productAgentRuns.scheduledFor));
  const accepted = suggestions.filter((s) => s.status === "accepted").length;
  const rejected = suggestions.filter((s) => s.status === "rejected").length;
  const taskIds = new Set(suggestions.flatMap((s) => (s.taskId ? [s.taskId] : [])));
  const events = taskIds.size
    ? await db
        .select({ taskId: schema.taskEvents.taskId })
        .from(schema.taskEvents)
        .where(
          and(
            ...(agent.projectId ? [eq(schema.taskEvents.projectId, agent.projectId)] : []),
            eq(schema.taskEvents.accountId, agent.accountId),
            eq(schema.taskEvents.kind, "merged"),
          ),
        )
    : [];
  const tasks = taskIds.size
    ? await db
        .select({ id: schema.tasks.id, status: schema.tasks.status })
        .from(schema.tasks)
        .where(and(...(agent.projectId ? [eq(schema.tasks.projectId, agent.projectId)] : []), eq(schema.tasks.accountId, agent.accountId)))
    : [];
  const actedOn = new Set([
    ...events.filter((e) => taskIds.has(e.taskId)).map((e) => e.taskId),
    ...tasks.filter((t) => taskIds.has(t.id) && t.status !== "todo").map((t) => t.id),
  ]).size;
  const costUsd = runs.reduce((sum, r) => sum + r.costUsd, 0);
  const spend = await db
    .select({ amount: schema.memberSpend.amount, createdAt: schema.memberSpend.createdAt })
    .from(schema.memberSpend)
    .innerJoin(productAgentRuns, eq(productAgentRuns.id, schema.memberSpend.productRunId))
    .where(and(eq(schema.memberSpend.accountId, agent.accountId), eq(productAgentRuns.agentId, agent.id)));
  const monthly = spend.filter(
    (s) => monthKey(s.createdAt, agent.settings.timezone) === monthKey(now, agent.settings.timezone),
  );
  return {
    suggestions: suggestions.length,
    accepted,
    rejected,
    actedOn,
    acceptedRate: suggestions.length ? accepted / suggestions.length : 0,
    rejectedRate: suggestions.length ? rejected / suggestions.length : 0,
    actedOnRate: suggestions.length ? actedOn / suggestions.length : 0,
    costUsd,
    costPerAccepted: accepted ? costUsd / accepted : null,
    monthlySpentUsd: monthly.reduce((sum, r) => sum + r.amount, 0),
    monthlyReservedUsd: runs
      .filter((r) => r.status === "queued" || r.status === "running" || r.status === "uncertain")
      .reduce((sum, r) => sum + Math.max(0, r.reservedUsd - r.costUsd), 0),
    cadenceMultiplier: agent.cadenceMultiplier,
    reason: agent.pauseReason,
    runs: await runsWithSuggestions(db, agent, runs.slice(0, 20)),
  };
}
export async function runsWithSuggestions(
  db: Executor,
  agent: Pick<AgentRow, "id" | "accountId">,
  runs: Array<typeof productAgentRuns.$inferSelect>,
) {
  const memories = await db
    .select()
    .from(productAgentMemory)
    .where(and(eq(productAgentMemory.agentId, agent.id), eq(productAgentMemory.accountId, agent.accountId)));
  const suggestions = await db
    .select({ id: productSuggestions.id, fingerprint: productSuggestions.fingerprint })
    .from(productSuggestions)
    .where(and(eq(productSuggestions.agentId, agent.id), eq(productSuggestions.accountId, agent.accountId)));
  return runs.map((run) => {
    const value = memories.find((m) => m.key === `run:${run.id}`)?.value as
      { suggestionFingerprints?: string[]; fingerprints?: string[] } | undefined;
    const fingerprints = value?.suggestionFingerprints ?? value?.fingerprints ?? [];
    return runView(
      run,
      suggestions.filter((s) => fingerprints.includes(s.fingerprint)).map((s) => s.id),
    );
  });
}
export async function applyThrottle(db: Executor, agent: AgentRow) {
  const card = await scorecard(db, agent);
  if (card.suggestions < 10 || card.actedOnRate >= 0.1 || agent.cadenceMultiplier >= 2 || agent.status === "paused")
    return;
  const reason = "Fewer than 10% of at least 10 suggestions were acted on. Running half as often.";
  const interval = { hourly: 3600_000, daily: 86400_000, weekdays: 86400_000, weekly: 7 * 86400_000 }[agent.settings.cadence];
  const next = agent.nextRunAt ? new Date(agent.nextRunAt.getTime() + interval) : null;
  const [changed] = await db
    .update(productAgents)
    .set({
      status: "throttled",
      cadenceMultiplier: 2,
      pauseReason: reason,
      revision: agent.revision + 1,
      nextRunAt: next,
    })
    .where(
      and(
        eq(productAgents.id, agent.id),
        eq(productAgents.revision, agent.revision),
        ne(productAgents.status, "paused"),
      ),
    )
    .returning();
  if (!changed) return;
  if (next)
    await schedule(db, {
      accountId: agent.accountId,
      kind: "product.tick",
      payload: { agentId: agent.id, scheduledFor: next.toISOString() },
      runAt: next,
    });
  await remember(db, agent, "throttle", { reason, suggestions: card.suggestions, actedOnRate: card.actedOnRate });
}
export async function storeFindings(
  db: Executor,
  agent: AgentRow,
  findings: ProductFinding[],
  now = new Date(),
  checkSettings: ProductAgentSettings = agent.settings,
) {
  if (!agent.projectId) throw new Error("Board findings need a project.");
  const projectId = agent.projectId;
  for (const raw of findings) {
    const finding = productFinding.parse(raw);
    const [existing] = await db
      .select()
      .from(productSuggestions)
      .where(
        and(eq(productSuggestions.projectId, projectId), eq(productSuggestions.fingerprint, finding.fingerprint)),
      )
      .for("update");
    if (existing) {
      if (existing.status === "accepted") continue;
      const identity = (e: ProductFinding["evidence"][number]) =>
        e.url
          ? `url:${e.url}`
          : e.kind === "screenshot"
            ? `shot:${e.path}:${e.note}`
            : `${e.kind}:${e.path ?? ""}:${e.quote ?? e.note}`;
      const before = new Set(existing.evidence.map(identity));
      const novel = new Map(finding.evidence.filter((e) => !before.has(identity(e))).map((e) => [identity(e), e]));
      if (existing.status === "rejected" && existing.rejectReason && novel.size < 2) continue;
      if (existing.status === "snoozed" && existing.snoozedUntil && existing.snoozedUntil > now) continue;
      if (existing.status === "snoozed" && !existing.snoozedUntil && novel.size === 0) continue;
      if (existing.status === "new" && novel.size === 0) continue;
      await db
        .update(productSuggestions)
        .set({
          ...finding,
          evidence: [...existing.evidence, ...novel.values()].slice(-30),
          checkDate: finding.checkDate ? new Date(finding.checkDate) : existing.checkDate,
          status: "new",
          snoozedUntil: null,
          revision: existing.revision + 1,
          updatedAt: now,
        })
        .where(eq(productSuggestions.id, existing.id));
      await remember(db, agent, `check:${finding.fingerprint}`, checkSettings);
      continue;
    }
    const tasks = await db
      .select({ title: schema.tasks.title, extras: schema.tasks.extras })
      .from(schema.tasks)
      .where(and(eq(schema.tasks.accountId, agent.accountId), ...(agent.projectId ? [eq(schema.tasks.projectId, agent.projectId)] : [])));
    if (
      tasks.some(
        (t) =>
          t.title.toLowerCase() === finding.title.toLowerCase() ||
          (t.extras as Record<string, unknown>).suggestionFingerprint === finding.fingerprint,
      )
    )
      continue;
    const [inserted] = await db
      .insert(productSuggestions)
      .values({
        ...finding,
        accountId: agent.accountId,
        projectId,
        agentId: agent.id,
        checkDate: finding.checkDate ? new Date(finding.checkDate) : new Date(now.getTime() + 7 * 86400_000),
      })
      .onConflictDoNothing()
      .returning({ id: productSuggestions.id });
    if (inserted) await remember(db, agent, `check:${finding.fingerprint}`, checkSettings);
  }
  await applyThrottle(db, agent);
}
