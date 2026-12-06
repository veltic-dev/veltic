import { useEffect, useState, type CSSProperties } from "react";
import { Icon } from "../../lib/icons.tsx";
import { useMe } from "../../lib/session.ts";
import { TEMPLATES } from "../desks/presentation.ts";
import { useProjectAgents, type ProductSuggestion } from "./data.ts";
import { AGENT_KINDS, ageLabel, confidenceLabel, SeverityTag } from "./presentation.tsx";
import { ProductShot, useOpenSuggestion } from "./suggestion.tsx";

type LaneState = { expanded: boolean; seen: string };
const readLane = (key: string): LaneState => {
  try {
    const stored = JSON.parse(localStorage.getItem(key) ?? "null");
    return { expanded: stored?.expanded === true, seen: typeof stored?.seen === "string" ? stored.seen : "" };
  } catch {
    return { expanded: false, seen: "" };
  }
};
export function useSuggestedLane(projectId: string, suggestions: ProductSuggestion[]) {
  const me = useMe().data;
  const key = `veltic:suggested:${me?.accountId}:${me?.userId}:${projectId}`;
  const [saved, setSaved] = useState(() => ({ key, ...readLane(key) }));
  const state = saved.key === key ? saved : { key, ...readLane(key) };
  const toggle = (expanded = !state.expanded) => {
    const next = {
      expanded,
      seen:
        expanded || state.expanded
          ? suggestions.reduce((last, row) => (row.updatedAt > last ? row.updatedAt : last), state.seen)
          : state.seen,
    };
    setSaved({ key, ...next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* A blocked preference store leaves this session usable. */
    }
  };
  return {
    expanded: state.expanded,
    hasNew: !state.expanded && suggestions.some((s) => s.updatedAt > state.seen),
    toggle,
  };
}

export function SuggestedLane({
  projectId,
  suggestions,
  count,
  expanded,
  hasNew,
  onToggle,
}: {
  projectId: string;
  suggestions: ProductSuggestion[];
  count: number;
  expanded: boolean;
  hasNew: boolean;
  onToggle: () => void;
}) {
  const agents = useProjectAgents(projectId);
  const open = useOpenSuggestion(projectId);
  const [entered, setEntered] = useState(false);
  const entering = expanded && !entered;
  useEffect(() => {
    if (!expanded || entered) return;
    const timer = setTimeout(() => setEntered(true), 900);
    return () => clearTimeout(timer);
  }, [expanded, entered]);
  return (
    <section
      className={`kanban-column product-lane${expanded ? " expanded" : ""}`}
      aria-label="Suggested"
      id="suggested-lane"
    >
      <button
        className="product-lane-toggle"
        aria-label={`${expanded ? "Collapse" : "Expand"} Suggested (${count})${hasNew ? ", new suggestions" : ""}`}
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="product-lane-label">Suggested</span>
        <span className="product-lane-count">
          <span className="column-count">{count}</span>
          {hasNew && <span className="dot product-new" />}
        </span>
        <Icon name={expanded ? "chevronD" : "chevronR"} size={13} />
      </button>
      <div className={`product-lane-cards${expanded ? "" : " collapsed"}`}>
        {!suggestions.length && <div className="board-empty">No matching suggestions</div>}
        {suggestions.map((row, i) => {
          const agent = agents.data?.find((a) => a.id === row.agentId);
          const kind = AGENT_KINDS[agent?.kind ?? row.agentKind ?? "walkthrough"];
          const deskName = row.agentName ?? agent?.name ?? kind.name;
          const shortName =
            row.deskScope && deskName !== kind.name
              ? row.deskTemplate === "overnight" && deskName === "Overnight digest"
                ? "Digest"
                : deskName.replace(/ desk$/i, "")
              : kind.shortName;
          const shots = row.evidence.filter((e) => e.kind === "screenshot" && e.shotId).slice(0, 2);
          const sources = row.evidence.filter((e) => e.url);
          const metric = row.evidence.find((e) => e.kind === "metric");
          return (
            <article
              key={row.id}
              className={`task-card spotlight product-suggestion-card${entering ? " enter-item" : ""}`}
              style={entering ? ({ "--i": Math.min(i, 8) } as CSSProperties) : undefined}
              aria-label={`Suggestion: ${row.title}`}
              onClick={(e) => !(e.target as Element).closest("button, a") && void open(row.id)}
            >
              <SeverityTag severity={row.severity} />
              <h2>
                <button onClick={() => void open(row.id)}>{row.title}</button>
              </h2>
              <p className="product-card-problem">{row.problem}</p>
              <div className="product-card-evidence">
                {shots.length ? (
                  shots.map((e) => <ProductShot key={e.shotId} shotId={e.shotId!} caption={e.note} thumbnail />)
                ) : metric ? (
                  <span className="product-tag">
                    {metric.note
                      .replace(/^Scripted fixture:\s*/i, "")
                      .split(" (")[0]
                      ?.replace(":", "")}
                  </span>
                ) : (
                  <span>
                    <Icon name="link" size={12} />
                    {sources.length || row.evidence.length}{" "}
                    {(sources.length || row.evidence.length) === 1 ? "source" : "sources"}
                  </span>
                )}
              </div>
              <div className="task-card-footer product-card-footer">
                <span title={agent?.name ?? row.agentName ?? kind.name}>
                  <Icon name={(row.deskTemplate && TEMPLATES[row.deskTemplate]?.icon) || kind.icon} size={12} />
                  {shortName}
                  {row.deskScope === "organization" && row.deskOrganizationName
                    ? ` · ${row.deskOrganizationName}`
                    : ""}{" "}
                  · {confidenceLabel(row.confidence)}
                </span>
                <time dateTime={row.createdAt}>{ageLabel(row.createdAt)}</time>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
