import { Icon, type IconName } from "../../lib/icons.tsx";
import type { ProductImpact, ProductSuggestion, ProjectAgent } from "./data.ts";

export const AGENT_KINDS: Record<
  ProjectAgent["kind"],
  { name: string; shortName: string; icon: IconName; description: string; needs: string }
> = {
  walkthrough: {
    name: "Preview Walkthrough",
    shortName: "Walkthrough",
    icon: "eye",
    description: "Uses your published app like a person would and reports what's broken or confusing.",
    needs: "Needs nothing",
  },
  competitors: {
    name: "Competitor Watch",
    shortName: "Competitors",
    icon: "globe",
    description: "Follows competitors' pages and says what changed and what it means for you.",
    needs: "Needs URLs",
  },
  market: {
    name: "Market Scout",
    shortName: "Market",
    icon: "search",
    description: "Looks for gaps and opportunities in your market every week.",
    needs: "Needs topics",
  },
};
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const confidenceLabel = (n: number) => (n >= 0.8 ? "high" : n >= 0.5 ? "medium" : "low");
export { relativeTime as ageLabel } from "../../lib/format.ts";
export const dateLabel = (iso: string) =>
  new Date(iso).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" });
export const checkDateLabel = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
export function SeverityTag({ severity }: { severity: ProductSuggestion["severity"] }) {
  if (severity !== "p0" && severity !== "p1") return null;
  return (
    <span className={`product-tag ${severity === "p0" ? "warn" : ""}`}>
      <Icon name="flag" size={11} />
      {severity === "p0" ? "Urgent" : "High"}
    </span>
  );
}
export function ImpactTag({ impact }: { impact?: ProductImpact | undefined }) {
  if (!impact?.verdict) return null;
  const fixed = impact.verdict === "fixed";
  return (
    <span className={`product-tag ${fixed ? "healthy" : impact.verdict === "still happening" ? "warn" : ""}`}>
      <Icon name={fixed ? "checkCircle" : impact.verdict === "still happening" ? "alert" : "info"} size={12} />
      {fixed ? "Fixed · checked after 7 days" : impact.verdict === "still happening" ? "Still happening" : "Unclear"}
    </span>
  );
}
