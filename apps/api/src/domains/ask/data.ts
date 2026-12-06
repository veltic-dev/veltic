import { schema } from "@veltic/db";
import type { AgentEvent, Project, Repository, Task, Workspace, WorkspaceBody } from "@veltic/shared";
import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { OpCtx } from "../../op.ts";
import { accountOps } from "../account.ts";
import { agentOps } from "../agents.ts";
import { boardOps } from "../board.ts";
import { projectOps } from "../projects.ts";
import { repoOps } from "../repos.ts";

/* What Ask Veltic may see: the developer's projects, their own agents, shared suggestions,
   tasks and repositories of those projects, and reviews waiting for them. Everything is read through
   the same owner- and membership-scoped operations as the interface, so a teammate's agents
   are simply absent. */
export interface AskAgent {
  id: string;
  alias: string;
  name: string;
  projectId: string;
  taskId: string | null;
  status: Workspace["status"];
  revision: number;
  model: string;
  progress: string;
  spent: number;
  limit: number;
  pauseReason: WorkspaceBody["pauseReason"];
  question: { seq: number; text: string; options: string[] } | null;
  recent: Array<{ kind: string; text: string; at: string }>;
  app: { port: number; running: boolean } | null;
}
export interface AskProject extends Project {
  alias: string;
}
type SuggestionStatus = "new" | "accepted" | "rejected" | "snoozed";
export interface AskSuggestion {
  id: string;
  projectId: string;
  title: string;
  problem: string;
  severity: "p0" | "p1" | "p2" | "p3";
  confidence: number;
  status: SuggestionStatus;
  taskId: string | null;
}
interface WeeklySuggestions {
  counts: Array<{ projectId: string; status: SuggestionStatus; count: number }>;
  top: AskSuggestion[];
}
export interface AskData {
  userId: string;
  name: string;
  people: Map<string, string>;
  projects: AskProject[];
  agents: AskAgent[];
  tasks: Task[];
  repos: Repository[];
  reviews: Array<{ projectId: string; taskId: string; taskKey: string; taskTitle: string; files: number; authorName: string }>;
  weeklySuggestions: WeeklySuggestions;
  defaults: { model: string };
}

const RECENT = 4;

export async function askData(ctx: OpCtx): Promise<AskData> {
  const me = await accountOps.me.run(ctx, {});
  const projects = await projectOps.listProjects.run(ctx, {});
  const workspaces = await agentOps.listWorkspaces.run(ctx, {});
  const tasks = (await Promise.all(projects.map((p) => boardOps.listTasks.run(ctx, { projectId: p.id })))).flat();
  const repos = (await Promise.all(projects.map((p) => repoOps.listRepos.run(ctx, { projectId: p.id })))).flat();
  const reviews = await boardOps.reviewsWaiting.run(ctx, {});
  const recent = await recentEvents(ctx, workspaces.map((w) => w.id));
  const weeklySuggestions = await recentSuggestions(ctx, projects.map((p) => p.id));
  return {
    userId: ctx.userId,
    name: me.name,
    people: new Map(me.people.map((p) => [p.id, p.name])),
    projects: projects.map((p, i) => ({ ...p, alias: `p${i + 1}` })),
    agents: workspaces.map((w, i) => toAgent(w, `a${i + 1}`, recent.get(w.id) ?? [])),
    tasks,
    repos: repos as Repository[],
    reviews: reviews.map((r) => ({
      projectId: r.projectId,
      taskId: r.taskId,
      taskKey: r.taskKey,
      taskTitle: r.taskTitle,
      files: r.files,
      authorName: r.authorName,
    })),
    weeklySuggestions,
    defaults: { model: workspaces[0]?.model ?? "Claude Sonnet 5.5" },
  };
}

