import type { AgentEvent } from "@veltic/shared";
import { useEffect, useState } from "react";

/* New agent output arrives like live work: a short think, then streamed text. Only entries
   added while the page is open are revealed; history and reduced-motion users see complete
   text at once (mockups-mvp/workspace.js revealPlan, kept per page like its ui.reveals). */
const THINK = 700;
export interface RevealItem {
  start: number;
  stream: number;
  end: number;
  thinking?: boolean;
}
interface Plan {
  count: number;
  items: Map<number, RevealItem>;
  end: number;
}
const plans = new Map<string, Plan>();
const clock = () => Date.now();
const reduced = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches ||
  document.documentElement.classList.contains("st-reduce-motion");

/* Extends a workspace's plan with events that arrived since it was last seen. */
function planFor(key: string, events: AgentEvent[]) {
  const plan = plans.get(key);
  if (!plan || reduced()) {
    const fresh = { count: events.length, items: new Map<number, RevealItem>(), end: 0 };
    plans.set(key, fresh);
    return fresh;
  }
  if (events.length <= plan.count) return plan;
  const t = clock();
  let cursor = Math.max(t, plan.end);
  if (events[plan.count]?.kind === "user") {
    for (const item of plan.items.values()) {
      item.start = Math.min(item.start, t);
      item.stream = Math.min(item.stream, t);
      item.end = Math.min(item.end, t);
    }
    cursor = t;
  }
  let afterUser = false;
  for (const e of events.slice(plan.count)) {
    if (e.kind === "tool" || e.kind === "command") continue;
    if (e.kind === "user") {
      plan.items.set(e.seq, { start: cursor, stream: cursor, end: cursor });
      afterUser = true;
      continue;
    }
    if (e.kind === "agent" || e.kind === "question" || e.kind === "work") {
      const stream = cursor + (afterUser ? THINK : 320);
      const length = e.kind === "question" ? 0 : Math.min(1500, Math.max(360, e.text.length * 12));
      plan.items.set(e.seq, { start: cursor, stream, end: stream + length, thinking: true });
      cursor = stream + length + 140;
    } else {
      plan.items.set(e.seq, { start: cursor + 120, stream: cursor + 120, end: cursor + 120 });
      cursor += 260;
    }
    afterUser = false;
  }
  plan.end = cursor;
  plan.count = events.length;
  return plan;
}

export function forgetReveal(key: string) {
  plans.delete(key);
}

export function useReveal(key: string, events: AgentEvent[] | undefined) {
  const plan = events ? planFor(key, events) : undefined;
  const end = plan?.end ?? 0;
  const [now, setNow] = useState(clock);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const current = clock();
      setNow(current);
      if (current < end) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [end]);
  return { items: plan?.items ?? new Map<number, RevealItem>(), now, busy: end > now };
}

/* The visible part of a streaming message, cut at a word boundary. */
export function revealText(text: string, item: RevealItem, now: number) {
  const share = Math.min(1, (now - item.stream) / Math.max(1, item.end - item.stream));
  if (share >= 1) return text;
  const cut = Math.round(text.length * share);
  const space = text.lastIndexOf(" ", cut);
  return text.slice(0, space > 0 ? space : cut);
}
