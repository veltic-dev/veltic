import {
  enqueueNotification,
  budgetDollars,
  jsonText,
  monthlyBudgetRoom,
  requireOwnWorkspace,
  schedule,
  schema,
  type Executor,
} from "@veltic/db";
import {
  staleRevision,
  VelticError,
  type AgentMessageContext,
  type AuthContext,
  type Workspace,
  type WorkspaceBody,
  type WorkspaceStatus,
} from "@veltic/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { redactWorkspaceData } from "./redaction.ts";
import { workspaceViewBody } from "./workspace-view.ts";
import { compactWorkspaceFiles } from "./file-store.ts";

/* Loading and saving private workspaces. An operation loads a locked Draft, changes it the
   way the mockups' functions change an agent, and commits: one revision bump, the new events
   and any engine steps it scheduled, in the caller's transaction. */
export type Ctx = AuthContext & { db: Executor };
export type Row = typeof schema.agentWorkspaces.$inferSelect;
const { agentWorkspaces, agentEvents, repositories } = schema;

export const clone = <T>(value: T): T => structuredClone(value);
export const round = (n: number) => Math.round(n * 100) / 100;

export const toWorkspace = (row: Row): Workspace => ({
  id: row.id,
  projectId: row.projectId,
  taskId: row.taskId,
  slug: row.slug,
  name: row.name,
  status: row.status as WorkspaceStatus,
  model: row.model,
  body: workspaceViewBody(row.body as Record<string, unknown>),
  revision: row.revision,
  updatedAt: row.updatedAt.toISOString(),
});

export interface NewEvent {
  kind: string;
  text: string;
  data?: Record<string, unknown>;
}
export interface StoredEvent {
  seq: number;
  kind: string;
  text: string;
  data: Record<string, unknown>;
}
export interface Step {
  step: string;
  delayMs: number;
}

