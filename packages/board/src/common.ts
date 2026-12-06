import { requireProjectMember, schema, type Executor } from "@veltic/db";
import { notFound, VelticError, type AuthContext, type Task } from "@veltic/shared";
import { and, eq, sql } from "drizzle-orm";

export type Ctx = AuthContext & { db: Executor };
export const { projects, projectMembers, tasks, taskEvents, taskComments, sharedChanges, projectInvitations } = schema;
export type TaskRow = typeof tasks.$inferSelect;

export const badRequest = (message: string) => new VelticError("BAD_REQUEST", message);

export interface TaskExtras {
  blockedBy?: string[];
  [key: string]: unknown;
}

export const toTask = (row: TaskRow): Task => {
  const extras = (row.extras ?? {}) as TaskExtras;
  return {
    id: row.id,
    projectId: row.projectId,
    key: row.key,
    title: row.title,
    description: row.description,
    rubric: row.rubric,
    status: row.status,
    priority: row.priority,
    assigneeUserId: row.assigneeUserId,
    repos: row.repos,
    blockedBy: Array.isArray(extras.blockedBy) ? extras.blockedBy : [],
    extras,
    revision: row.revision,
    updatedAt: row.updatedAt.toISOString(),
  };
};

/* A task the caller can see: same account and a member of its project. Anything else is
   NOT_FOUND, whether it is missing or someone else's. */
export async function memberTask(db: Executor, ctx: AuthContext, taskId: string, { lock = false } = {}) {
  const query = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.accountId, ctx.accountId)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw notFound("Task");
  await requireProjectMember(db, ctx, row.projectId);
  return row;
}

/* One event sequence per project, allocated under a transaction-scoped advisory lock so
   concurrent writers in the same project can't take the same number. Event data carries
   only intentional shared fields: never prompts, private refs or agent names. */
export async function lockProject(db: Executor, projectId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${projectId}::text, 0))`);
}
export async function appendTaskEvent(
  db: Executor,
  ctx: AuthContext,
  projectId: string,
  taskId: string,
  kind: string,
  data: Record<string, unknown>,
) {
  await lockProject(db, projectId);
  const [last] = await db
    .select({ seq: sql<number>`coalesce(max(${taskEvents.seq}), 0)` })
    .from(taskEvents)
    .where(eq(taskEvents.projectId, projectId));
  await db.insert(taskEvents).values({
    accountId: ctx.accountId,
    projectId,
    taskId,
    seq: Number(last?.seq ?? 0) + 1,
    kind,
    data,
    actorUserId: ctx.userId,
  });
}

/* The only writer of tasks.status. */
export async function setTaskStatus(
  db: Executor,
  ctx: AuthContext,
  task: TaskRow,
  to: TaskRow["status"],
  reason: string,
): Promise<TaskRow> {
  if (task.status === to) return task;
  const [moved] = await db
    .update(tasks)
    .set({ status: to, revision: task.revision + 1, updatedAt: new Date() })
    .where(eq(tasks.id, task.id))
    .returning();
  if (!moved) throw notFound("Task");
  await db
    .update(schema.deskMemory)
    .set({ kind: to === "done" ? "resolved" : "reported" })
    .where(and(eq(schema.deskMemory.accountId, ctx.accountId), eq(schema.deskMemory.taskId, task.id)));
  await appendTaskEvent(db, ctx, task.projectId, task.id, "moved", { from: task.status, to, reason });
  return moved;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0] ?? "")
    .join("")
    .slice(0, 2)
    .toUpperCase();

export const clone = <T>(value: T): T => structuredClone(value);
