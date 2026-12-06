import type { AgentEvent, WorkspaceBody } from "@veltic/shared";

/* Small shared helpers for the agents area (mockups-mvp/lifecycle.js usageOf and friends). */
export { money } from "../../lib/format.ts";

export function usageOf(body: Pick<WorkspaceBody, "usage">) {
  const usage = body.usage ?? { model: 0, compute: 0, limit: 10 };
  const model = Number(usage.model) || 0;
  const compute = Number(usage.compute) || 0;
  return { model, compute, limit: Number(usage.limit) || 10, total: model + compute };
}
export function usageLevel(body: Pick<WorkspaceBody, "usage">) {
  const u = usageOf(body);
  if (u.total >= u.limit) return "limit";
  if (u.total / u.limit >= 0.8) return "warn";
  return "";
}

/* An event's clock time: the mockups' seeded time, else when it was recorded. */
export function timeOf(e: AgentEvent) {
  if (typeof e.data.time === "string") return e.data.time;
  const d = new Date(e.createdAt);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

/* The open question: the latest question without an answer recorded in the body. */
export function openQuestion(events: AgentEvent[], body: Pick<WorkspaceBody, "answered">) {
  const answered = body.answered ?? {};
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.kind === "question" && !(String(e.seq) in answered)) return e;
  }
  return undefined;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
