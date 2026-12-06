import type { CompanionNeed, Workspace } from "@veltic/shared";
import { money } from "../../lib/format.ts";

const priority = { question: 0, failure: 1, limit: 2, review: 3 };
export const sortNeeds = (needs: CompanionNeed[]) => needs.toSorted((a, b) => priority[a.kind] - priority[b.kind]);
export const agentGroup = (status: Workspace["status"]) =>
  status === "running" || status === "starting" ? "Running" : status === "waiting" ? "Waiting for you" : "Stopped";
export const groupAgents = (agents: Workspace[]) =>
  (["Running", "Waiting for you", "Stopped"] as const).map((name) => ({
    name,
    agents: agents.filter((agent) => agentGroup(agent.status) === name),
  }));
export const budgetPercent = (spend: number, limit: number) =>
  limit > 0 ? Math.max(0, Math.min(100, (spend / limit) * 100)) : 0;
export const spendLabel = (spend: number, limit: number) => `${money(spend)} of $${Number(limit.toFixed(2))}`;
export { previewSandbox } from "../../lib/preview.ts";
export const HOME_SECTIONS = { ask: "Ask Veltic", working: "Working now", brief: "Morning brief", today: "Today pins" };
export type HomeSection = keyof typeof HOME_SECTIONS;
export function readHidden(value: string | null): HomeSection[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((id): id is HomeSection => typeof id === "string" && id in HOME_SECTIONS)
      : [];
  } catch {
    return [];
  }
}
