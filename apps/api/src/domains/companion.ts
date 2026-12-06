import { schema } from "@veltic/db";
import { contracts, companionProject, type CompanionNeed, type Workspace, type WorkspaceBody } from "@veltic/shared";
import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import { op } from "../op.ts";
import { asQuery, t } from "../procedures.ts";
import { accountOps } from "./account.ts";
import { projectOps } from "./projects.ts";
import { agentOps } from "./agents.ts";
import { boardOps } from "./board.ts";
import { deskOps } from "./desks.ts";

const working = (w: Workspace) => w.status === "starting" || w.status === "running";
const waiting = (w: Workspace) => w.status === "waiting" || Boolean(w.body.question);
const bodyOf = (w: Workspace) => w.body as unknown as WorkspaceBody;
const agentOf = (w: Workspace) => ({ id: w.id, name: w.name, status: w.status, revision: w.revision });

export const companionOps = {
  home: op(contracts.companionHome, async (ctx) => {
    const [projects, overview, agents, reviews, morning, me] = await Promise.all([
      projectOps.listProjects.run(ctx, {}),
      projectOps.overview.run(ctx, {}),
      agentOps.listWorkspaces.run(ctx, {}),
      boardOps.reviewsWaiting.run(ctx, {}),
      deskOps.morning.run(ctx, {}),
      accountOps.me.run(ctx, {}),
    ]);
    const projectOf = (id: string) => companionProject.parse(projects.find((p) => p.id === id));
    const needsYou: CompanionNeed[] = [];
    for (const w of agents) {
      const body = bodyOf(w);
      const common = {
        project: projectOf(w.projectId),
        agent: agentOf(w),
        task: null,
        options: [],
        seq: null,
        workspaceRevision: w.revision,
        reviewId: null,
        requiresSecureInput: false,
        occurredAt: w.updatedAt,
      };
      if (waiting(w)) {
        // Read only a sequence from SQL, then use the normal authorized, redacted event reader.
        const [latest] = await ctx.db
          .select({ seq: schema.agentEvents.seq })
          .from(schema.agentEvents)
          .where(
            and(
              eq(schema.agentEvents.accountId, ctx.accountId),
              eq(schema.agentEvents.ownerUserId, ctx.userId),
              eq(schema.agentEvents.workspaceId, w.id),
              eq(schema.agentEvents.kind, "question"),
              Object.keys(body.answered ?? {}).length
                ? notInArray(
                    schema.agentEvents.seq,
                    Object.keys(body.answered ?? {})
                      .map(Number)
                      .filter(Number.isFinite),
                  )
                : undefined,
              sql`coalesce(${schema.agentEvents.data}->>'answered', '') in ('', 'false')`,
            ),
          )
          .orderBy(desc(schema.agentEvents.seq))
          .limit(1);
        const events = latest ? await agentOps.listEvents.run(ctx, { workspaceId: w.id, after: latest.seq - 1 }) : [];
        const question = events[0];
        if (question && !question.data.answered && body.answered?.[String(question.seq)] === undefined) {
          const secure = question.data.kind === "secret";
          needsYou.push({
            ...common,
            kind: "question",
            text: question.text,
            occurredAt: question.createdAt,
            seq: question.seq,
            options: secure
              ? []
              : Array.isArray(question.data.options)
                ? question.data.options.filter((o): o is string => typeof o === "string")
                : [],
            requiresSecureInput: secure,
          });
        }
      }
      if (w.status === "failed" || body.product?.phase === "failed")
        needsYou.push({ ...common, kind: "failure", text: body.progress || "This agent needs attention." });
      if (w.status === "paused" && body.pauseReason === "limit")
        needsYou.push({ ...common, kind: "limit", text: body.progress || "This agent reached its spending limit." });
    }
    for (const review of reviews) {
      const [record] = await ctx.db
        .select({ createdAt: schema.sharedChanges.createdAt })
        .from(schema.sharedChanges)
        .where(and(eq(schema.sharedChanges.id, review.id), eq(schema.sharedChanges.accountId, ctx.accountId)));
      if (!record) continue;
      needsYou.push({
        kind: "review",
        project: projectOf(review.projectId),
        agent: null,
        task: { id: review.taskId, key: review.taskKey, title: review.taskTitle },
        text: `${review.authorName} shared ${review.taskTitle} for review.`,
        occurredAt: record.createdAt.toISOString(),
        options: [],
        seq: null,
        workspaceRevision: null,
        reviewId: review.id,
        ...(review.rubricSummary ? { rubricSummary: review.rubricSummary } : {}),
        requiresSecureInput: false,
      });
    }
    const order = { question: 0, failure: 1, limit: 2, review: 3 };
    needsYou.sort((a, b) => order[a.kind] - order[b.kind]);
    return {
      needsYou,
      workingNow: agents.filter(working).map((w) => {
        const body = bodyOf(w);
        return {
          ...agentOf(w),
          project: projectOf(w.projectId),
          currentPlanStep:
            body.live?.plan?.find((s) => ["in_progress", "doing"].includes(s.status))?.text ?? body.progress ?? null,
          spend: (body.usage?.model ?? 0) + (body.usage?.compute ?? 0),
          limit: body.usage?.limit ?? 10,
        };
      }),
      brief: {
        newCount: morning.deskCounts.reduce((n, d) => n + d.newCount, 0),
        stillOpenCount: morning.deskCounts.reduce((n, d) => n + d.stillOpenCount, 0),
        items: morning.groups.flatMap((g) => g.items).slice(0, 5),
      },
      today: (me.prefs.today ?? [])
        .filter((id) => projects.some((p) => p.id === id))
        .map((id) => {
          const mine = agents.filter((w) => w.projectId === id);
          return {
            project: projectOf(id),
            facts: {
              needsYou: needsYou.filter((n) => n.project.id === id).length,
              working: mine.filter(working).length,
              waiting: mine.filter(waiting).length,
              appsRunning: mine.filter(
                (w) =>
                  !["stopped", "starting"].includes(w.status) &&
                  bodyOf(w).terminals?.some(
                    (terminal) =>
                      (terminal.service === "web" || terminal.port === 3000) && terminal.status === "running",
                  ),
              ).length,
              openTasks: overview.find((p) => p.projectId === id)?.openTasks ?? 0,
            },
          };
        }),
    };
  }),
};
export const companionRouter = t.router({ home: asQuery(companionOps.home) });