async function recentSuggestions(ctx: OpCtx, projectIds: string[]): Promise<WeeklySuggestions> {
  if (!projectIds.length) return { counts: [], top: [] };
  const { productSuggestions } = schema;
  const now = new Date();
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const visible = and(
    eq(productSuggestions.accountId, ctx.accountId),
    inArray(productSuggestions.projectId, projectIds),
    gte(productSuggestions.createdAt, since),
    lte(productSuggestions.createdAt, now),
  );
  const counts = await ctx.db
    .select({
      projectId: productSuggestions.projectId,
      status: productSuggestions.status,
      count: sql<number>`count(*)::integer`,
    })
    .from(productSuggestions)
    .where(visible)
    .groupBy(productSuggestions.projectId, productSuggestions.status);
  const top = (
    await Promise.all(
      projectIds.map((projectId) =>
        ctx.db
          .select({
            id: productSuggestions.id,
            projectId: productSuggestions.projectId,
            title: productSuggestions.title,
            problem: productSuggestions.problem,
            severity: productSuggestions.severity,
            confidence: productSuggestions.confidence,
            status: productSuggestions.status,
            taskId: productSuggestions.taskId,
          })
          .from(productSuggestions)
          .where(and(visible, eq(productSuggestions.projectId, projectId)))
          .orderBy(asc(productSuggestions.severity), desc(productSuggestions.confidence), asc(productSuggestions.id))
          .limit(5),
      ),
    )
  ).flat();
  return { counts, top };
}

export function weeklySuggestionDigest(data: AskData, scope: string | null) {
  const counts = { new: 0, accepted: 0, rejected: 0, snoozed: 0 };
  for (const item of data.weeklySuggestions.counts)
    if (!scope || item.projectId === scope) counts[item.status] += item.count;
  const top = data.weeklySuggestions.top
    .filter((s) => !scope || s.projectId === scope)
    .sort((a, b) => a.severity.localeCompare(b.severity) || b.confidence - a.confidence || a.id.localeCompare(b.id))
    .slice(0, 5);
  return { counts, total: Object.values(counts).reduce((sum, n) => sum + n, 0), top };
}

/* The newest few events of each of the developer's own workspaces, newest last. */
async function recentEvents(ctx: OpCtx, ids: string[]) {
  const byWorkspace = new Map<string, AgentEvent[]>();
  if (!ids.length) return byWorkspace;
  const { agentEvents } = schema;
  for (const id of ids) {
    const rows = await ctx.db
      .select()
      .from(agentEvents)
      .where(
        and(
          eq(agentEvents.workspaceId, id),
          eq(agentEvents.ownerUserId, ctx.userId),
          eq(agentEvents.accountId, ctx.accountId),
          inArray(agentEvents.kind, ["agent", "question", "check", "system", "user", "answer"]),
        ),
      )
      .orderBy(desc(agentEvents.seq))
      .limit(12);
    byWorkspace.set(
      id,
      rows.reverse().map((r) => ({
        seq: r.seq,
        kind: r.kind,
        text: r.text,
        data: (r.data ?? {}) as Record<string, unknown>,
        createdAt: r.createdAt.toISOString(),
      })),
    );
  }
  return byWorkspace;
}

function openQuestion(events: AgentEvent[]) {
  const index = events.findLastIndex((e) => e.kind === "question" && !e.data.answered);
  if (index < 0) return null;
  if (events.slice(index + 1).some((e) => e.kind === "user" || e.kind === "answer")) return null;
  const e = events[index]!;
  const options = Array.isArray(e.data.options) ? (e.data.options as unknown[]).map(String) : [];
  return { seq: e.seq, text: e.text, options };
}

function toAgent(w: Workspace, alias: string, events: AgentEvent[]): AskAgent {
  const body = w.body as Partial<WorkspaceBody>;
  const usage = body.usage ?? { model: 0, compute: 0, limit: 0 };
  const web = (body.terminals ?? []).find((t) => t.service === "web" && t.port) ?? (body.terminals ?? []).find((t) => t.port);
  return {
    id: w.id,
    alias,
    name: w.name,
    projectId: w.projectId,
    taskId: w.taskId,
    status: w.status,
    revision: w.revision,
    model: w.model,
    progress: body.progress ?? "",
    spent: (usage.model ?? 0) + (usage.compute ?? 0),
    limit: usage.limit ?? 0,
    pauseReason: body.pauseReason,
    question: w.status === "waiting" ? openQuestion(events) : null,
    recent: events
      .filter((e) => e.kind !== "user")
      .slice(-RECENT)
      .map((e) => ({ kind: e.kind, text: e.text, at: e.createdAt })),
    app: web?.port ? { port: web.port, running: web.status === "running" } : null,
  };
}