export class Draft {
  status: WorkspaceStatus;
  model: string;
  name: string;
  body: WorkspaceBody;
  readonly events: NewEvent[] = [];
  readonly steps: Step[] = [];
  readonly row: Row;
  /* Events already stored, so the engine can number and find them (questions). */
  readonly stored: StoredEvent[];
  constructor(row: Row, stored: StoredEvent[] = []) {
    this.row = row;
    this.stored = stored;
    this.status = row.status as WorkspaceStatus;
    this.model = row.model;
    this.name = row.name;
    this.body = clone(row.body as WorkspaceBody);
    this.body.terminals ??= [];
    this.body.files ??= {};
    this.body.repos ??= [];
    this.body.collaborators ??= [];
    this.body.usage ??= { model: 0, compute: 0, limit: 10 };
  }
  get id() {
    return this.row.id;
  }
  get ownerUserId() {
    return this.row.ownerUserId;
  }
  get accountId() {
    return this.row.accountId;
  }
  /* The sequence number the next appended event will get. */
  get nextSeq() {
    return (this.stored.at(-1)?.seq ?? 0) + this.events.length + 1;
  }
  event(text: string, kind = "agent", data: Record<string, unknown> = {}) {
    const seq = this.nextSeq;
    const plan = this.body.live?.plan ?? [];
    const activeIndex = plan.findIndex((step) => step.status === "in_progress" || step.status === "doing");
    const active = plan[activeIndex];
    const context: AgentMessageContext = { stepId: active ? (active.id ?? `step-${activeIndex + 1}`) : null };
    this.events.push({
      kind,
      text,
      data: kind === "agent" ? { ...context, ...data } : data,
    });
    return seq;
  }
  terminal(id: string) {
    return this.body.terminals.find((t) => t.id === id);
  }
  schedule(step: string, delayMs: number) {
    this.steps.push({ step, delayMs });
  }
  /* Supersedes any engine step already scheduled for this workspace. */
  supersede() {
    this.body.generation = (this.body.generation ?? 0) + 1;
    delete this.body.pending;
  }
  /* Writes only the top-level body keys this draft changed or removed, merged onto the
     stored body, so keys other areas keep there (the board's review state) survive. */
  private bodyUpdate() {
    const before = (this.row.body ?? {}) as Record<string, unknown>;
    const after = this.body as unknown as Record<string, unknown>;
    const removed = Object.keys(before).filter((k) => after[k] === undefined);
    const patch = Object.fromEntries(
      Object.entries(after).filter(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(before[k])),
    );
    let stored = sql`${agentWorkspaces.body}`;
    for (const key of removed) stored = sql`(${stored} - ${key}::text)`;
    return sql`${stored} || ${jsonText(patch)}::jsonb`;
  }
  async commit(db: Executor, { bump = true } = {}): Promise<Workspace> {
    await this.enforceMonthlyBudget(db);
    const safe = await redactWorkspaceData(db, this.row, {
      body: this.body,
      name: this.name,
      model: this.model,
      events: this.events,
    });
    this.body = safe.body;
    this.name = safe.name;
    this.model = safe.model;
    this.events.splice(0, this.events.length, ...safe.events);
    await compactWorkspaceFiles(db, this.row, this.body);
    const [saved] = await db
      .update(agentWorkspaces)
      .set({
        status: this.status,
        model: this.model,
        name: this.name,
        body: this.bodyUpdate(),
        revision: bump ? this.row.revision + 1 : this.row.revision,
        updatedAt: new Date(),
      })
      .where(eq(agentWorkspaces.id, this.row.id))
      .returning();
    if (!saved) throw new VelticError("NOT_FOUND", "Workspace not found");
    if (this.events.length) {
      /* Sequence numbers continue from the stored maximum, read under the workspace lock. */
      const [last] = await db
        .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
        .from(agentEvents)
        .where(eq(agentEvents.workspaceId, this.row.id));
      const first = Math.max(Number(last?.seq ?? 0), this.stored.at(-1)?.seq ?? 0) + 1;
      await db.insert(agentEvents).values(
        this.events.map((e, i) => ({
          accountId: this.row.accountId,
          workspaceId: this.row.id,
          ownerUserId: this.row.ownerUserId,
          seq: first + i,
          kind: e.kind,
          text: e.text,
          data: e.data ?? {},
        })),
      );
    }
    const questions = await db
      .select({ seq: agentEvents.seq, data: agentEvents.data })
      .from(agentEvents)
      .where(and(eq(agentEvents.workspaceId, this.id), eq(agentEvents.kind, "question")))
      .orderBy(agentEvents.seq);
    const question = questions
      .filter(
        (event) =>
          !(String(event.seq) in (this.body.answered ?? {})) && !(event.data as Record<string, unknown>).answered,
      )
      .at(-1);
    const budgetStopped =
      this.body.automationBudget?.stopped && !(this.row.body as WorkspaceBody).automationBudget?.stopped;
    const failed = this.body.live?.error && this.body.live.error !== (this.row.body as WorkspaceBody).live?.error;
    const kind = question
      ? "answers"
      : failed ||
          budgetStopped ||
          (this.status !== this.row.status && (this.status === "failed" || this.body.pauseReason === "limit"))
        ? "blockers"
        : this.status === "done" && this.row.status !== "done"
          ? "completion"
          : undefined;
    if (kind) {
      const [project] = await db
        .select({ name: schema.projects.name })
        .from(schema.projects)
        .where(eq(schema.projects.id, this.row.projectId));
      await enqueueNotification(db, {
        accountId: this.accountId,
        ownerUserId: this.ownerUserId,
        projectId: this.row.projectId,
        itemId: `${this.id}:${kind}:${question?.seq ?? saved.revision}`,
        payload: {
          kind,
          workspaceId: this.id,
          ...(question ? { questionSeq: question.seq } : {}),
          deskName: "",
          product: project?.name ?? "",
          title:
            kind === "answers"
              ? `${this.name} needs your answer`
              : kind === "blockers"
                ? `${this.name} needs your attention`
                : `${this.name} finished work`,
          severity: kind === "blockers" ? "p0" : "p1",
          link: `/agents/${this.id}${question ? `?question=${question.seq}#question-${question.seq}` : ""}`,
        },
      });
    }
    for (const { step, delayMs } of this.steps)
      await schedule(db, {
        accountId: this.row.accountId,
        kind: "agents.step",
        payload: { workspaceId: this.row.id, step, generation: this.body.generation ?? 0 },
        delayMs,
      });
    return toWorkspace(saved);
  }

