import { can, schedule, schema, type Executor } from "@veltic/db";
import { automationEventKind, type AutomationRun, type AutomationWhen } from "@veltic/shared";
import { and, eq, inArray, sql } from "drizzle-orm";

const { automations, automationRuns, agentWorkspaces } = schema;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const micros = (value: number) => Math.max(0, Math.round(value * 1_000_000));
export const dollars = (value: number) => value / 1_000_000;

export interface TriggerEvent {
  accountId: string;
  kind: string;
  sourceEventId: string;
  projectId?: string;
  ownerUserId?: string;
  automationId?: string;
  repoId?: string;
  label?: string;
  labels?: string[];
  variables?: Record<string, string>;
  github?: { authorAssociation: string; fork: boolean };
}

export function matchesAutomationTrigger(
  when: AutomationWhen,
  event: Pick<TriggerEvent, "kind" | "repoId" | "label" | "labels" | "variables" | "github">,
) {
  if (when.kind !== "trigger" || automationEventKind(when.event) !== automationEventKind(event.kind)) return false;
  if (when.repo && when.repo !== event.repoId) return false;
  if (
    ["github.issue", "github.pull_request"].includes(automationEventKind(event.kind)) &&
    !when.allowUntrustedAuthors &&
    (!event.github ||
      !["OWNER", "MEMBER", "COLLABORATOR"].includes(event.github.authorAssociation) ||
      event.github.fork)
  )
    return false;
  if (
    automationEventKind(when.event) === "github.issue" &&
    when.label &&
    (event.label ? event.label !== when.label : !(event.labels ?? []).includes(when.label))
  )
    return false;
  if (!when.branch) return true;
  const branch = event.variables?.branch;
  const expected = when.branch === "default" ? event.variables?.["repo.default_branch"] : when.branch;
  return Boolean(branch && expected && branch === expected);
}

/* Integrations call this only after verifying their source event. Private prompts and
   workspace content never leave the control plane. Duplicate deliveries share a run key. */
export async function fireTrigger(db: Executor, event: TriggerEvent) {
  if (!event.sourceEventId || event.sourceEventId.length > 500) throw new Error("A source event ID is required.");
  const rows = await db
    .select({ automation: automations, projectId: agentWorkspaces.projectId })
    .from(automations)
    .innerJoin(agentWorkspaces, eq(agentWorkspaces.id, automations.workspaceId))
    .where(
      and(
        eq(automations.accountId, event.accountId),
        ...(event.automationId ? [eq(automations.id, event.automationId)] : []),
        ...(event.ownerUserId ? [eq(automations.ownerUserId, event.ownerUserId)] : []),
        ...(event.projectId ? [eq(agentWorkspaces.projectId, event.projectId)] : []),
      ),
    );
  let enqueued = 0;
  for (const { automation } of rows) {
    const body = object(automation.body);
    const when = body.when as AutomationWhen;
    if (body.status !== "active" || !when || !matchesAutomationTrigger(when, event)) continue;
    if (
      !(await can(db, { accountId: event.accountId, userId: automation.ownerUserId }, "workspace.write", {
        workspaceId: automation.workspaceId,
      }))
    )
      continue;
    await schedule(db, {
      accountId: event.accountId,
      kind: "settings.automationEvent",
      payload: {
        automationId: automation.id,
        sourceEventId: event.sourceEventId,
        kind: event.kind,
        repoId: event.repoId,
        label: event.label,
        labels: event.labels,
        variables: event.variables ?? {},
        github: event.github,
      },
    });
    enqueued++;
  }
  // Desks
  const { fireDeskTrigger } = await import("./desks/triggers.ts");
  enqueued += (await fireDeskTrigger(db, event)).enqueued;
  return { enqueued };
}

export async function existingRun(
  db: Executor,
  automationId: string,
  key: { scheduledFor?: string; sourceEventId?: string },
) {
  if (!key.scheduledFor && !key.sourceEventId) return undefined;
  const [row] = await db
    .select()
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automationId),
        ...(key.scheduledFor ? [eq(automationRuns.scheduledFor, new Date(key.scheduledFor))] : []),
        ...(key.sourceEventId ? [eq(automationRuns.sourceEventId, key.sourceEventId)] : []),
      ),
    );
  return row;
}

export async function reservedSpend(db: Executor, automationId: string, month: string) {
  const [row] = await db
    .select({ amount: sql<string>`coalesce(sum(${automationRuns.reservedMicros}), 0)` })
    .from(automationRuns)
    .where(
      and(
        eq(automationRuns.automationId, automationId),
        eq(automationRuns.budgetMonth, month),
        inArray(automationRuns.outcome, ["running", "continuing"]),
      ),
    );
  return dollars(Number(row?.amount ?? 0));
}

