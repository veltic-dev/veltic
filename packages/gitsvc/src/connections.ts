import { requireOwnWorkspace, requireProjectMember, schema, type Executor } from "@veltic/db";
import {
  notFound,
  SAMPLE_GUIDE,
  SAMPLE_ISSUE,
  staleRevision,
  VelticError,
  type AuthContext,
  type Connection,
} from "@veltic/shared";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Ctx } from "./common.ts";

/* Your sample issue-tracker and docs connection (mockups-mvp/environment.js): private to
   you, scoped to one repository, with no login or token. It can bring the sample issue onto
   the shared board and the sample guide into one of your own agents' conversations. */
const { integrationConnections: connections, repositories, tasks, agentEvents } = schema;
type Row = typeof connections.$inferSelect;

async function find(db: Executor, ctx: AuthContext, projectId: string, lock = false) {
  const query = db
    .select()
    .from(connections)
    .where(
      and(
        eq(connections.projectId, projectId),
        eq(connections.ownerUserId, ctx.userId),
        eq(connections.accountId, ctx.accountId),
      ),
    );
  const [row] = await (lock ? query.for("update") : query);
  return row;
}

async function firstRepo(db: Executor, projectId: string) {
  const [repo] = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(eq(repositories.projectId, projectId))
    .orderBy(asc(repositories.createdAt), asc(repositories.id))
    .limit(1);
  return repo?.id ?? null;
}

const toConnection = (projectId: string, row: Row | undefined, fallbackRepo: string | null): Connection => ({
  projectId,
  status: (row?.status ?? "disconnected") as Connection["status"],
  repoId: row ? row.repositoryId : fallbackRepo,
  scope: (row?.scope ?? "issues") as Connection["scope"],
  revision: row?.revision ?? 0,
});

async function save(
  db: Executor,
  ctx: AuthContext,
  projectId: string,
  row: Row | undefined,
  set: { status: string; repositoryId?: string | null; scope?: string },
) {
  if (!row) {
    const [created] = await db
      .insert(connections)
      .values({ accountId: ctx.accountId, ownerUserId: ctx.userId, projectId, ...set, revision: 1 })
      .returning();
    return toConnection(projectId, created, null);
  }
  const [updated] = await db
    .update(connections)
    .set({ ...set, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(connections.id, row.id))
    .returning();
  return toConnection(projectId, updated, null);
}

export async function getConnection({ db, ...ctx }: Ctx, input: { projectId: string }): Promise<Connection> {
  await requireProjectMember(db, ctx, input.projectId);
  return toConnection(input.projectId, await find(db, ctx, input.projectId), await firstRepo(db, input.projectId));
}

async function current(db: Executor, ctx: AuthContext, projectId: string, expectedRevision: number) {
  await requireProjectMember(db, ctx, projectId);
  const row = await find(db, ctx, projectId, true);
  if ((row?.revision ?? 0) !== expectedRevision) throw staleRevision("Your connection");
  return row;
}

export async function connect(
  { db, ...ctx }: Ctx,
  input: { projectId: string; repoId: string; scope: "issues" | "issues-docs"; expectedRevision: number },
): Promise<Connection> {
  const row = await current(db, ctx, input.projectId, input.expectedRevision);
  const [repo] = await db
    .select({ id: repositories.id })
    .from(repositories)
    .where(and(eq(repositories.id, input.repoId), eq(repositories.projectId, input.projectId)));
  if (!repo) throw notFound("Repository");
  return save(db, ctx, input.projectId, row, { status: "connected", repositoryId: repo.id, scope: input.scope });
}

export async function setConnectionStatus(
  { db, ...ctx }: Ctx,
  input: { projectId: string; status: "expired" | "disconnected"; expectedRevision: number },
): Promise<Connection> {
  const row = await current(db, ctx, input.projectId, input.expectedRevision);
  return save(db, ctx, input.projectId, row, { status: input.status });
}

async function connectedRepo(db: Executor, ctx: AuthContext, projectId: string, needsDocs = false) {
  await requireProjectMember(db, ctx, projectId);
  const row = await find(db, ctx, projectId);
  if (row?.status !== "connected" || !row.repositoryId || (needsDocs && row.scope !== "issues-docs"))
    throw new VelticError(
      "BAD_REQUEST",
      needsDocs ? "Add documentation to the connection's scope first." : "Reconnect your demo account first.",
    );
  const [repo] = await db.select().from(repositories).where(eq(repositories.id, row.repositoryId));
  if (!repo) throw notFound("Repository");
  return repo;
}

/* Creates a shared task on the board; the API passes in @veltic/board's insertTask, which
   owns task keys, positions and the board's event log. */
export type CreateBoardTask = (
  db: Executor,
  ctx: AuthContext,
  projectId: string,
  values: {
    title: string;
    description: string;
    repos: string[];
    status: "todo";
    externalId: string;
    externalSource: string;
  },
) => Promise<{ id: string; key: string }>;

/* The issue lands on the shared board once; importing again opens the same task. */
export async function importIssue(
  { db, ...ctx }: Ctx,
  input: { projectId: string },
  createTask: CreateBoardTask,
): Promise<{ taskId: string; taskKey: string; created: boolean }> {
  const repo = await connectedRepo(db, ctx, input.projectId);
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.projectId}::text, 0))`);
  const [existing] = await db
    .select({ id: tasks.id, key: tasks.key })
    .from(tasks)
    .where(
      and(
        eq(tasks.projectId, input.projectId),
        sql`${tasks.extras}->>'externalId' = ${SAMPLE_ISSUE.externalId}`,
        sql`${repo.slug} = any(${tasks.repos})`,
      ),
    );
  if (existing) return { taskId: existing.id, taskKey: existing.key, created: false };
  const task = await createTask(db, ctx, input.projectId, {
    title: SAMPLE_ISSUE.title,
    description: SAMPLE_ISSUE.description,
    repos: [repo.slug],
    status: "todo",
    externalId: SAMPLE_ISSUE.externalId,
    externalSource: "connection",
  });
  return { taskId: task.id, taskKey: task.key, created: true };
}

/* A copy of the guide goes into your own agent's private conversation, never anyone else's. */
export async function sendGuide(
  { db, ...ctx }: Ctx,
  input: { projectId: string; workspaceId: string },
): Promise<{ workspaceId: string }> {
  const workspace = await requireOwnWorkspace(db, ctx, input.workspaceId, { lock: true });
  if (workspace.projectId !== input.projectId) throw notFound("Workspace");
  const repo = await connectedRepo(db, ctx, input.projectId, true);
  const repos = ((workspace.body as { repos?: string[] }).repos ?? []) as string[];
  if (!repos.includes(repo.slug))
    throw new VelticError("BAD_REQUEST", `That agent doesn't work in ${repo.name}, the connection's repository.`);
  const [last] = await db
    .select({ seq: sql<number>`coalesce(max(${agentEvents.seq}), 0)` })
    .from(agentEvents)
    .where(eq(agentEvents.workspaceId, workspace.id));
  await db.insert(agentEvents).values({
    accountId: ctx.accountId,
    workspaceId: workspace.id,
    ownerUserId: ctx.userId,
    seq: Number(last?.seq ?? 0) + 1,
    kind: "user",
    text: SAMPLE_GUIDE.reference,
    data: { source: "demo-docs", repository: repo.slug },
  });
  return { workspaceId: workspace.id };
}
