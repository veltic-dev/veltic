import type { AgentEvent, PlanItem } from "@veltic/shared";
import { activityOf } from "./tool-activity.tsx";

export const isPlanUpdate = (event: AgentEvent) =>
  event.kind === "plan" ||
  event.kind === "plan-update" ||
  event.kind === "plan_update" ||
  event.data.planUpdate === true ||
  Array.isArray(event.data.plan) ||
  ["plan", "update_plan", "mcp__veltic__plan"].includes(
    String(event.data.tool && (event.data.tool as { name?: string }).name),
  );

export const stepKey = (step: PlanItem, index: number) => step.id ?? `step-${index + 1}`;

export function stepSummary(event: AgentEvent) {
  const text = event.text.trim();
  if (
    event.kind !== "agent" ||
    !text ||
    text.length > 320 ||
    /[\n*#`|]|^\s*[-+>]|\[[^\]]+\]\(/.test(text) ||
    event.data.runningNow ||
    (Array.isArray(event.data.images) && event.data.images.length) ||
    text.split(/(?<=[.!?])\s+/).length > 2
  )
    return null;
  return text;
}

export interface ConversationRun {
  key: number;
  plan: PlanItem[];
  events: AgentEvent[];
  flatThrough?: number;
}

/* A saved plan receipt keeps completed requests grouped after the next request starts. */
export function conversationRuns(events: AgentEvent[], current?: PlanItem[], planFor?: number): ConversationRun[] {
  const runs: ConversationRun[] = [];
  let run: ConversationRun = { key: 0, plan: [], events: [] };
  for (const event of events) {
    if (
      event.kind === "user" &&
      typeof event.data.answers !== "number" &&
      !(current?.length && planFor && event.seq > planFor)
    ) {
      if (run.events.length) runs.push(run);
      run = { key: event.seq, plan: [], events: [] };
    }
    run.events.push(event);
    if (Array.isArray(event.data.plan)) {
      run.plan = planSnapshot(event.data.plan);
    }
  }
  if (run.events.length) runs.push(run);
  const target = planFor ? runs.find((item) => item.key === planFor) : runs.at(-1);
  if (target && current?.length) {
    const receipt = target.events.findLast((event) => Array.isArray(event.data.plan));
    if (
      receipt &&
      planSnapshot(receipt.data.plan)
        .map((step) => `${step.id}:${step.text}`)
        .join("|") !== current.map((step) => `${step.id}:${step.text}`).join("|")
    )
      target.flatThrough = receipt.seq;
    target.plan = current;
  }
  return runs;
}

function planSnapshot(value: unknown): PlanItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is PlanItem =>
      item &&
      typeof item === "object" &&
      typeof item.text === "string" &&
      ["pending", "in_progress", "doing", "done", "dropped"].includes(item.status),
  );
}

export function stepAssignments(run: ConversationRun): Map<number, string> {
  const assigned = new Map<number, string>();
  if (!run.plan.length) return assigned;
  let active: string | undefined;
  for (const event of run.events) {
    if (run.flatThrough && event.seq <= run.flatThrough) continue;
    if (Array.isArray(event.data.plan)) {
      const step = planSnapshot(event.data.plan).find((candidate) =>
        ["doing", "in_progress"].includes(candidate.status),
      );
      const index = step ? run.plan.findIndex((item) => (step.id ? item.id === step.id : item.text === step.text)) : -1;
      active = index >= 0 ? stepKey(run.plan[index]!, index) : undefined;
    }
    const activity = activityOf(event);
    const id = event.data.stepId ?? activity?.tool.stepId;
    const index = run.plan.findIndex((step, i) => id === stepKey(step, i) || id === step.text);
    if (index >= 0) assigned.set(event.seq, stepKey(run.plan[index]!, index));
    else if (!id && active && activity && !isPlanUpdate(event)) assigned.set(event.seq, active);
  }
  return assigned;
}

export function elapsedLabel(ms: number) {
  if (ms < 1000) return "<1 s";
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.floor(ms / 60_000)} min${ms % 60_000 >= 1000 ? ` ${Math.floor((ms % 60_000) / 1000)} s` : ""}`;
}