  private async enforceMonthlyBudget(db: Executor) {
    const before = (this.row.body as WorkspaceBody).usage ?? { model: 0, compute: 0 };
    const usage = this.body.usage;
    const addedModel = Math.max(0, usage.model - before.model);
    const addedCompute = Math.max(0, usage.compute - before.compute);
    const added = addedModel + addedCompute;
    const activating = this.status !== this.row.status && ["starting", "running", "waiting"].includes(this.status);
    if (!added && !activating) return;
    const room = await monthlyBudgetRoom(db, { ...this.row, workspaceId: this.id });
    if (room.remaining > added + 1e-9) return;
    // Mock usage is bounded before it is persisted; real provider usage remains accurate.
    if (this.body.engine !== "live" && added > room.remaining) {
      usage.model = before.model + Math.min(addedModel, room.remaining);
      usage.compute = before.compute + budgetDollars(room.remaining - Math.min(addedModel, room.remaining));
      if (this.body.automationBudget)
        this.body.automationBudget.spent = budgetDollars(this.body.automationBudget.spent - added + room.remaining);
    }
    this.supersede();
    this.steps.length = 0;
    this.status = this.body.automationBudget ? "done" : "paused";
    this.body.pauseReason = "limit";
    delete this.body.limitShortfall;
    this.body.progress = "Stopped at limit";
    if (this.body.live) this.body.live.turn = "idle";
    if (this.body.automationBudget) {
      this.body.automationBudget.stopped = true;
      this.body.automationBudget.reason = room.reason;
    }
    const terminal = this.terminal("agent");
    if (terminal) terminal.status = this.status;
    this.event(`Stopped at limit. ${room.reason}`, "system");
  }
}

async function storedEvents(db: Executor, workspaceId: string) {
  const rows = await db
    .select({ seq: agentEvents.seq, kind: agentEvents.kind, text: agentEvents.text, data: agentEvents.data })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, workspaceId))
    .orderBy(agentEvents.seq);
  return rows.map((r): StoredEvent => ({
    seq: r.seq,
    kind: r.kind,
    text: r.text,
    data: r.data as Record<string, unknown>,
  }));
}

/* One of the caller's workspaces, locked for this transaction. A different revision than the
   caller saw is refused, so a stale screen never applies a decision. */
export async function own(db: Executor, ctx: AuthContext, workspaceId: string, expectedRevision?: number) {
  const row = await requireOwnWorkspace(db, ctx, workspaceId, { lock: true });
  if (expectedRevision !== undefined && row.revision !== expectedRevision) throw staleRevision("This workspace");
  return new Draft(row, await storedEvents(db, row.id));
}

/* The engine's view: trusted server-side work on a workspace, without a caller. */
export async function forEngine(db: Executor, accountId: string, workspaceId: string) {
  const [row] = await db
    .select()
    .from(agentWorkspaces)
    .where(and(eq(agentWorkspaces.id, workspaceId), eq(agentWorkspaces.accountId, accountId)))
    .for("update");
  return row ? new Draft(row, await storedEvents(db, row.id)) : null;
}

export interface RepoInfo {
  id: string;
  slug: string;
  name: string;
  stack: string;
  sha: string;
  files: Record<string, string>;
  importPending?: boolean;
  fileWarnings?: Array<{ file: string; size: number; limit: number; reason: string }>;
}
/* Published main of the given repositories (by slug), in the workspace's project only. */
export async function projectRepos(db: Executor, accountId: string, projectId: string, slugs?: string[]) {
  const rows = await db
    .select()
    .from(repositories)
    .where(
      and(
        eq(repositories.accountId, accountId),
        eq(repositories.projectId, projectId),
        slugs ? (slugs.length ? inArray(repositories.slug, slugs) : sql`false`) : undefined,
      ),
    );
  return rows.map((r): RepoInfo => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    stack: r.stack,
    sha: r.sha,
    files: r.files as Record<string, string>,
    importPending: (r.settings as { importPending?: boolean }).importPending,
    fileWarnings: (r.settings as { gitFileWarnings?: RepoInfo["fileWarnings"] }).gitFileWarnings ?? [],
  }));
}
