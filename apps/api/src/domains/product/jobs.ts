// Desks
import { ensureDeskVersion, getVersion, newDeskVersion } from "../desks/versions.ts";
import { executeDeskRun, recordLegacyBrief } from "../desks/execution.ts";
import { traceDeskRun } from "../desks/telemetry.ts";
import { telemetryStage } from "../../telemetry.ts";
import { randomUUID } from "node:crypto";
import { DESK_MEMORY_ALLOWANCE_USD, deskModelScope, deskSpendScope } from "../desks/spend.ts";
import {
  deskMemories,
  matchMemory,
  noteMemorySeen,
  prepareMemoryFindings,
  recallDeskMemory,
  storeFindingMemory,
} from "../desks/memory.ts";
import type { DeskDefinition } from "@veltic/shared";
import {
  redactSecretData,
  resolveSecrets,
  schedule,
  schema,
  type Db,
  type Executor,
  type JobHandler,
} from "@veltic/db";
import {
  computePolicy,
  modelAllowed,
  modelPolicy,
  OPEN_POLICY,
  productAgentSettings,
  productFinding,
  type ProductAgentSettings,
} from "@veltic/shared";
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { liveMode } from "@veltic/agents";
import { appendTaskEvent } from "@veltic/board";
// Budgets
import { budgetDollars, monthlyBudgetRoom } from "@veltic/db";
import { ChargedRunError, runProductAgent } from "./runners.ts";
import { withGatewayKey } from "@veltic/gateway";
import { internalModelKey } from "../../internal-model-key.ts";
import {
  productAgents,
  productAgentRuns,
  productAgentMemory,
  productSuggestions,
  productShots,
  productImpactChecks,
  remember,
  scorecard,
  storeFindings,
  type AgentRow,
} from "./store.ts";

