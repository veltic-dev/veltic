import type { Workspace } from "@veltic/shared";
import { atLimit, isWaiting } from "../../shell/attention.ts";

/* Readings of your own workspaces the launcher summarises (mockups-mvp/lifecycle.js,
   environment.js): what's working, which app is up, and usage. */
export interface Terminal {
  id: string;
  name: string;
  repo: string;
  service?: string;
  port?: number;
  command?: string;
  status: string;
  lines: string[];
}
type Body = {
  terminals?: Terminal[];
  usage?: { model?: number; compute?: number; limit?: number };
  progress?: string;
};
const body = (w: Workspace) => w.body as Body;
export const terminalsOf = (w: Workspace) => body(w).terminals ?? [];
export const frontendOf = (w: Workspace) => terminalsOf(w).find((t) => t.service === "web" || t.port === 3000);
export const progressOf = (w: Workspace) => body(w).progress ?? "";
export const isWorking = (w: Workspace) => w.status === "running" || w.status === "starting";
export const appRunning = (w: Workspace) =>
  w.status !== "stopped" && w.status !== "starting" && frontendOf(w)?.status === "running";
export function usageOf(w: Workspace) {
  const u = body(w).usage ?? {};
  const model = Number(u.model) || 0;
  const compute = Number(u.compute) || 0;
  return { model, compute, limit: Number(u.limit) || 10, total: model + compute };
}
export function agentSummary(agents: Workspace[]) {
  const parts: string[] = [];
  const count = (label: string, fn: (w: Workspace) => boolean) => {
    const n = agents.filter(fn).length;
    if (n) parts.push(`${n} ${label}`);
  };
  const waiting = agents.filter(isWaiting).length;
  if (waiting) parts.push(`${waiting} ${waiting === 1 ? "needs" : "need"} your answer`);
  count("at limit", atLimit);
  count("working", isWorking);
  count("paused", (w) => w.status === "paused" && !atLimit(w));
  count("stopped", (w) => w.status === "stopped");
  return parts;
}
export function summaryStatus(agents: Workspace[]) {
  if (agents.some(isWaiting)) return "waiting";
  if (agents.some(atLimit)) return "failed";
  if (agents.some(isWorking)) return "running";
  return "stopped";
}
