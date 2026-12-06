import { useQueries, useQuery } from "@tanstack/react-query";
import type { AgentEvent, TeammateHandoff, Workspace } from "@veltic/shared";
import { useReviewAttention } from "../areas/board/open.tsx";
import { trpc } from "../lib/api.ts";
import { money, plural } from "../lib/format.ts";
import { limitPause } from "../areas/agents/limit-state.ts";
import { usePeople, useProjects } from "../lib/session.ts";
import { isKeysQuestion, secretRequest, secretRequests } from "../areas/secrets/question.tsx";
// Morning brief: urgent findings are attention, not a notification inbox.
import { useMorningBrief, useVisibleDesks } from "../areas/desks/data.ts";
import { useDeskDeliveryPreferences } from "../areas/desks/delivery-data.ts";

/* What needs the signed-in developer (mockups-mvp/lifecycle.js attentionItems): their own
   agents' questions and limits, and snapshots others shared for their review (from the
   board). The launcher lists them under Needs you; inside a project the top bar shows the
   same items as chips. */
export type AttentionKind = "question" | "limit" | "review" | "handoff" | "desk" | "secret";
export interface AttentionItem {
  kind: AttentionKind;
  title: string;
  detail: string;
  projectId: string;
  to: string;
  params: Record<string, string>;
  search?: Record<string, string>;
  action: string;
  secretName?: string;
  handoff?: TeammateHandoff;
  key?: string;
  projectName?: string;
}
type Body = {
  pauseReason?: string;
  progress?: string;
  answered?: Record<string, string>;
  usage?: { model?: number; compute?: number };
};

/* The last question nobody has answered yet: no reply after it. */
export function openQuestion(events: AgentEvent[] | undefined) {
  if (!events) return undefined;
  const index = events.findLastIndex((e) => e.kind === "question" && !e.data.answered);
  if (index < 0) return undefined;
  return events.slice(index + 1).some((e) => e.kind === "user" || e.kind === "answer") ? undefined : events[index];
}
export const isWaiting = (w: Workspace) =>
  w.status === "waiting" || Boolean((w.body as { question?: string }).question);
export const atLimit = (w: Workspace) => w.status === "paused" && (w.body as Body).pauseReason === "limit";