const DAY = 86400_000;
function localDate(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const number = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(number("year"), number("month") - 1, number("day"), number("hour"), number("minute"));
}
function atLocalTime(wallClock: number, timezone: string) {
  const guesses = [-DAY, 0, DAY].map((offset) => {
    const anchor = wallClock + offset;
    return new Date(wallClock - (localDate(new Date(anchor), timezone) - anchor));
  });
  const exact = guesses.filter((date) => localDate(date, timezone) === wallClock);
  if (exact.length) return new Date(Math.min(...exact.map((date) => date.getTime())));
  return guesses.filter((date) => localDate(date, timezone) > wallClock).sort((a, b) => a.getTime() - b.getTime())[0]!;
}
export function nextCadence(agent: AgentRow, now: Date) {
  if (
    agent.settings.cadence !== "hourly" &&
    (agent.settings.time || agent.settings.dayOfWeek !== undefined || agent.settings.cadence === "weekdays")
  ) {
    const [hours = 9, minutes = 0] = (agent.settings.time ?? "09:00").split(":").map(Number);
    const local = new Date(localDate(now, agent.settings.timezone));
    const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hours, minutes);
    for (let days = 0; days < 22; days++) {
      const wall = today + days * DAY;
      if (agent.settings.cadence === "weekdays" && [0, 6].includes(new Date(wall).getUTCDay())) continue;
      if (agent.settings.cadence === "weekly" && new Date(wall).getUTCDay() !== (agent.settings.dayOfWeek ?? 1))
        continue;
      const result = atLocalTime(wall, agent.settings.timezone);
      if (result <= now) continue;
      const extra = (agent.cadenceMultiplier - 1) * (agent.settings.cadence === "weekly" ? 7 : 1) * DAY;
      if (!extra) return result;
      let delayed = wall + extra;
      if (agent.settings.cadence === "weekdays") while ([0, 6].includes(new Date(delayed).getUTCDay())) delayed += DAY;
      return atLocalTime(delayed, agent.settings.timezone);
    }
  }
  const interval =
    { hourly: 3600_000, daily: DAY, weekdays: DAY, weekly: 7 * DAY }[agent.settings.cadence] * agent.cadenceMultiplier;
  const next = new Date(now.getTime() + interval);
  if (agent.settings.cadence === "hourly") return next;
  const offset = (date: Date) => {
    const fields = new Intl.DateTimeFormat("en-GB", {
      timeZone: agent.settings.timezone,
      timeZoneName: "longOffset",
    }).formatToParts(date);
    const match = fields.find((f) => f.type === "timeZoneName")?.value.match(/GMT([+-])(\d{2}):(\d{2})/);
    return match ? (match[1] === "+" ? 1 : -1) * (Number(match[2]) * 60 + Number(match[3])) * 60_000 : 0;
  };
  return new Date(next.getTime() + offset(now) - offset(next));
}
async function pauseAtCap(db: Executor, agent: AgentRow) {
  await db
    .update(productAgents)
    .set({ status: "paused", pauseReason: "Stopped at limit", revision: sql`${productAgents.revision} + 1` })
    .where(and(eq(productAgents.id, agent.id), eq(productAgents.revision, agent.revision)));
}
export async function reserveRun(
  db: Executor,
  agent: AgentRow,
  scheduledFor: Date,
  missed = false,
  checkSettings?: ProductAgentSettings,
  options?: { versionId: string; draftEditorUserId?: string; purpose?: "brief" | "improvement" | "improvement_trial" },
) {
  await db.select({ id: productAgents.id }).from(productAgents).where(eq(productAgents.id, agent.id)).for("update");
  const [prior] = await db
    .select()
    .from(productAgentRuns)
    .where(and(eq(productAgentRuns.agentId, agent.id), eq(productAgentRuns.scheduledFor, scheduledFor)));
  if (prior) return prior;
  let version = options ? await getVersion(db, agent, options.versionId) : await ensureDeskVersion(db, agent);
  if (checkSettings && JSON.stringify(checkSettings) !== JSON.stringify(version.definition.settings))
    version = await newDeskVersion(
      db,
      agent,
      { ...version.definition, settings: checkSettings },
      agent.serviceUserId,
      "Pinned settings for an impact check",
    );
  const monthly = await monthlyBudgetRoom(db, agent);
  const card = await scorecard(db, agent);
  const remaining = Math.max(0, agent.settings.monthlyCap - card.monthlySpentUsd - card.monthlyReservedUsd);
  const reservation = missed ? 0 : budgetDollars(Math.min(agent.settings.perRun, remaining, monthly.remaining));
  const [account] = await db
    .select({ settings: schema.accounts.settings })
    .from(schema.accounts)
    .where(eq(schema.accounts.id, agent.accountId));
  const settings = account?.settings as Record<string, unknown> | undefined;
  const policy = modelPolicy.safeParse(settings?.models);
  const compute = computePolicy.safeParse(settings?.compute);
  const definition = version?.definition as DeskDefinition | undefined;
  const chosenModel = definition?.model ?? "DeepSeek V4.1 Flash";
  const noSearchKey =
    liveMode() &&
    (!options?.purpose || options.purpose === "brief") &&
    version.definition.tools.includes("web_search") &&
    !process.env.BRAVE_API_KEY;
  const blocked = !modelAllowed("veltic", chosenModel, policy.success ? policy.data : OPEN_POLICY)
    ? "Model blocked by organization policy"
    : (!options?.purpose || options.purpose === "brief") &&
        agent.kind === "walkthrough" &&
        compute.success &&
        !compute.data.allowed.includes("managed")
      ? "Cloud execution is disabled by organization policy"
      : noSearchKey
        ? "Needs a search key"
        : null;
  const status = missed ? "missed" : reservation <= 0 || blocked ? "stopped" : "queued";
  const summary = missed
    ? "Missed while the scheduler was offline. No replay."
    : blocked
      ? blocked
      : reservation <= 0 && monthly.remaining <= remaining
        ? `Stopped at limit. ${monthly.reason}`
        : reservation <= 0
          ? card.monthlySpentUsd >= agent.settings.monthlyCap
            ? "Stopped at limit"
            : "Waiting for reserved budget"
          : "";
  const [run] = await db
    .insert(productAgentRuns)
    .values({
      accountId: agent.accountId,
      projectId: agent.projectId,
      agentId: agent.id,
      scheduledFor,
      versionId: options?.versionId ?? version!.id,
      draft: options?.draftEditorUserId,
      purpose: options?.purpose ?? "brief",
      settings: checkSettings ?? agent.settings,
      reservedUsd: status === "queued" ? reservation : 0,
      status,
      summary,
      completedAt: status === "queued" ? null : new Date(),
    })
    .onConflictDoNothing()
    .returning();
  if (!run)
    return (
      await db
        .select()
        .from(productAgentRuns)
        .where(and(eq(productAgentRuns.agentId, agent.id), eq(productAgentRuns.scheduledFor, scheduledFor)))
    )[0]!;
  if (status !== "queued")
    await db
      .update(productAgentRuns)
      .set({
        brief: {
          runId: run.id,
          deskId: agent.id,
          deskName: agent.name,
          versionId: run.versionId,
          draft: Boolean(run.draft),
          label: run.draft ? "Draft run" : "Brief",
          headline: summary,
          items: [],
          omitted: 0,
          checked: [],
          costUsd: 0,
          sourcesCount: 0,
          createdAt: new Date().toISOString(),
        },
      })
      .where(eq(productAgentRuns.id, run.id));
  if (!missed && card.monthlySpentUsd >= agent.settings.monthlyCap - 1e-9) await pauseAtCap(db, agent);
  if (blocked && !options?.draftEditorUserId)
    await db
      .update(productAgents)
      .set({ status: "paused", pauseReason: blocked, revision: sql`${productAgents.revision} + 1` })
      .where(eq(productAgents.id, agent.id));
  if (status === "queued")
    await schedule(db, { accountId: agent.accountId, kind: "product.execute", payload: { runId: run.id } });
  return run;
}
const tick: JobHandler = async (db, job) => {
  const [agent] = await db
    .select()
    .from(productAgents)
    .where(
      and(
        eq(productAgents.id, String(job.payload.agentId)),
        eq(productAgents.accountId, job.accountId),
        isNull(productAgents.deletedAt),
      ),
    )
    .for("update");
  if (!agent || agent.status === "paused") return;
  const due = new Date(String(job.payload.scheduledFor));
  if (!Number.isFinite(due.getTime()) || agent.nextRunAt?.getTime() !== due.getTime()) return;
  const now = new Date();
  const missed = now.getTime() - due.getTime() > 5 * 60_000;
  await reserveRun(db, agent, due, missed);
  const next = nextCadence(agent, now);
  await db.update(productAgents).set({ nextRunAt: next }).where(eq(productAgents.id, agent.id));
  await schedule(db, {
    accountId: agent.accountId,
    kind: "product.tick",
    payload: { agentId: agent.id, scheduledFor: next.toISOString() },
    runAt: next,
  });
};
export async function fireProductRelease(
  db: Executor,
  event: { accountId: string; projectId: string; sourceEventId: string; releasedAt: string },
) {
  if (!event.sourceEventId || event.sourceEventId.length > 500 || !Number.isFinite(Date.parse(event.releasedAt)))
    throw new Error("A release needs a source event ID and valid timestamp.");
  await schedule(db, { accountId: event.accountId, kind: "product.release", payload: event });
}
const release: JobHandler = async (db, job) => {
  const { fireDeskTrigger } = await import("../desks/triggers.ts");
  await fireDeskTrigger(db, {
    accountId: job.accountId,
    projectId: String(job.payload.projectId),
    sourceEventId: String(job.payload.sourceEventId),
    kind: "release_tag",
    releasedAt: String(job.payload.releasedAt),
  });
};
export const executeProductRun = async (
  db: Executor,
  job: { accountId: string; payload: Record<string, unknown> },
  claimed = false,
) => {
  const [run] = await db
    .select()
    .from(productAgentRuns)
    .where(and(eq(productAgentRuns.id, String(job.payload.runId)), eq(productAgentRuns.accountId, job.accountId)))
    .for("update");
  if (!run || run.status !== (claimed ? "running" : "queued")) return;
  const [agent] = await db
    .select()
    .from(productAgents)
    .where(and(eq(productAgents.id, run.agentId), eq(productAgents.accountId, job.accountId)))
    .for("update");
  if (!agent) return;
  const key = liveMode()
    ? await internalModelKey(db, {
        accountId: agent.accountId,
        ownerUserId: agent.scope === "personal" ? (agent.ownerUserId ?? undefined) : undefined,
      })
    : undefined;
  return withGatewayKey(key, async () => {
    if (agent.deletedAt || (agent.status === "paused" && !run.draft)) {
      await db
        .update(productAgentRuns)
        .set({
          status: "stopped",
          reservedUsd: 0,
          summary: "Agent paused before this run started",
          completedAt: new Date(),
        })
        .where(eq(productAgentRuns.id, run.id));
      return;
    }
    if (run.versionId && run.purpose !== "brief") {
      const version = await getVersion(db, agent, run.versionId);
      if (run.purpose === "improvement") {
        const { executeImprovement } = await import("../desks/improvements.ts");
        await executeImprovement(db, agent, run, version.definition);
      } else {
        const { executeImprovementTrial } = await import("../desks/improvement-trial.ts");
        await executeImprovementTrial(db, agent, run, version.definition);
      }
      return;
    }
    if (run.versionId) {
      const [version] = await db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, run.versionId));
      if (version && (!version.definition.legacyKind || run.draft || agent.scope !== "project")) {
        await executeDeskRun(db, agent, run, version.definition);
        return;
      }
    }
    return traceDeskRun(db, agent, run, () => executeLegacyProductRun(db, agent, run!));
  });
};

