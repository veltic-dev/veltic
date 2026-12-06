import {
  projectAccessCondition,
  effectiveProjectMembers,
  requireProjectMember,
  schema,
  type Executor,
} from "@veltic/db";
import {
  ATTACHMENT_MAX_BYTES,
  notFound,
  staleRevision,
  type NewTask,
  type Project,
  type Task,
  type TaskChanges,
  type TaskComment,
  type TaskDetail,
  type TaskStatus,
} from "@veltic/shared";
import { and, asc, eq } from "drizzle-orm";
import {
  appendTaskEvent,
  badRequest,
  lockProject,
  memberTask,
  projects,
  setTaskStatus,
  taskComments,
  tasks,
  toTask,
  type Ctx,
  type TaskExtras,
} from "./common.ts";
import { reviewsForTask } from "./reviews.ts";

/* The shared board: projects you're a member of and their tasks. */
const { repositories } = schema;

export async function listProjects({ db, ...ctx }: Ctx): Promise<Project[]> {
  const rows = await db
    .select({ project: projects })
    .from(projects)
    .where(and(eq(projects.accountId, ctx.accountId), projectAccessCondition(ctx, projects.id)))
    .orderBy(asc(projects.id));
  const ids = rows.map((r) => r.project.id);
  const members = await effectiveProjectMembers(db, ctx.accountId, ids);
  return rows.map(({ project: p }) => ({
    id: p.id,
    slug: p.slug,
    key: p.key,
    name: p.name,
    description: p.description,
    mark: p.mark,
    color: p.color,
    icon: p.icon,
    stage: p.stage,
    memberIds: members.filter((m) => m.projectId === p.id).map((m) => m.userId),
    settings: p.settings as Record<string, unknown>,
    revision: p.revision,
  }));
}

export async function listTasks({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<Task[]> {
  await requireProjectMember(db, ctx, input.projectId);
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, input.projectId), eq(tasks.accountId, ctx.accountId)))
    .orderBy(asc(tasks.position), asc(tasks.key));
  return rows.map(toTask);
}

export async function getTask({ db, ...ctx }: Ctx, input: { taskId: string }): Promise<TaskDetail> {
  const row = await memberTask(db, ctx, input.taskId);
  const comments = await db
    .select()
    .from(taskComments)
    .where(and(eq(taskComments.taskId, row.id), eq(taskComments.accountId, ctx.accountId)))
    .orderBy(asc(taskComments.createdAt), asc(taskComments.id));
  return {
    task: toTask(row),
    comments: comments.map(toComment),
    reviews: await reviewsForTask(db, ctx, row),
  };
}

const toComment = (c: typeof taskComments.$inferSelect): TaskComment => ({
  id: c.id,
  authorUserId: c.authorUserId,
  text: c.text,
  attachment: (c.attachment as TaskComment["attachment"]) ?? null,
  createdAt: c.createdAt.toISOString(),
});

export async function moveTask(
  { db, ...ctx }: Ctx,
  input: { taskId: string; to: TaskStatus; expectedRevision: number },
): Promise<Task> {
  const current = await memberTask(db, ctx, input.taskId, { lock: true });
  if (current.revision !== input.expectedRevision) throw staleRevision("This task");
  return toTask(await setTaskStatus(db, ctx, current, input.to, "board"));
}

async function projectRepoSlugs(db: Executor, ctx: Ctx | { accountId: string }, projectId: string) {
  const rows = await db
    .select({ slug: repositories.slug })
    .from(repositories)
    .where(and(eq(repositories.projectId, projectId), eq(repositories.accountId, ctx.accountId)));
  return new Set(rows.map((r) => r.slug));
}

/* Task keys count up per project (LUM-26), allocated under the project lock. */
export async function insertTask(
  db: Executor,
  ctx: { userId: string; accountId: string },
  projectId: string,
  values: NewTask & { assigneeUserId?: string; extras?: TaskExtras },
) {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.accountId, ctx.accountId)));
  if (!project) throw notFound("Project");
  await lockProject(db, projectId);
  const existing = await db
    .select({ key: tasks.key, position: tasks.position })
    .from(tasks)
    .where(eq(tasks.projectId, projectId));
  const next = Math.max(0, ...existing.map((t) => Number(t.key.split("-").pop()) || 0)) + 1;
  const position = Math.max(-1, ...existing.map((t) => t.position)) + 1;
  const slugs = await projectRepoSlugs(db, ctx, projectId);
  const [row] = await db
    .insert(tasks)
    .values({
      accountId: ctx.accountId,
      projectId,
      key: `${project.key}-${next}`,
      title: values.title,
      description: values.description,
      rubric: values.rubric ?? null,
      status: values.status,
      priority: "normal",
      assigneeUserId: values.assigneeUserId ?? ctx.userId,
      repos: [...new Set(values.repos)].filter((r) => slugs.has(r)),
      position,
      extras: {
        ...(values.externalId ? { externalId: values.externalId, externalSource: values.externalSource ?? "" } : {}),
        ...values.extras,
      },
    })
    .returning();
  if (!row) throw notFound("Task");
  await appendTaskEvent(db, ctx, projectId, row.id, "created", { key: row.key, status: row.status });
  return row;
}