export function useAttention(projectId?: string): Array<AttentionItem & { key: string; projectName: string }> {
  const mine = useQuery(trpc.agents.listMine.queryOptions({}));
  const reviews = useReviewAttention(projectId);
  const projects = useProjects();
  const { me, person } = usePeople();
  const morning = useMorningBrief();
  const desks = useVisibleDesks();
  const delivery = useDeskDeliveryPreferences();
  const scopedProjects = (projects.data ?? []).filter((p) => !projectId || p.id === projectId);
  const handoffs = useQueries({
    queries: scopedProjects.map((p) => ({
      ...trpc.collaboration.handoffs.queryOptions({ projectId: p.id }),
      refetchInterval: false as const,
    })),
  });
  const received = handoffs.flatMap((query) =>
    (query.data ?? []).filter((h) => h.recipientUserId === me?.userId && h.status === "pending"),
  );
  const tasks = useQueries({
    queries: scopedProjects.map((p) => ({
      ...trpc.board.listTasks.queryOptions({ projectId: p.id }),
      enabled: received.some((handoff) => handoff.projectId === p.id),
      refetchInterval: false as const,
    })),
  });
  const waiting = (mine.data ?? []).filter(isWaiting);
  const events = useQueries({
    queries: waiting.map((w) => trpc.agents.events.queryOptions({ workspaceId: w.id, after: 0 })),
  });
  const handoffReviews = useQueries({
    queries: received.map((h) => ({
      ...trpc.board.getReview.queryOptions({ shareId: h.shareId }),
      refetchInterval: false as const,
    })),
  });
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? "";
  const items: Array<AttentionItem & { key: string; projectName: string }> = [];
  // Morning brief. The server has already removed inaccessible products and private drafts.
  for (const finding of morning.data?.urgent ?? []) {
    if (projectId && finding.product.projectId !== projectId) continue;
    const desk = desks.data.find((candidate) => candidate.id === finding.deskId);
    const override = delivery.data?.deskOverrides?.[finding.deskId] ?? "default";
    const notifyUrgent =
      override !== "nothing" && (override !== "default" || desk?.notifySeverities?.includes("p0") !== false);
    if (!projectId && !notifyUrgent) continue;
    items.push({
      kind: "desk",
      key: `desk-${finding.id}`,
      projectId: finding.product.projectId ?? "",
      projectName: finding.product.name,
      title: `Urgent from ${finding.deskName}`,
      detail: finding.finding.title,
      action: "Open",
      to: "/settings/$scope/$section",
      params: { scope: desk?.scope ?? "personal", section: "desks" },
      search: {
        ...(desk?.projectId ? { id: desk.projectId } : {}),
        desk: finding.deskId,
        view: "briefs",
        run: finding.runId,
        item: finding.id,
      },
    });
  }
  for (const w of mine.data ?? []) {
    if (projectId && w.projectId !== projectId) continue;
    const body = w.body as Body;
    const common = {
      projectId: w.projectId,
      projectName: projectName(w.projectId),
      to: "/agents/$agentId",
      params: { agentId: w.id },
    };
    if (isWaiting(w)) {
      const workspaceEvents = events[waiting.indexOf(w)]?.data;
      const question =
        workspaceEvents?.findLast(
          (event) =>
            event.kind === "question" && isKeysQuestion(event) && body.answered?.[String(event.seq)] === undefined,
        ) ?? openQuestion(workspaceEvents);
      const secret = secretRequest(question);
      items.push({
        ...common,
        key: `q-${w.id}`,
        kind: isKeysQuestion(question) ? "secret" : "question",
        title: secret
          ? `${projectName(w.projectId)} needs ${secretRequests(question).length} ${secretRequests(question).length === 1 ? "key" : "keys"}`
          : isKeysQuestion(question)
            ? `${projectName(w.projectId)} needs network access`
            : `${w.name} needs your answer`,
        detail: secret?.why ?? question?.text ?? body.progress ?? "Waiting for your answer",
        action: isKeysQuestion(question) ? "Open keys" : "Answer",
        ...(isKeysQuestion(question) ? { search: { do: "keys" } } : {}),
        ...(secret ? { secretName: secret.name } : {}),
      });
    }
    if (atLimit(w))
      items.push({
        ...common,
        key: `l-${w.id}`,
        kind: "limit",
        title:
          limitPause(w) === "shortfall"
            ? `${w.name} needs a higher limit for its next model call`
            : `${w.name} reached its spending limit`,
        detail: `${money((body.usage?.model ?? 0) + (body.usage?.compute ?? 0))} used. Raise the limit or leave it paused; app processes keep running.`,
        action: "Open",
      });
  }
  for (const r of reviews)
    if (!projectId || r.projectId === projectId)
      items.push({ ...r, key: `r-${r.search.task}`, projectName: projectName(r.projectId) });
  for (const [i, query] of handoffs.entries())
    for (const handoff of query.data ?? []) {
      if (handoff.recipientUserId !== me?.userId || handoff.status !== "pending") continue;
      const task = tasks[i]?.data?.find(
        (candidate) => candidate.id === handoffReviews[received.findIndex((h) => h.id === handoff.id)]?.data?.taskId,
      );
      items.push({
        kind: "handoff",
        key: `h-${handoff.id}`,
        projectId: handoff.projectId,
        projectName: projectName(handoff.projectId),
        title: `${person(handoff.senderUserId)?.name ?? "A teammate"} handed you ${task?.title ?? "changes"}`,
        detail: `${plural(handoff.changes.length, "published file")} and an approved summary`,
        action: "Start my agent",
        handoff,
        to: "/projects/$projectId",
        params: { projectId: handoff.projectId },
      });
    }
  return items;
}