async function executeLegacyProductRun(
  db: Executor,
  agent: AgentRow,
  initialRun: typeof productAgentRuns.$inferSelect,
) {
  let run = initialRun;
  if (!agent.projectId) throw new Error("Legacy run needs a project.");
  const projectId = agent.projectId;
  // Recheck queued work against policy reductions before dispatching paid work.
  const allocation = await db.transaction(async (tx) => {
    const monthly = await monthlyBudgetRoom(tx, { ...agent, productRunId: run!.id });
    const card = await scorecard(tx, agent);
    const otherReserved = Math.max(0, card.monthlyReservedUsd - Math.max(0, run!.reservedUsd - run!.costUsd));
    const ownRemaining = budgetDollars(agent.settings.monthlyCap - card.monthlySpentUsd - otherReserved);
    const amount = budgetDollars(Math.min(run!.reservedUsd, monthly.remaining, ownRemaining));
    const reason =
      monthly.remaining <= Math.min(run!.reservedUsd, ownRemaining)
        ? monthly.reason
        : ownRemaining <= run!.reservedUsd
          ? "Project agent monthly budget reached."
          : "";
    await tx
      .update(productAgentRuns)
      .set({
        reservedUsd: amount,
        ...(amount
          ? {}
          : { status: "stopped" as const, summary: `Stopped at limit. ${reason}`, completedAt: new Date() }),
      })
      .where(eq(productAgentRuns.id, run!.id));
    return { amount, reason };
  });
  if (!allocation.amount) return;
  run = { ...run, reservedUsd: allocation.amount };
  await db.update(productAgentRuns).set({ status: "running" }).where(eq(productAgentRuns.id, run.id));
  const memories = await db
    .select()
    .from(productAgentMemory)
    .where(and(eq(productAgentMemory.agentId, agent.id), eq(productAgentMemory.accountId, agent.accountId)));
  const secrets = await resolveSecrets(db, {
    accountId: agent.accountId,
    projectId: agent.projectId,
    ownerUserId: agent.serviceUserId,
    projectAgent: true,
  });
  const scope = deskSpendScope(db, agent, run);
  const memoryAllowance = liveMode() ? DESK_MEMORY_ALLOWANCE_USD : 0;
  let stageBase = scope.costUsd;
  try {
    const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, projectId));
    const product = { projectId, name: project?.name ?? "Project" };
    const alreadyReported = await recallDeskMemory(db, agent, product, agent.kind, scope);
    const known = await deskMemories(db, agent, product);
    const cheapSeen = new Set<string>();
    const resolvedFindings = new Map<string, import("@veltic/shared").ProductFinding>();
    stageBase = scope.costUsd;
    const taskTitles =
      agent.kind === "market"
        ? await db
            .select({ title: schema.tasks.title })
            .from(schema.tasks)
            .where(and(eq(schema.tasks.accountId, agent.accountId), eq(schema.tasks.projectId, projectId)))
        : [];
    const capturedInputs: import("@veltic/shared").DeskInput[] = [];
    const result = redactSecretData(
      await runProductAgent({
        db,
        accountId: agent.accountId,
        projectId,
        serviceUserId: agent.serviceUserId,
        agentId: agent.id,
        runId: run.id,
        kind: agent.kind,
        settings: run.settings,
        budgetUsd: Math.max(0, run.reservedUsd - scope.costUsd - memoryAllowance),
        scope: deskModelScope(scope, memoryAllowance),
        alreadyReported,
        knownFindings: known.map(({ fingerprint, title, severity }) => ({ fingerprint, title, severity })),
        onKnownFinding: (finding) => {
          const normal = (s: string) =>
            s
              .toLowerCase()
              .replace(/[^\p{L}\p{N}]+/gu, " ")
              .trim();
          for (const m of known) {
            if (m.fingerprint !== finding.fingerprint && normal(m.title) !== normal(finding.title)) continue;
            if (m.kind === "resolved") resolvedFindings.set(finding.fingerprint, finding);
            else cheapSeen.add(m.id);
          }
        },
        onInput: async (entry) => {
          if (Buffer.byteLength(JSON.stringify(capturedInputs)) + Buffer.byteLength(JSON.stringify(entry)) > 5_000_000)
            throw new Error("Run inputs reached the 5 MB storage cap.");
          capturedInputs.push(entry);
          await db
            .update(productAgentRuns)
            .set({ inputs: [...capturedInputs] })
            .where(eq(productAgentRuns.id, run.id));
        },
        onSpend: async (costUsd) => {
          if (!Number.isFinite(costUsd) || costUsd < 0 || costUsd > run.reservedUsd)
            throw new Error("Runner exceeded its reservation");
          await scope.settle(stageBase + costUsd);
        },
        ...(agent.kind === "market" ? { novelty: { titles: taskTitles.map((t) => t.title), fingerprints: [] } } : {}),
        memory: Object.fromEntries(memories.map((m) => [m.key, m.value])),
        checkDate: new Date(run.scheduledFor.getTime() + 7 * DAY).toISOString(),
      }),
      secrets,
    );
    if (resolvedFindings.size) result.findings.push(...redactSecretData([...resolvedFindings.values()], secrets));
    await scope.settle(stageBase + result.costUsd);
    if (!Number.isFinite(result.costUsd) || result.costUsd < 0 || result.costUsd > run.reservedUsd)
      throw new Error("Runner exceeded its reservation");
    for (const shot of result.shots ?? [])
      await db
        .insert(productShots)
        .values({ ...shot, accountId: agent.accountId, projectId, runId: run.id })
        .onConflictDoNothing();
    const prepared = await prepareMemoryFindings(
      db,
      agent,
      result.findings.map((f) => ({ product, finding: productFinding.parse(f) })),
      scope,
    );
    for (const m of known.filter((row) => cheapSeen.has(row.id))) await noteMemorySeen(db, m);
    const findings: import("@veltic/shared").ProductFinding[] = [];
    const posted: Array<
      (typeof prepared)[number] & { match: Awaited<ReturnType<typeof deskMemories>>[number] | undefined }
    > = [];
    for (const entry of prepared) {
      const decision = matchMemory(entry.finding, entry.embedding, known);
      if (!decision.post) {
        if (decision.match && !cheapSeen.has(decision.match.id)) await noteMemorySeen(db, decision.match);
        continue;
      }
      const finding = decision.match ? { ...entry.finding, fingerprint: decision.match.fingerprint } : entry.finding;
      findings.push(finding);
      posted.push({ ...entry, finding, match: decision.match });
    }
    for (const finding of findings)
      for (const evidence of finding.evidence) {
        if (evidence.kind !== "screenshot") continue;
        const [shot] = await db
          .select({ id: productShots.id })
          .from(productShots)
          .where(
            and(
              eq(productShots.id, evidence.shotId ?? ""),
              eq(productShots.runId, run.id),
              eq(productShots.accountId, agent.accountId),
            ),
          );
        if (!shot) throw new Error("Finding refers to a missing screenshot");
      }
    await telemetryStage("routing", async () => {
      await storeFindings(db, agent, findings, new Date(), result.settings ?? run.settings);
      for (const entry of posted) {
        const [suggestion] = await db
          .select()
          .from(schema.productSuggestions)
          .where(
            and(
              eq(schema.productSuggestions.accountId, agent.accountId),
              eq(schema.productSuggestions.projectId, projectId),
              eq(schema.productSuggestions.fingerprint, entry.finding.fingerprint),
            ),
          );
        await storeFindingMemory(
          db,
          agent,
          entry,
          {
            id: randomUUID(),
            finding: entry.finding,
            product,
            destination: "suggestions",
            change: entry.match ? "updated" : "new",
            ...(suggestion
              ? { suggestionId: suggestion.id, ...(suggestion.taskId ? { taskId: suggestion.taskId } : {}) }
              : {}),
          },
          entry.match,
        );
      }
      await recordLegacyBrief(db, agent, run, { ...result, costUsd: scope.costUsd }, findings);
    });
    for (const { key, value } of result.memory ?? []) await remember(db, agent, key, value);
    await remember(db, agent, `run:${run.id}`, {
      fingerprints: result.checkedFingerprints ?? findings.map((f) => f.fingerprint),
      suggestionFingerprints: findings.map((f) => f.fingerprint),
      complete: result.checkComplete === true,
    });
    const monthlyLimitReached = allocation.reason && result.costUsd >= run.reservedUsd - 1e-9;
    await db
      .update(productAgentRuns)
      .set({
        status: result.pauseReason || monthlyLimitReached ? "stopped" : "succeeded",
        costUsd: scope.costUsd,
        summary: monthlyLimitReached
          ? `Stopped at limit. ${allocation.reason}`
          : (result.summary ?? `${findings.length} verified findings`),
        completedAt: new Date(),
      })
      .where(eq(productAgentRuns.id, run.id));
    if (result.pauseReason && result.pauseReason !== "Stopped at limit")
      await db
        .update(productAgents)
        .set({ status: "paused", pauseReason: result.pauseReason, revision: sql`${productAgents.revision} + 1` })
        .where(and(eq(productAgents.id, agent.id), eq(productAgents.revision, agent.revision)));
    const [current] = await db.select().from(productAgents).where(eq(productAgents.id, agent.id));
    if (current) {
      const card = await scorecard(db, current);
      if (card.monthlySpentUsd >= current.settings.monthlyCap - 1e-9) await pauseAtCap(db, current);
    }
  } catch (error) {
    if (error instanceof ChargedRunError)
      await db
        .update(productAgentRuns)
        .set({ costUsd: Math.min(run.reservedUsd, Math.max(scope.costUsd, stageBase + error.costUsd)) })
        .where(eq(productAgentRuns.id, run.id));
    await db
      .update(productAgentRuns)
      .set({
        status: liveMode() && (!(error instanceof ChargedRunError) || error.uncertain) ? "uncertain" : "failed",
        summary: redactSecretData(error instanceof Error ? error.message : "Run failed", secrets),
        completedAt: new Date(),
      })
      .where(eq(productAgentRuns.id, run.id));
  }
}
export const productJobs: Record<string, JobHandler> = {
  "product.tick": tick,
  "product.release": release,
  "product.execute": async (db, job) => {
    if (!liveMode()) await executeProductRun(db, job);
  },
  "product.impact.complete": async (db, job) => {
    const [check] = await db
      .select()
      .from(productImpactChecks)
      .where(
        and(eq(productImpactChecks.id, String(job.payload.checkId)), eq(productImpactChecks.accountId, job.accountId)),
      )
      .for("update");
    if (!check || check.verdict) return;
    const [run] = await db
      .select()
      .from(productAgentRuns)
      .where(and(eq(productAgentRuns.id, String(job.payload.runId)), eq(productAgentRuns.accountId, job.accountId)));
    if (run?.status === "queued" || run?.status === "running") {
      await schedule(db, {
        accountId: job.accountId,
        kind: "product.impact.complete",
        payload: job.payload,
        delayMs: 60_000,
      });
      return;
    }
    const [suggestion] = await db
      .select()
      .from(productSuggestions)
      .where(eq(productSuggestions.id, check.suggestionId));
    if (!suggestion) return;
    const [agent] = await db.select().from(productAgents).where(eq(productAgents.id, suggestion.agentId));
    if (!agent) return;
    const [memory] = await db
      .select()
      .from(productAgentMemory)
      .where(and(eq(productAgentMemory.agentId, agent.id), eq(productAgentMemory.key, `run:${run?.id}`)));
    const coverage = memory?.value as { fingerprints?: string[]; complete?: boolean } | undefined;
    const fingerprints = coverage?.fingerprints;
    const verdict =
      run?.status === "succeeded" && coverage?.complete && fingerprints
        ? fingerprints.includes(suggestion.fingerprint)
          ? "still happening"
          : "fixed"
        : "unclear";
    await db.update(productImpactChecks).set({ verdict }).where(eq(productImpactChecks.id, check.id));
    await appendTaskEvent(
      db,
      { accountId: job.accountId, userId: agent.serviceUserId },
      check.projectId,
      check.taskId,
      "suggestion-impact",
      { suggestionId: suggestion.id, verdict },
    );
  },
  "product.unsnooze": async (db, job) => {
    await db
      .update(productSuggestions)
      .set({ status: "new", snoozedUntil: null, revision: Number(job.payload.revision) + 1, updatedAt: new Date() })
      .where(
        and(
          eq(productSuggestions.id, String(job.payload.suggestionId)),
          eq(productSuggestions.accountId, job.accountId),
          eq(productSuggestions.status, "snoozed"),
          eq(productSuggestions.revision, Number(job.payload.revision)),
        ),
      );
  },
  "product.merged": async (db, job) => {
    const [share] = await db
      .select()
      .from(schema.sharedChanges)
      .where(
        and(
          eq(schema.sharedChanges.id, String(job.payload.shareId)),
          eq(schema.sharedChanges.accountId, job.accountId),
          eq(schema.sharedChanges.status, "merged"),
        ),
      );
    if (!share) return;
    const suggestions = await db
      .select()
      .from(productSuggestions)
      .where(
        and(
          eq(productSuggestions.accountId, job.accountId),
          eq(productSuggestions.taskId, share.taskId),
          eq(productSuggestions.status, "accepted"),
        ),
      );
    for (const suggestion of suggestions) {
      const scheduledFor = new Date(Date.now() + (liveMode() ? 7 * DAY : 1000));
      const [check] = await db
        .insert(productImpactChecks)
        .values({
          accountId: job.accountId,
          projectId: share.projectId,
          suggestionId: suggestion.id,
          taskId: share.taskId,
          shareId: share.id,
          scheduledFor,
        })
        .onConflictDoNothing()
        .returning();
      if (check)
        await schedule(db, {
          accountId: job.accountId,
          kind: "product.impact",
          payload: { checkId: check.id },
          runAt: scheduledFor,
        });
    }
  },
  "product.impact": async (db, job) => {
    const [check] = await db
      .select()
      .from(productImpactChecks)
      .where(
        and(eq(productImpactChecks.id, String(job.payload.checkId)), eq(productImpactChecks.accountId, job.accountId)),
      )
      .for("update");
    if (!check || check.verdict) return;
    const [suggestion] = await db
      .select()
      .from(productSuggestions)
      .where(eq(productSuggestions.id, check.suggestionId));
    if (!suggestion) return;
    const [agent] = await db
      .select()
      .from(productAgents)
      .where(and(eq(productAgents.id, suggestion.agentId), eq(productAgents.accountId, job.accountId)))
      .for("update");
    if (!agent) return;
    let verdict: "fixed" | "still happening" | "unclear" = "unclear";
    const [snapshot] = await db
      .select()
      .from(productAgentMemory)
      .where(
        and(eq(productAgentMemory.agentId, agent.id), eq(productAgentMemory.key, `check:${suggestion.fingerprint}`)),
      );
    const original = productAgentSettings.safeParse(snapshot?.value);
    if (!agent.deletedAt && agent.status !== "paused" && original.success) {
      const settings = {
        ...agent.settings,
        journeys: original.data.journeys,
        personas: original.data.personas,
        competitorUrls: original.data.competitorUrls,
        marketTopics: original.data.marketTopics,
      };
      const run = await reserveRun(db, agent, check.scheduledFor, false, settings);
      if (run.status === "queued") {
        if (liveMode()) {
          await schedule(db, {
            accountId: job.accountId,
            kind: "product.impact.complete",
            payload: { checkId: check.id, runId: run.id },
            delayMs: 1000,
          });
          return;
        }
        await executeProductRun(db, { accountId: job.accountId, payload: { runId: run.id } });
        const [finished] = await db.select().from(productAgentRuns).where(eq(productAgentRuns.id, run.id));
        const memory = await db
          .select()
          .from(productAgentMemory)
          .where(and(eq(productAgentMemory.agentId, agent.id), eq(productAgentMemory.key, `run:${run.id}`)));
        const checked = memory[0]?.value as { fingerprints?: string[]; complete?: boolean } | undefined;
        if (finished?.status === "succeeded" && checked?.complete && checked.fingerprints)
          verdict = checked.fingerprints.includes(suggestion.fingerprint) ? "still happening" : "fixed";
      }
    }
    await db.update(productImpactChecks).set({ verdict }).where(eq(productImpactChecks.id, check.id));
    await appendTaskEvent(
      db,
      { accountId: job.accountId, userId: agent.serviceUserId },
      check.projectId,
      check.taskId,
      "suggestion-impact",
      { suggestionId: suggestion.id, verdict },
    );
  },
};

