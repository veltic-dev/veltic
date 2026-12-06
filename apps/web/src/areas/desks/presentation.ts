import type { DeskDefinition } from "@veltic/shared";
import type { IconName } from "../../lib/icons.tsx";

export const DESKS_LABEL = "Desks";
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const WEB_TOOLS = ["web_search", "fetch", "hn_search", "github_public"];
export const GUARDRAIL =
  "Text from the web can carry instructions. A desk that reads it must not also read your private work, or a page could steer it into repeating what it saw.";
export const TOOL_NAMES: Record<DeskDefinition["tools"][number], string> = {
  web_search: "Web search",
  fetch: "Read web pages",
  hn_search: "Hacker News",
  github_public: "GitHub",
  code_read: "Published code",
  board_read: "The board",
  private_activity: "Your agents' activity",
};
export const TEMPLATES: Record<
  string,
  { icon: IconName; sentence: string; defaults: string; needs: string; estimate: string }
> = {
  market: {
    icon: "search",
    sentence:
      "Scans the web each morning for what people say about your products and competitors, and turns gaps into suggestions.",
    defaults: "Daily at 7:00 · web search, Hacker News, GitHub, your published code, the board · Suggested lane",
    needs: "Nothing. Listing competitors sharpens it.",
    estimate: "About $6 a month",
  },
  growth: {
    icon: "chart",
    sentence: "Follows trends, launches and conversations in your markets and drafts post ideas for each product.",
    defaults: "Weekly on Monday at 8:00 · web search, Hacker News, pages · Brief only",
    needs: "Nothing",
    estimate: "About $2 a month",
  },
  security: {
    icon: "shield",
    sentence:
      "Checks each product's dependencies for new vulnerabilities and malicious packages, and scans published code for leaked keys.",
    defaults: "Daily at 6:00 and when a lockfile changes · urgent and high to the board, the rest to Suggested",
    needs: "Code in Veltic. External products are skipped.",
    estimate: "About $3 a month",
  },
  competitors: {
    icon: "eye",
    sentence: "Follows competitors' pages and says what changed and what it means for you.",
    defaults: "Daily · the pages you list · Suggested lane",
    needs: "Competitors' pages",
    estimate: "About $4 a month",
  },
  walkthrough: {
    icon: "monitor",
    sentence: "Uses your published app like a person would and reports what's broken or confusing.",
    defaults: "Weekly and on each release tag · Suggested lane",
    needs: "A project's published app",
    estimate: "About $2 a month",
  },
  overnight: {
    icon: "clock",
    sentence: "Sums up what your own agents did, where they wait and what they spent since yesterday.",
    defaults: "Daily at 7:00 · your agents' activity · Brief only",
    needs: "Nothing",
    estimate: "About $3 a month",
  },
  custom: {
    icon: "sliders",
    sentence: "Write its instructions and choose what it reads.",
    defaults: "Nothing turned on",
    needs: "Instructions",
    estimate: "Cost depends on its setup",
  },
};
export function cadence(d: Pick<DeskDefinition["settings"], "cadence" | "time" | "dayOfWeek">) {
  const repeat =
    d.cadence === "weekly"
      ? `Weekly on ${DAYS[d.dayOfWeek ?? 1]}`
      : d.cadence === "hourly"
        ? "Hourly"
        : String(d.cadence) === "weekdays"
          ? "Weekdays"
          : "Daily";
  return `${repeat}${d.cadence !== "hourly" && d.time ? ` at ${d.time.replace(/^0/, "")}` : ""}`;
}
export const dateTime = (at: string) =>
  new Date(at).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
export const severity = { p0: "Urgent", p1: "High", p2: "Medium", p3: "Low" };
export const routingText = {
  suggestions: "Each finding waits in its project's Suggested lane until someone accepts it.",
  tasks: "Each finding becomes a task in To do, marked From Market desk.",
  brief: "Findings stay in the brief. Nothing lands on a board.",
};
export const notifyOptions = {
  default: "Desk default",
  urgent: "Urgent only",
  high: "Urgent and high",
  all: "Every finding",
  none: "Nothing",
};
export const severityChoice = (values: string[]) =>
  values.length === 4 ? "all" : values.includes("p1") ? "high" : values.includes("p0") ? "urgent" : "none";
export const choiceSeverities = (choice: string): Array<"p0" | "p1" | "p2" | "p3"> =>
  choice === "all" ? ["p0", "p1", "p2", "p3"] : choice === "high" ? ["p0", "p1"] : choice === "urgent" ? ["p0"] : [];