export async function persistRun(
  db: Executor,
  input: {
    accountId: string;
    ownerUserId: string;
    automationId: string;
    workspaceId: string;
    run: AutomationRun;
    month: string;
    templateVersion: number;
    prompt: string;
    reserved?: number;
  },
) {
  const { run } = input;
  const values = {
    accountId: input.accountId,
    ownerUserId: input.ownerUserId,
    automationId: input.automationId,
    workspaceId: input.workspaceId,
    scheduledFor: run.scheduledFor ? new Date(run.scheduledFor) : null,
    sourceEventId: run.sourceEventId ?? null,
    budgetMonth: input.month,
    templateVersion: input.templateVersion,
    renderedPrompt: input.prompt,
    reservedMicros: micros(input.reserved ?? (["running", "continuing"].includes(run.outcome) ? run.limit : 0)),
    costMicros: micros(run.cost),
    outcome: run.outcome,
    cloudApprovedAt: run.cloudApprovedAt ? new Date(run.cloudApprovedAt) : null,
    body: run,
    updatedAt: new Date(),
  };
  await db
    .insert(automationRuns)
    .values({ id: run.id, ...values })
    .onConflictDoUpdate({
      target: automationRuns.id,
      set: values,
    });
}

/* Restore scheduler work after a failed job or deployment without replaying agent work.
   The tick handler records elapsed windows and advances directly to the next future tick. */
export async function reconcileAutomations(db: Executor) {
  const definitions = await db.select().from(automations);
  for (const definition of definitions) {
    const body = object(definition.body);
    for (const run of (Array.isArray(body.runs) ? body.runs : []) as AutomationRun[]) {
      if (run.outcome !== "running") continue;
      const workspaceId = run.executionWorkspaceId ?? definition.workspaceId;
      const [workspace] = await db
        .select()
        .from(agentWorkspaces)
        .where(
          and(
            eq(agentWorkspaces.id, workspaceId),
            eq(agentWorkspaces.accountId, definition.accountId),
            eq(agentWorkspaces.ownerUserId, definition.ownerUserId),
          ),
        )
        .for("update");
      if (!workspace) continue;
      const workspaceBody = object(workspace.body);
      const budget = object(workspaceBody.automationBudget);
      if (budget.runId !== run.id) continue;
      if (Number(budget.inFlight) > 0 && Number(budget.inFlightUntil ?? 0) <= Date.now()) {
        /* The previous process may have sent this call. Retain its entire allocation
           rather than risk another paid request after an ambiguous restart. */
        budget.spent = Math.min(Number(budget.limit), Number(budget.spent) + Number(budget.inFlight));
        budget.stopped = true;
        delete budget.inFlight;
        delete budget.inFlightUntil;
        workspaceBody.automationBudget = budget;
        workspaceBody.live = { ...object(workspaceBody.live), turn: "idle" };
        await db
          .update(agentWorkspaces)
          .set({ body: workspaceBody, status: workspace.status === "running" ? "done" : workspace.status })
          .where(eq(agentWorkspaces.id, workspace.id));
      }
      const [completion] = await db
        .select({ id: schema.jobs.id })
        .from(schema.jobs)
        .where(
          and(
            eq(schema.jobs.accountId, definition.accountId),
            eq(schema.jobs.kind, "settings.automationRun"),
            eq(schema.jobs.status, "pending"),
            sql`${schema.jobs.payload}->>'runId' = ${run.id}`,
          ),
        )
        .limit(1);
      if (!completion)
        await schedule(db, {
          accountId: definition.accountId,
          kind: "settings.automationRun",
          payload: { automationId: definition.id, runId: run.id },
        });
    }
    if (body.status !== "active" || !body.nextRun) continue;
    const [pending] = await db
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(
        and(
          eq(schema.jobs.accountId, definition.accountId),
          eq(schema.jobs.kind, "settings.automationTick"),
          eq(schema.jobs.status, "pending"),
          sql`${schema.jobs.payload}->>'automationId' = ${definition.id}`,
          sql`${schema.jobs.payload}->>'due' = ${String(body.nextRun)}`,
        ),
      )
      .limit(1);
    if (!pending)
      await schedule(db, {
        accountId: definition.accountId,
        kind: "settings.automationTick",
        payload: { automationId: definition.id, due: String(body.nextRun) },
        runAt: new Date(String(body.nextRun)),
      });
  }
}