// Live work claims its reservation durably before any paid request. Expired leases hold
// their unused reservation for reconciliation and never replay an ambiguous model call.
export async function recoverProductRuns(db: Executor, now = new Date()) {
  await db
    .update(productAgentRuns)
    .set({ status: "uncertain", summary: "Run interrupted. Reservation held for reconciliation.", completedAt: now })
    .where(and(eq(productAgentRuns.status, "running"), lte(productAgentRuns.leaseExpiresAt, now)));
  await db
    .update(schema.deskImprovements)
    .set({ status: "failed" })
    .where(
      and(
        eq(schema.deskImprovements.status, "queued"),
        sql`exists (select 1 from ${productAgentRuns} where ${productAgentRuns.id} = ${schema.deskImprovements.analysisRunId} and ${productAgentRuns.status} in ('failed', 'stopped', 'uncertain'))`,
      ),
    );
}
export async function runLiveProductWork(db: Db) {
  await recoverProductRuns(db);
  const run = await db.transaction(async (tx) => {
    const [queued] = await tx
      .select()
      .from(productAgentRuns)
      .where(eq(productAgentRuns.status, "queued"))
      .orderBy(asc(productAgentRuns.scheduledFor))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!queued) return null;
    await tx
      .update(productAgentRuns)
      .set({ status: "running", leaseExpiresAt: new Date(Date.now() + 2 * 3600_000) })
      .where(eq(productAgentRuns.id, queued.id));
    return queued;
  });
  if (run) await executeProductRun(db, { accountId: run.accountId, payload: { runId: run.id } }, true);
}
export function startProductWorker(db: Db, intervalMs = 1000) {
  if (!liveMode()) return () => {};
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await runLiveProductWork(db);
    } finally {
      running = false;
    }
  }, intervalMs);
  return () => clearInterval(timer);
}

export async function reconcileProductSchedules(db: Executor) {
  const agents = await db.select().from(productAgents).where(isNull(productAgents.deletedAt));
  for (const agent of agents) {
    if (agent.status === "paused" || !agent.nextRunAt) continue;
    const [pending] = await db
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(
        and(
          eq(schema.jobs.accountId, agent.accountId),
          eq(schema.jobs.kind, "product.tick"),
          eq(schema.jobs.status, "pending"),
          sql`${schema.jobs.payload}->>'agentId' = ${agent.id}`,
          sql`${schema.jobs.payload}->>'scheduledFor' = ${agent.nextRunAt.toISOString()}`,
        ),
      )
      .limit(1);
    if (!pending)
      await schedule(db, {
        accountId: agent.accountId,
        kind: "product.tick",
        payload: { agentId: agent.id, scheduledFor: agent.nextRunAt.toISOString() },
        runAt: agent.nextRunAt,
      });
  }
}