export async function createTask({ db, ...ctx }: Ctx, input: NewTask & { projectId: string }): Promise<Task> {
  await requireProjectMember(db, ctx, input.projectId);
  return toTask(await insertTask(db, ctx, input.projectId, input));
}

export async function updateTask(
  { db, ...ctx }: Ctx,
  input: TaskChanges & { taskId: string; expectedRevision: number },
): Promise<Task> {
  const current = await memberTask(db, ctx, input.taskId, { lock: true });
  if (current.revision !== input.expectedRevision) throw staleRevision("This task");
  const assignee = (await effectiveProjectMembers(db, ctx.accountId, [current.projectId])).find(
    (member) => member.userId === input.assigneeUserId,
  );
  if (!assignee && input.assigneeUserId !== current.assigneeUserId)
    throw badRequest("Assign the task to a project member.");
  const blockedBy = input.blockedBy ? await checkDependency(db, ctx, current, input.blockedBy) : [];
  const slugs = await projectRepoSlugs(db, ctx, current.projectId);
  const extras = { ...(current.extras as TaskExtras), blockedBy };
  const changed: Array<keyof TaskChanges> = (["title", "description", "assigneeUserId", "priority"] as const).filter(
    (k) => current[k] !== input[k],
  );
  if (input.rubric !== undefined && JSON.stringify(current.rubric) !== JSON.stringify(input.rubric))
    changed.push("rubric");
  const [saved] = await db
    .update(tasks)
    .set({
      title: input.title,
      description: input.description,
      ...(input.rubric !== undefined ? { rubric: input.rubric } : {}),
      assigneeUserId: input.assigneeUserId,
      priority: input.priority,
      repos: [...new Set(input.repos)].filter((r) => slugs.has(r)),
      extras,
      revision: current.revision + 1,
      updatedAt: new Date(),
    })
    .where(eq(tasks.id, current.id))
    .returning();
  if (!saved) throw notFound("Task");
  if (changed.length)
    await appendTaskEvent(db, ctx, current.projectId, current.id, "updated", {
      fields: changed,
      ...(changed.includes("assigneeUserId") ? { assigneeUserId: input.assigneeUserId } : {}),
    });
  return toTask(await setTaskStatus(db, ctx, saved, input.status, "edited"));
}

/* A dependency stays inside the project and never forms a cycle. */
async function checkDependency(
  db: Executor,
  ctx: Ctx | { accountId: string },
  task: typeof tasks.$inferSelect,
  on: string,
) {
  const all = await db
    .select({ id: tasks.id, extras: tasks.extras })
    .from(tasks)
    .where(and(eq(tasks.projectId, task.projectId), eq(tasks.accountId, ctx.accountId)));
  if (on === task.id || !all.some((t) => t.id === on)) throw badRequest("Choose another task in this project.");
  const seen = new Set([task.id]);
  let cursor: string | undefined = on;
  while (cursor) {
    if (seen.has(cursor)) throw badRequest("That dependency would create a cycle. Choose another task.");
    seen.add(cursor);
    const extras = (all.find((t) => t.id === cursor)?.extras ?? {}) as TaskExtras;
    cursor = extras.blockedBy?.[0];
  }
  return [on];
}

export async function commentOnTask(
  { db, ...ctx }: Ctx,
  input: { taskId: string; text: string; attachment?: { name: string; type: string; data: string } | undefined },
): Promise<TaskComment> {
  const task = await memberTask(db, ctx, input.taskId);
  if (!input.text && !input.attachment) throw badRequest("Write a comment or attach a file.");
  if (input.attachment && base64Bytes(input.attachment.data) > ATTACHMENT_MAX_BYTES)
    throw badRequest("Choose a PNG, JPEG, WebP, text or PDF file up to 500 KB.");
  const [row] = await db
    .insert(taskComments)
    .values({
      accountId: ctx.accountId,
      projectId: task.projectId,
      taskId: task.id,
      authorUserId: ctx.userId,
      text: input.text,
      attachment: input.attachment ?? null,
    })
    .returning();
  if (!row) throw notFound("Task");
  await appendTaskEvent(db, ctx, task.projectId, task.id, "commented", { attachment: Boolean(input.attachment) });
  return toComment(row);
}

const base64Bytes = (dataUrl: string) => {
  const data = dataUrl.slice(dataUrl.indexOf(",") + 1);
  return Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
};
