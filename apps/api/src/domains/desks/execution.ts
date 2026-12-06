import { telemetryStage, telemetryTool, withTelemetryScope } from "../../telemetry.ts";
import { traceDeskRun } from "./telemetry.ts";
import { insertTask } from "@veltic/board";
import { withGatewayKey } from "@veltic/gateway";
import { internalModelKey } from "../../internal-model-key.ts";
import {
  budgetDollars,
  can,
  effectiveProjectIds,
  monthlyBudgetRoom,
  organizationMember,
  schema,
  type Executor,
} from "@veltic/db";
import {
  modelAllowed,
  modelPolicy,
  OPEN_POLICY,
  productFinding,
  type DeskBrief,
  type DeskBriefItem,
  type DeskDefinition,
  type DeskInput,
  type ProductFinding,
} from "@veltic/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { enqueueDeskDeliveries } from "../desk-delivery.ts";
import {
  ChargedRunError,
  publishedRepositories,
  runProductAgent,
  type ProductRunResult,
  type ProductShot,
} from "../product/runners.ts";
import { runResearchDesk } from "../product/research.ts";
import { explainSecurityFindings } from "../product/security-explanation.ts";
import { runSecurityDesk } from "../product/security.ts";
import { applyThrottle, remember, scorecard } from "../product/store.ts";
import { authorizeDesk, type DeskRow } from "./access.ts";
import type { RunRow } from "./briefs.ts";
import { DESK_MEMORY_ALLOWANCE_USD, deskModelScope, deskSpendScope } from "./spend.ts";
import {
  cosine,
  deskMemories,
  matchMemory,
  memoryProductKey,
  noteMemorySeen,
  MEMORY_SIMILARITY,
  prepareMemoryFindings,
  recallDeskMemory,
  storeFindingMemory,
} from "./memory.ts";
export type CoveredProduct = { projectId?: string; name: string; url?: string; notes?: string };
export async function coveredProducts(
  db: Executor,
  agent: DeskRow,
  definition: DeskDefinition,
): Promise<CoveredProduct[]> {
  const projects = await db.select().from(schema.projects).where(eq(schema.projects.accountId, agent.accountId));
  const ownerProjects =
    agent.scope === "personal" && agent.ownerUserId
      ? new Set(await effectiveProjectIds(db, { accountId: agent.accountId, userId: agent.ownerUserId }))
      : null;
  const ids = new Set(agent.scope === "project" ? [agent.projectId] : definition.coverage.projectIds);
  return [
    ...projects
      .filter(
        (p) =>
          !(p.settings as { deletion?: unknown }).deletion &&
          ((agent.scope !== "project" && definition.coverage.allProjects) || ids.has(p.id)) &&
          (!ownerProjects || ownerProjects.has(p.id)),
      )
      .map((p) => ({ projectId: p.id, name: p.name })),
    ...definition.coverage.externalProducts.map((p) => ({ ...p })),
  ];
}
export function findingDestination(definition: DeskDefinition, finding: ProductFinding, product: CoveredProduct) {
  if (!product.projectId || definition.tools.includes("private_activity")) return "brief" as const;
  const rule = definition.routing.rules.find(
    (r) =>
      (!r.when.engine || r.when.engine === definition.engine) &&
      (!r.when.severityAtLeast || finding.severity <= r.when.severityAtLeast),
  );
  return rule?.to ?? definition.routing.to;
}
function findingChangeReason(previous: string | undefined, finding: ProductFinding) {
  if (!previous) return;
  let before: { severity?: string; proposedChange?: string };
  try {
    const parsed: unknown = JSON.parse(previous);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "finding changed";
    before = parsed as typeof before;
  } catch {
    return "finding changed";
  }
  if (before.severity && finding.severity < before.severity) return "severity raised";
  if (before.proposedChange !== finding.proposedChange)
    return finding.security?.fixedVersions?.length ? "fix now available" : "proposed fix changed";
  if (before.severity !== finding.severity) return "severity changed";
}
export async function routeDeskFindings(
  db: Executor,
  agent: DeskRow,
  run: RunRow,
  definition: DeskDefinition,
  product: CoveredProduct,
  findings: ProductFinding[],
  options: { manual?: boolean; changeReason?: string } = {},
): Promise<DeskBriefItem[]> {
  const items: DeskBriefItem[] = [];
  for (const raw of findings) {
    const finding = productFinding.parse(raw),
      destination = run.draft ? "brief" : findingDestination(definition, finding, product);
    const key = `product:${product.projectId ?? product.url ?? product.name}:finding:${finding.fingerprint}`;
    const [memory] = await db
      .select()
      .from(schema.productAgentMemory)
      .where(and(eq(schema.productAgentMemory.agentId, agent.id), eq(schema.productAgentMemory.key, key)));
    const state = JSON.stringify({ severity: finding.severity, proposedChange: finding.proposedChange });
    const before = memory?.value as { state?: string } | undefined;
    const change = options.manual
      ? "new"
      : options.changeReason
        ? "updated"
        : before?.state === state
          ? "repeated"
          : before
            ? "updated"
            : "new";
    const item: DeskBriefItem = { id: randomUUID(), finding, product, destination, change };
    if (change === "updated")
      item.changeReason = options.changeReason ?? findingChangeReason(before?.state, finding) ?? "finding changed";
    if (!run.draft && change === "repeated" && product.projectId) {
      const [existing] = await db
        .select()
        .from(schema.productSuggestions)
        .where(
          and(
            eq(schema.productSuggestions.accountId, agent.accountId),
            eq(schema.productSuggestions.projectId, product.projectId),
            eq(schema.productSuggestions.fingerprint, finding.fingerprint),
          ),
        );
      if (existing) {
        item.suggestionId = existing.id;
        if (existing.taskId) {
          item.taskId = existing.taskId;
          item.destination = "tasks";
        }
      }
    }
    if (!run.draft && change !== "repeated" && destination !== "brief" && product.projectId) {
      let [suggestion] = await db
        .select()
        .from(schema.productSuggestions)
        .where(
          and(
            eq(schema.productSuggestions.accountId, agent.accountId),
            eq(schema.productSuggestions.projectId, product.projectId),
            eq(schema.productSuggestions.fingerprint, finding.fingerprint),
          ),
        )
        .for("update");
      const tasks = await db
        .select()
        .from(schema.tasks)
        .where(and(eq(schema.tasks.accountId, agent.accountId), eq(schema.tasks.projectId, product.projectId)));
      const existingTask = tasks.find(
        (t) =>
          (t.extras as Record<string, unknown>).suggestionFingerprint === finding.fingerprint ||
          t.title.toLowerCase() === finding.title.toLowerCase(),
      );
      if (existingTask && !suggestion) {
        item.taskId = existingTask.id;
        item.destination = "tasks";
        item.change = "repeated";
        delete item.changeReason;
      } else {
        const values = {
          ...productFinding.omit({ security: true }).parse(finding),
          checkDate: finding.checkDate ? new Date(finding.checkDate) : new Date(Date.now() + 7 * 86400_000),
        };
        if (suggestion) {
          const existingEvidence = suggestion.evidence;
          const novelEvidence = finding.evidence.filter(
            (e) => !existingEvidence.some((old) => JSON.stringify(old) === JSON.stringify(e)),
          );
          const securityUpdate =
            definition.engine === "security" &&
            (suggestion.severity !== finding.severity || suggestion.proposedChange !== finding.proposedChange);
          const suppressed =
            !options.manual &&
            !options.changeReason &&
            !securityUpdate &&
            ((suggestion.status === "rejected" && suggestion.rejectReason && novelEvidence.length < 2) ||
              (suggestion.status === "snoozed" && suggestion.snoozedUntil && suggestion.snoozedUntil > new Date()) ||
              (suggestion.status !== "new" && !novelEvidence.length));
          if (suppressed) {
            item.change = "repeated";
            item.destination = "brief";
            delete item.changeReason;
          } else {
            const changeReason =
              options.changeReason ??
              findingChangeReason(
                JSON.stringify({ severity: suggestion.severity, proposedChange: suggestion.proposedChange }),
                finding,
              ) ??
              "new evidence";
            [suggestion] = await db
              .update(schema.productSuggestions)
              .set({
                ...values,
                evidence: [...suggestion.evidence, ...novelEvidence].slice(-30),
                ...(suggestion.status !== "accepted" ? { status: "new" as const, snoozedUntil: null } : {}),
                revision: suggestion.revision + 1,
                updatedAt: new Date(),
              })
              .where(eq(schema.productSuggestions.id, suggestion.id))
              .returning();
            item.change = "updated";
            item.changeReason = changeReason;
          }
        } else {
          [suggestion] = await db
            .insert(schema.productSuggestions)
            .values({ ...values, accountId: agent.accountId, projectId: product.projectId, agentId: agent.id })
            .returning();
        }
        if (suggestion && item.change !== "repeated") {
          item.suggestionId = suggestion.id;
          await remember(db, agent, `check:${finding.fingerprint}`, definition.settings);
          if (destination === "tasks") {
            let taskId = suggestion.taskId ?? existingTask?.id;
            if (!taskId) {
              const task = await insertTask(
                db,
                { accountId: agent.accountId, userId: agent.serviceUserId },
                product.projectId,
                {
                  title: finding.title,
                  description:
                    `${finding.problem}\n\nProposed change: ${finding.proposedChange}\n\nFrom ${agent.name}: /desks/${agent.id}/briefs/${run.id}\n\n${finding.evidence.map((e) => `${e.note}${e.url ? ` (${e.url})` : ""}`).join("\n")}`.slice(
                      0,
                      5000,
                    ),
                  repos: [],
                  status: "todo",
                },
              );
              taskId = task.id;
              await db
                .update(schema.tasks)
                .set({
                  extras: {
                    suggestionId: suggestion.id,
                    suggestionFingerprint: finding.fingerprint,
                    deskId: agent.id,
                    deskRunId: run.id,
                    deskName: agent.name,
                    severity: finding.severity,
                  },
                })
                .where(eq(schema.tasks.id, task.id));
            }
            await db
              .update(schema.productSuggestions)
              .set({ status: "accepted", taskId, revision: suggestion.revision + 1 })
              .where(eq(schema.productSuggestions.id, suggestion.id));
            item.taskId = taskId;
          }
        }
      }
    }
    if (!run.draft) await remember(db, agent, key, { state, product, fingerprint: finding.fingerprint });
    if (!run.draft && options.manual)
      await db
        .update(schema.deskMemory)
        .set({
          suggestionId: item.suggestionId ?? null,
          taskId: item.taskId ?? null,
        })
        .where(
          and(
            eq(schema.deskMemory.accountId, agent.accountId),
            eq(schema.deskMemory.deskId, agent.id),
            eq(schema.deskMemory.productKey, memoryProductKey(product)),
            eq(schema.deskMemory.fingerprint, finding.fingerprint),
          ),
        );
    items.push(item);
  }
  return items;
}
async function deliver(db: Executor, agent: DeskRow, run: RunRow, definition: DeskDefinition, items: DeskBriefItem[]) {
  if (run.draft) return;
  const users =
    agent.scope === "personal"
      ? [agent.ownerUserId!]
      : (
          await db
            .select({ id: schema.accountMembers.userId })
            .from(schema.accountMembers)
            .where(eq(schema.accountMembers.accountId, agent.accountId))
        ).map((u) => u.id);
  for (const userId of users) {
    const member = await organizationMember(db, { accountId: agent.accountId, userId });
    if (!member || (agent.scope === "organization" && member.guest)) continue;
    const visible: import("../desk-delivery/outbox.ts").EnqueueDeskDeliveries["items"] = [];
    for (const item of items) {
      if (item.change === "repeated") continue;
      if (
        item.product.projectId &&
        !(await can(db, { accountId: agent.accountId, userId }, "project.read", { projectId: item.product.projectId }))
      )
        continue;
      visible.push({
        id: item.id,
        projectId: item.product.projectId,
        product: item.product.name,
        title: item.finding.title,
        severity: item.finding.severity,
        link: `/desks/${agent.id}/briefs/${run.id}`,
      });
    }
    if (visible.length || definition.engine === "digest")
      visible.push({
        id: `brief:${run.id}`,
        kind: "brief",
        projectId: agent.projectId ?? undefined,
        product: "",
        title: "Your Morning brief is ready",
        severity: "p2",
        link: `/desks/${agent.id}/briefs/${run.id}`,
      });
    await enqueueDeskDeliveries(db, {
      accountId: agent.accountId,
      deskId: agent.id,
      runId: run.id,
      deskName: agent.name,
      ownerUserIds: [userId],
      rules: definition.delivery,
      items: visible,
    });
  }
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export async function recordLegacyBrief(
  db: Executor,
  agent: DeskRow,
  run: RunRow,
  result: ProductRunResult,
  findings: ProductFinding[],
) {
  if (!agent.projectId) return;
  const [project] = await db.select().from(schema.projects).where(eq(schema.projects.id, agent.projectId));
  const [version] = run.versionId
    ? await db.select().from(schema.deskVersions).where(eq(schema.deskVersions.id, run.versionId))
    : [];
  const inputs =
    result.inputs ??
    (run.inputs.length
      ? run.inputs
      : [
          {
            kind: "legacy_snapshot",
            key: run.id,
            data: {
              settings: run.settings,
              checkedFingerprints: result.checkedFingerprints ?? [],
              replayComplete: false,
              note: "Historical walkthrough instrumentation stores settings, revision hashes and observations; browser response replay is unavailable.",
            },
            projectId: agent.projectId,
          },
        ]);
  const suggestions = await db
    .select()
    .from(schema.productSuggestions)
    .where(
      and(eq(schema.productSuggestions.agentId, agent.id), eq(schema.productSuggestions.projectId, agent.projectId)),
    );
  const items = findings.map((finding): DeskBriefItem => ({
    id: randomUUID(),
    finding,
    product: { projectId: agent.projectId!, name: project?.name ?? "Project" },
    destination: "suggestions",
    ...(suggestions.find((s) => s.fingerprint === finding.fingerprint)
      ? { suggestionId: suggestions.find((s) => s.fingerprint === finding.fingerprint)!.id }
      : {}),
    change: "new",
  }));
  const brief: DeskBrief = {
    runId: run.id,
    deskId: agent.id,
    deskName: agent.name,
    versionId: run.versionId,
    draft: false,
    label: "Brief",
    headline: findings.length ? `${findings.length} verified findings.` : "Nothing new.",
    items,
    omitted: 0,
    checked: [
      {
        projectId: agent.projectId,
        product: project?.name ?? "Project",
        summary: result.summary,
        sourcesCount: inputs.length,
      },
    ],
    costUsd: result.costUsd,
    sourcesCount: inputs.length,
    createdAt: new Date().toISOString(),
  };
  await db.update(schema.productAgentRuns).set({ brief, inputs }).where(eq(schema.productAgentRuns.id, run.id));
  if (version) await deliver(db, agent, run, version.definition, items);
}
async function privateDigest(db: Executor, agent: DeskRow, run: RunRow) {
  if (agent.scope !== "personal" || !agent.ownerUserId) throw new Error("Private activity requires a personal owner.");
  const since = new Date(run.scheduledFor.getTime() - 86400_000);
  const allowed = await effectiveProjectIds(db, { accountId: agent.accountId, userId: agent.ownerUserId });
  const rows = allowed.length
    ? await db
        .select()
        .from(schema.agentWorkspaces)
        .where(
          and(
            eq(schema.agentWorkspaces.accountId, agent.accountId),
            eq(schema.agentWorkspaces.ownerUserId, agent.ownerUserId),
            inArray(schema.agentWorkspaces.projectId, allowed),
            sql`coalesce(${schema.agentWorkspaces.body}->>'projectDeletion', 'false') <> 'true'`,
          ),
        )
    : [];
  const spend = await db
    .select()
    .from(schema.memberSpend)
    .where(
      and(eq(schema.memberSpend.accountId, agent.accountId), eq(schema.memberSpend.ownerUserId, agent.ownerUserId)),
    );
  const activity = rows
    .map((w) => ({
      id: w.id,
      projectId: w.projectId,
      name: w.name,
      status: w.status,
      updatedAt: w.updatedAt.toISOString(),
      spendUsd: spend.filter((s) => s.workspaceId === w.id && s.createdAt >= since).reduce((n, s) => n + s.amount, 0),
    }))
    .filter((w) => new Date(w.updatedAt) >= since || w.status === "waiting" || w.spendUsd > 0);
  return {
    findings: [] as ProductFinding[],
    costUsd: 0,
    inputs: [
      { kind: "private_activity", key: agent.ownerUserId, data: { since: since.toISOString(), activities: activity } },
    ],
    summary: `${activity.length} of your agents active or waiting since yesterday; ${activity.filter((w) => w.status === "waiting").length} waiting. Spend $${activity.reduce((n, w) => n + w.spendUsd, 0).toFixed(2)}.`,
  };
}
export async function executeDeskRun(db: Executor, agent: DeskRow, run: RunRow, definition: DeskDefinition) {
  const key =
    process.env.MODEL_MODE === "live"
      ? await internalModelKey(db, {
          accountId: agent.accountId,
          ownerUserId: agent.scope === "personal" ? (agent.ownerUserId ?? undefined) : undefined,
        })
      : undefined;
  return withGatewayKey(key, () => traceDeskRun(db, agent, run, () => executeDeskRunCore(db, agent, run, definition)));
}

async function executeDeskRunCore(db: Executor, agent: DeskRow, run: RunRow, definition: DeskDefinition) {
  const inputs: DeskInput[] = [...run.inputs];
  let costUsd = run.costUsd;
  let stageBase = costUsd;
  let persisting = Promise.resolve();
  const persistInput = async (input: DeskInput) => {
    if (input.kind === "fetched_page" && input.data && typeof input.data === "object" && !Array.isArray(input.data))
      input = { ...input, data: { ...input.data, fetchedAt: new Date().toISOString() } };
    if (
      inputs.some(
        (i) =>
          i.kind === input.kind &&
          i.key === input.key &&
          i.product === input.product &&
          i.projectId === input.projectId,
      )
    )
      return;
    if (Buffer.byteLength(JSON.stringify(inputs)) + Buffer.byteLength(JSON.stringify(input)) > 5_000_000)
      throw new Error("Run inputs reached the 5 MB storage cap.");
    inputs.push(input);
    const snapshot = [...inputs];
    persisting = persisting.then(async () => {
      await db.update(schema.productAgentRuns).set({ inputs: snapshot }).where(eq(schema.productAgentRuns.id, run.id));
    });
    await persisting;
  };
  try {
    if (run.draft) await authorizeDesk({ db, accountId: agent.accountId, userId: run.draft }, agent, true);
    if (agent.scope === "personal") {
      const member = await organizationMember(db, { accountId: agent.accountId, userId: agent.ownerUserId! });
      if (!member || member.guest || member.role === "viewer")
        throw new Error("Personal desk owner is no longer allowed to run desks.");
    }
    const [account] = await db.select().from(schema.accounts).where(eq(schema.accounts.id, agent.accountId));
    const policy = modelPolicy.safeParse((account?.settings as Record<string, unknown> | undefined)?.models);
    if (!modelAllowed("veltic", definition.model, policy.success ? policy.data : OPEN_POLICY))
      throw new Error("Model blocked by organization policy.");
    const budget = await db.transaction(async (allocation) => {
      const monthly = await monthlyBudgetRoom(allocation, { ...agent, productRunId: run.id });
      const card = await scorecard(allocation, agent);
      const own = Math.max(
        0,
        agent.settings.monthlyCap -
          card.monthlySpentUsd -
          Math.max(0, card.monthlyReservedUsd - Math.max(0, run.reservedUsd - run.costUsd)),
      );
      const amount = budgetDollars(
        Math.min(run.reservedUsd, monthly.remaining, own, definition.settings.perRun, agent.settings.perRun),
      );
      await allocation
        .update(schema.productAgentRuns)
        .set({ reservedUsd: amount })
        .where(eq(schema.productAgentRuns.id, run.id));
      return amount;
    });
    if (budget <= 0) {
      await db
        .update(schema.productAgentRuns)
        .set({ status: "stopped", reservedUsd: 0, summary: "Stopped at limit", completedAt: new Date() })
        .where(eq(schema.productAgentRuns.id, run.id));
      return;
    }
    run = { ...run, reservedUsd: budget };
    await db
      .update(schema.productAgentRuns)
      .set({ status: "running", reservedUsd: budget })
      .where(eq(schema.productAgentRuns.id, run.id));
    const scope = deskSpendScope(db, agent, run, (total) => {
      costUsd = total;
    });
    const memoryAllowance = process.env.MODEL_MODE === "live" ? DESK_MEMORY_ALLOWANCE_USD : 0;
    const modelScope = deskModelScope(scope, memoryAllowance);
    const cheapSeen = new Set<string>();
    const memories = await db
      .select()
      .from(schema.productAgentMemory)
      .where(
        and(eq(schema.productAgentMemory.agentId, agent.id), eq(schema.productAgentMemory.accountId, agent.accountId)),
      );
    const products = await coveredProducts(db, agent, definition);
    if (definition.engine === "digest") products.splice(0, products.length, { name: "Your agents" });
    const checked: DeskBrief["checked"] = [];
    const collected: Array<{ product: CoveredProduct; finding: ProductFinding }> = [];
    const memoryUpdates: Array<{ key: string; value: unknown }> = [];
    const checkedFingerprints = new Set<string>();
    let checkComplete = products.length > 0;
    let pauseReason: string | undefined;
    for (const product of products) {
      const productKey = product.projectId ?? product.url ?? product.name;
      const prefix = `product:${productKey}:source:`;
      const memory = Object.fromEntries(
        memories.filter((m) => m.key.startsWith(prefix)).map((m) => [m.key.slice(prefix.length), m.value]),
      );
      const repositories =
        product.projectId && definition.tools.includes("code_read")
          ? await telemetryStage("fetch", () =>
              telemetryTool("code_read", () =>
                publishedRepositories({ db, accountId: agent.accountId, projectId: product.projectId! }),
              ),
            )
          : [];
      for (const repo of repositories)
        await persistInput({
          kind: "published_revision",
          key: repo.id,
          projectId: product.projectId,
          product: product.name,
          data: {
            sha: repo.sha,
            files: Object.entries(repo.files).map(([path, text]) => ({ path, sha256: hash(text) })),
          },
        });
      const tasks =
        product.projectId && definition.tools.includes("board_read")
          ? await db
              .select()
              .from(schema.tasks)
              .where(and(eq(schema.tasks.accountId, agent.accountId), eq(schema.tasks.projectId, product.projectId)))
          : [];
      const suggestions =
        product.projectId && definition.tools.includes("board_read")
          ? await db
              .select()
              .from(schema.productSuggestions)
              .where(
                and(
                  eq(schema.productSuggestions.accountId, agent.accountId),
                  eq(schema.productSuggestions.projectId, product.projectId),
                ),
              )
          : [];
      const alreadyReported =
        definition.engine === "digest"
          ? ""
          : await recallDeskMemory(db, agent, product, definition.instructions, scope);
      const productMemories = await deskMemories(db, agent, product);
      const knownFindings = productMemories.map(({ fingerprint, title, severity }) => ({
        fingerprint,
        title,
        severity,
      }));
      const resolvedFindings = new Map<string, ProductFinding>();
      const onKnownFinding = (finding: ProductFinding) => {
        const normal = (s: string) =>
          s
            .toLowerCase()
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .trim();
        for (const m of productMemories) {
          if (m.fingerprint !== finding.fingerprint && normal(m.title) !== normal(finding.title)) continue;
          if (m.kind === "resolved") resolvedFindings.set(finding.fingerprint, finding);
          else cheapSeen.add(m.id);
        }
      };
      const beforeCost = costUsd;
      stageBase = beforeCost;
      const onSpend = async (amount: number) => {
        if (!Number.isFinite(amount) || amount < 0 || amount + beforeCost > budget + 1e-9)
          throw new Error("Runner exceeded its reservation.");
        await scope.settle(beforeCost + amount);
      };
      const withinProduct = <T>(work: () => Promise<T>) =>
        withTelemetryScope(
          {
            accountId: agent.accountId,
            projectId: product.projectId,
            deskId: agent.id,
            runId: run.id,
            deskScope: agent.scope,
          },
          () => telemetryStage("judge", work),
        );
      let result: {
        findings: ProductFinding[];
        checkedFingerprints?: string[];
        checkComplete?: boolean;
        settings?: import("@veltic/shared").ProductAgentSettings;
        shots?: ProductShot[];
        inputs?: DeskInput[];
        memory?: Array<{ key: string; value: unknown }>;
        summary: string;
        costUsd: number;
        pauseReason?: string;
      };
      if (definition.engine === "security" && product.projectId)
        result = await withinProduct(() =>
          runSecurityDesk({
            projectId: product.projectId!,
            repositories,
            previous: memory,
            live: process.env.MODEL_MODE === "live",
            now: run.scheduledFor,
            onInput: (i) => persistInput({ ...i, projectId: product.projectId, product: product.name }),
          }),
        );
      else if (definition.engine === "digest") result = await privateDigest(db, agent, run);
      else if (definition.engine === "walkthrough" && product.projectId)
        result = await withinProduct(() =>
          runProductAgent({
            db,
            accountId: agent.accountId,
            projectId: product.projectId!,
            serviceUserId: agent.serviceUserId,
            agentId: agent.id,
            runId: run.id,
            kind: "walkthrough",
            settings: definition.settings,
            budgetUsd: Math.max(0, budget - costUsd - memoryAllowance),
            memory,
            scope: modelScope,
            alreadyReported,
            knownFindings,
            onKnownFinding,
            onSpend,
            onInput: (i) => persistInput({ ...i, projectId: product.projectId, product: product.name }),
          }),
        );
      else if (definition.engine === "research")
        result = await withinProduct(() =>
          runResearchDesk({
            accountId: agent.accountId,
            projectId: product.projectId,
            product,
            instructions: definition.instructions,
            template: definition.template,
            tools: definition.tools,
            sources: definition.sources,
            model: definition.model,
            budgetUsd: Math.max(0, budget - costUsd - memoryAllowance),
            repositories,
            board: [
              ...tasks.map((t) => ({
                id: t.id,
                title: t.title,
                fingerprint:
                  typeof (t.extras as Record<string, unknown>).suggestionFingerprint === "string"
                    ? (t.extras as Record<string, string>).suggestionFingerprint
                    : undefined,
              })),
              ...suggestions.map((s) => ({ id: s.id, title: s.title, fingerprint: s.fingerprint })),
            ],
            memory,
            scope: modelScope,
            alreadyReported,
            knownFindings,
            onKnownFinding,
            onSpend,
            onInput: (i) => persistInput({ ...i, projectId: product.projectId, product: product.name }),
          }),
        );
      else
        result = {
          findings: [],
          costUsd: 0,
          inputs: [],
          summary: "Security checks require a covered published repository.",
        };
      if (definition.engine === "security")
        await persistInput({
          kind: "security_findings",
          key: productKey,
          projectId: product.projectId,
          product: product.name,
          data: result.findings,
        });
      if (definition.engine === "security" && result.findings.length) {
        // Persist deterministic inputs before the optional paid explanation call.
        for (const input of result.inputs ?? [])
          await persistInput({ ...input, projectId: product.projectId, product: product.name });
        const explanation = await withinProduct(() =>
          explainSecurityFindings({
            findings: result.findings,
            instructions: definition.instructions,
            model: definition.model,
            budgetUsd: Math.max(0, budget - costUsd - memoryAllowance),
            scope: modelScope,
            alreadyReported,
            onSpend,
            onInput: (i) => persistInput({ ...i, projectId: product.projectId, product: product.name }),
          }),
        );
        result = {
          ...result,
          findings: explanation.findings,
          costUsd: explanation.costUsd,
          inputs: [...(result.inputs ?? []), ...explanation.inputs],
        };
      }
      if (resolvedFindings.size)
        result = {
          ...result,
          findings: [...result.findings, ...resolvedFindings.values()],
          summary: `${result.summary} ${resolvedFindings.size} verified finding${resolvedFindings.size === 1 ? "" : "s"} observed again after resolution.`,
        };
      await onSpend(result.costUsd);
      if (product.projectId)
        for (const shot of result.shots ?? [])
          await db
            .insert(schema.productShots)
            .values({ ...shot, accountId: agent.accountId, projectId: product.projectId, runId: run.id })
            .onConflictDoNothing();
      for (const input of result.inputs ?? [])
        await persistInput({ ...input, projectId: product.projectId, product: product.name });
      if (!run.draft)
        for (const m of result.memory ?? []) memoryUpdates.push({ key: `${prefix}${m.key}`, value: m.value });
      pauseReason ??= result.pauseReason;
      checked.push({
        projectId: product.projectId,
        product: product.name,
        summary: result.summary,
        sourcesCount: (result.inputs ?? []).filter((i) =>
          ["page", "fetched_page", "advisory", "osv_advisory"].includes(i.kind),
        ).length,
      });
      const [pending] = await db
        .select()
        .from(schema.productAgentMemory)
        .where(
          and(
            eq(schema.productAgentMemory.agentId, agent.id),
            eq(schema.productAgentMemory.key, `product:${productKey}:pending`),
          ),
        );
      const backlog = Array.isArray(pending?.value)
        ? pending.value.flatMap((f) => {
            const parsed = productFinding.safeParse(f);
            return parsed.success ? [parsed.data] : [];
          })
        : [];
      const securityState = result.memory?.find((m) => m.key === `security:${product.projectId}:state`)?.value as
        { activeFingerprints?: string[] } | undefined;
      if (definition.engine === "security" && securityState?.activeFingerprints)
        for (const fingerprint of securityState.activeFingerprints) checkedFingerprints.add(fingerprint);
      else if (definition.engine === "walkthrough" && result.checkComplete)
        for (const fingerprint of result.checkedFingerprints ?? []) checkedFingerprints.add(fingerprint);
      else checkComplete = false;
      const activeBacklog =
        definition.engine === "security" && securityState?.activeFingerprints
          ? backlog.filter((f) => securityState.activeFingerprints!.includes(f.fingerprint))
          : backlog;
      const current = new Map([...activeBacklog, ...result.findings].map((finding) => [finding.fingerprint, finding]));
      collected.push(...[...current.values()].map((finding) => ({ product, finding })));
    }
    const prepared = await prepareMemoryFindings(db, agent, collected, scope);
    await telemetryStage("routing", () =>
      db.transaction(async (finalize) => {
        await finalize.select().from(schema.productAgents).where(eq(schema.productAgents.id, agent.id)).for("update");
        await finalize
          .select()
          .from(schema.productAgentRuns)
          .where(eq(schema.productAgentRuns.id, run.id))
          .for("update");
        for (const m of memoryUpdates) await remember(finalize, agent, m.key, m.value);
        if (!run.draft)
          await remember(finalize, agent, `run:${run.id}`, {
            fingerprints: [...checkedFingerprints],
            complete: checkComplete,
            suggestionFingerprints: collected.map((e) => e.finding.fingerprint),
          });
        const sorted = prepared.sort(
          (a, b) =>
            a.finding.severity.localeCompare(b.finding.severity) || a.finding.title.localeCompare(b.finding.title),
        );
        const fresh: typeof sorted = [];
        const prior = await deskMemories(finalize, agent);
        if (!run.draft) for (const m of prior.filter((row) => cheapSeen.has(row.id))) await noteMemorySeen(finalize, m);
        const matches = new Map<string, (typeof prior)[number]>();
        for (const entry of sorted) {
          if (
            fresh.some(
              (f) =>
                memoryProductKey(f.product) === memoryProductKey(entry.product) &&
                (f.finding.fingerprint === entry.finding.fingerprint ||
                  cosine(f.embedding, entry.embedding) >= MEMORY_SIMILARITY),
            )
          )
            continue;
          const decision = matchMemory(
            entry.finding,
            entry.embedding,
            prior.filter((m) => m.productKey === memoryProductKey(entry.product)),
          );
          if (decision.match)
            matches.set(`${memoryProductKey(entry.product)}:${entry.finding.fingerprint}`, decision.match);
          if (decision.post) fresh.push(entry);
          else if (!run.draft && decision.match && !cheapSeen.has(decision.match.id)) {
            await noteMemorySeen(finalize, decision.match);
            cheapSeen.add(decision.match.id);
          }
        }
        const items: DeskBriefItem[] = [];
        for (const entry of fresh.slice(0, definition.routing.maxItems)) {
          const match = matches.get(`${memoryProductKey(entry.product)}:${entry.finding.fingerprint}`);
          const finding = match ? { ...entry.finding, fingerprint: match.fingerprint } : entry.finding;
          const routed = await routeDeskFindings(
            finalize,
            agent,
            run,
            definition,
            entry.product,
            [finding],
            match?.kind === "resolved" ? { changeReason: "observed again after resolution" } : {},
          );
          if (match && entry.finding.severity < match.severity && routed[0]) {
            routed[0].change = "updated";
            routed[0].changeReason = "severity raised";
          }
          items.push(...routed.filter((i) => i.change !== "repeated"));
          if (!run.draft && routed[0])
            await storeFindingMemory(finalize, agent, { ...entry, finding }, routed[0], match);
        }
        if (!run.draft) {
          for (const product of products) {
            const productKey = product.projectId ?? product.url ?? product.name;
            const pending = fresh
              .slice(definition.routing.maxItems)
              .filter((e) => (e.product.projectId ?? e.product.url ?? e.product.name) === productKey)
              .map((e) => e.finding);
            await remember(finalize, agent, `product:${productKey}:pending`, pending);
            const check = checked.find((c) => c.projectId === product.projectId && c.product === product.name);
            if (check && pending.length)
              check.summary += ` Additional findings: ${pending
                .map((f) => `${f.severity.toUpperCase()} ${f.title}`)
                .join("; ")
                .slice(0, 3000)}.`;
          }
          await applyThrottle(finalize, agent);
        }
        const headline =
          definition.engine === "digest"
            ? (checked[0]?.summary ?? "Nothing new.")
            : items.length
              ? `${items.length} finding${items.length === 1 ? "" : "s"} across ${checked.length} product${checked.length === 1 ? "" : "s"}.${fresh.length > items.length ? ` ${fresh.length - items.length} additional findings summarized.` : ""}`
              : `Nothing new. Checked ${checked.length} product${checked.length === 1 ? "" : "s"}.`;
        const brief: DeskBrief = {
          runId: run.id,
          deskId: agent.id,
          deskName: agent.name,
          versionId: run.versionId,
          draft: Boolean(run.draft),
          label: run.draft ? "Draft run" : "Brief",
          headline,
          items,
          omitted: Math.max(0, fresh.length - items.length),
          newCount: items.length,
          stillOpenCount: (await deskMemories(finalize, agent)).filter(
            (m) => m.kind === "reported" && !items.some((item) => item.finding.fingerprint === m.fingerprint),
          ).length,
          checked,
          costUsd,
          sourcesCount: checked.reduce((n, c) => n + c.sourcesCount, 0),
          createdAt: new Date().toISOString(),
        };
        await finalize
          .update(schema.productAgentRuns)
          .set({
            brief,
            inputs,
            costUsd,
            status: pauseReason ? "stopped" : "succeeded",
            summary: pauseReason ?? headline,
            completedAt: new Date(),
          })
          .where(eq(schema.productAgentRuns.id, run.id));
        await deliver(finalize, agent, run, definition, items);
        const settled = await scorecard(finalize, agent);
        if (!run.draft && settled.monthlySpentUsd >= agent.settings.monthlyCap - 1e-9) pauseReason = "Stopped at limit";
        if (pauseReason && !run.draft)
          await finalize
            .update(schema.productAgents)
            .set({ status: "paused", pauseReason, revision: sql`${schema.productAgents.revision} + 1` })
            .where(eq(schema.productAgents.id, agent.id));
      }),
    );
  } catch (error) {
    const charged = error instanceof ChargedRunError ? Math.max(costUsd, stageBase + error.costUsd) : costUsd;
    const status = process.env.MODEL_MODE === "live" ? "uncertain" : "failed";
    const summary = error instanceof Error ? error.message : "Run failed";
    const brief: DeskBrief = {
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
      costUsd: Math.min(run.reservedUsd, charged),
      sourcesCount: 0,
      createdAt: new Date().toISOString(),
    };
    await db
      .update(schema.productAgentRuns)
      .set({ brief, inputs, costUsd: Math.min(run.reservedUsd, charged), status, summary, completedAt: new Date() })
      .where(eq(schema.productAgentRuns.id, run.id));
  }
}
