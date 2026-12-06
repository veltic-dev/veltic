import type { ContractOutput, contracts, DeskDefinition } from "@veltic/shared";
import { useState } from "react";
import { money, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { DiffLines } from "../board/diff.tsx";
import { lineDiff } from "../agents/diff.tsx";
import { StField } from "../settings/parts.tsx";
import { useDeskVersions, type Desk } from "./data.ts";
import { cadence, dateTime, severity, TOOL_NAMES } from "./presentation.ts";
export type DeskVersion = ContractOutput<typeof contracts.deskVersions>[number];
type Change = { field: string; before: unknown; after: unknown };
function changes(before: unknown, after: unknown, field = ""): Change[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    const a = before as Record<string, unknown>;
    const b = after as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) =>
      changes(a[key] ?? null, b[key] ?? null, field ? `${field}.${key}` : key),
    );
  }
  return [{ field, before, after }];
}
const labels: Record<string, string> = {
  instructions: "Instructions",
  model: "Model",
  tools: "Reads",
  "coverage.allProjects": "All projects",
  "coverage.projectIds": "Covers",
  "coverage.externalProducts": "External products",
  "sources.queries": "Search topics",
  "sources.urls": "Pages",
  "sources.githubRepositories": "GitHub repositories",
  "settings.cadence": "Repeat",
  "settings.dayOfWeek": "Day",
  "settings.time": "At",
  "settings.timezone": "Time zone",
  "settings.perRun": "Each run stops at",
  "settings.monthlyCap": "Each month pauses at",
  triggers: "When it runs",
  "routing.to": "Findings go to",
  "routing.rules": "Urgent findings",
  "routing.maxItems": "Items per brief",
  "delivery.severities": "Notify members about",
  cadenceMultiplier: "Cadence multiplier",
};
const text = (value: unknown) =>
  value === null || value === undefined
    ? "None"
    : typeof value === "boolean"
      ? value
        ? "On"
        : "Off"
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
const destinations = { suggestions: "Suggested lane", tasks: "Board", brief: "Brief only" };
const severityRanges = {
  p0: "Urgent only",
  p1: "Urgent and high",
  p2: "Medium and above",
  p3: "Every finding",
};
const engines = {
  walkthrough: "Preview Walkthrough",
  research: "Web research",
  security: "Security checks",
  digest: "Your agents' activity",
};
const triggers = {
  schedule: "On schedule",
  main_merge: "Merges to main",
  lockfile_change: "Lockfile changes on main",
  release_tag: "Release tags",
};
function fieldText(field: string, value: unknown) {
  if (field === "routing.to") return destinations[value as keyof typeof destinations] ?? text(value);
  if (field === "settings.perRun" || field === "settings.monthlyCap") return money(Number(value));
  if (field === "triggers")
    return (value as DeskDefinition["triggers"]).map((trigger) => triggers[trigger]).join(" · ") || "None";
  if (field === "delivery.severities") {
    const values = value as DeskDefinition["delivery"]["severities"];
    if (!values.length) return "Nothing";
    if (values.length === 4) return "Every finding";
    if (values.length === 1 && values[0] === "p0") return "Urgent only";
    if (values.length === 2 && values.includes("p0") && values.includes("p1")) return "Urgent and high";
    return values.map((key) => severity[key]).join(" · ");
  }
  if (field === "routing.rules")
    return (
      (value as DeskDefinition["routing"]["rules"])
        .map((rule) => {
          const when = [
            rule.when.severityAtLeast ? severityRanges[rule.when.severityAtLeast] : null,
            rule.when.engine ? engines[rule.when.engine] : null,
          ].filter(Boolean);
          return `${when.join(" · ") || "Every finding"} to ${destinations[rule.to]}`;
        })
        .join("; ") || "Off"
    );
  return text(value);
}
export function DeskComparison({
  before,
  after,
  beforeLabel,
  afterLabel,
  onBack,
}: {
  before: DeskDefinition;
  after: DeskDefinition;
  beforeLabel: string;
  afterLabel: string;
  onBack: () => void;
}) {
  const projects = useProjects().data ?? [];
  const raw = changes(before, after);
  const scheduleChanged = raw.some((row) =>
    ["settings.cadence", "settings.dayOfWeek", "settings.time"].includes(row.field),
  );
  const diff = raw.filter(
    (row) => !scheduleChanged || !["settings.cadence", "settings.dayOfWeek", "settings.time"].includes(row.field),
  );
  if (scheduleChanged)
    diff.push({ field: "When it runs", before: cadence(before.settings), after: cadence(after.settings) });
  const leaves = (value: unknown): number =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.values(value).reduce<number>((n, v) => n + leaves(v), 0)
      : 1;
  const unchanged = leaves(before) - raw.length;
  const human = (field: string, value: unknown) =>
    field === "coverage.externalProducts" && value && typeof value === "object"
      ? [(value as { name: string }).name, (value as { url: string }).url, (value as { notes?: string }).notes]
          .filter(Boolean)
          .join(" · ")
      : field === "tools"
        ? (TOOL_NAMES[value as keyof typeof TOOL_NAMES] ?? text(value))
        : field === "coverage.projectIds"
          ? (projects.find((p) => p.id === value)?.name ?? "Project")
          : text(value);
  return (
    <div className="desk-comparison">
      <button className="link-button product-back" onClick={onBack}>
        <Icon name="arrowL" size={12} />
        Back
      </button>
      <h3>
        Compare {beforeLabel} with {afterLabel}
      </h3>
      {!diff.length && <p className="meta">No changes between these versions.</p>}
      {diff.map((row) => (
        <section className="desk-change" key={row.field}>
          <h4>{labels[row.field] ?? row.field.replaceAll(".", " · ")}</h4>
          {row.field === "instructions" ? (
            <DiffLines
              rows={lineDiff(String(row.before ?? ""), String(row.after ?? "")).map((line) => ({
                ...line,
                old: line.old ?? null,
                new: line.new ?? null,
              }))}
              label="Instruction changes"
            />
          ) : Array.isArray(row.before) &&
            Array.isArray(row.after) &&
            (row.field === "tools" || row.field.startsWith("coverage.") || row.field.startsWith("sources.")) ? (
            <div className="desk-change-chips">
              {row.before
                .filter((value) => !(row.after as unknown[]).some((v) => JSON.stringify(v) === JSON.stringify(value)))
                .map((value, i) => (
                  <span className="product-tag desk-removed" key={`del-${i}`}>
                    - {human(row.field, value)}
                  </span>
                ))}
              {row.after
                .filter((value) => !(row.before as unknown[]).some((v) => JSON.stringify(v) === JSON.stringify(value)))
                .map((value, i) => (
                  <span className="product-tag desk-added" key={`add-${i}`}>
                    + {human(row.field, value)}
                  </span>
                ))}
            </div>
          ) : (
            <div className="desk-before-after">
              <span>{fieldText(row.field, row.before)}</span>
              <span aria-label="changes to">→</span>
              <span>{fieldText(row.field, row.after)}</span>
            </div>
          )}
        </section>
      ))}
      <p className="meta">{plural(Math.max(0, unchanged), "field")} unchanged</p>
    </div>
  );
}
export function DeskHistory({
  desk,
  onTry,
  onUse,
  onProposal,
  busy,
}: {
  desk: Desk;
  onTry: (version: DeskVersion) => void;
  onUse: (version: DeskVersion) => void;
  onProposal: (id: string) => void;
  busy: boolean;
}) {
  const versions = useDeskVersions(desk.id);
  const me = useMe().data;
  const [compare, setCompare] = useState<{ before: string; after: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  if (versions.isPending)
    return (
      <p className="meta" role="status">
        Loading history…
      </p>
    );
  if (versions.isError)
    return (
      <div role="alert">
        <p>History could not load.</p>
        <button className="button" onClick={() => void versions.refetch()}>
          Try again
        </button>
      </div>
    );
  const all = versions.data;
  if (compare) {
    const before = all.find((v) => v.id === compare.before);
    const after = all.find((v) => v.id === compare.after);
    if (before && after)
      return (
        <>
          <div className="desk-compare-selects">
            <StField label="Compare version">
              <select value={compare.before} onChange={(e) => setCompare({ ...compare, before: e.target.value })}>
                {all.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number}
                  </option>
                ))}
              </select>
            </StField>
            <StField label="With version">
              <select value={compare.after} onChange={(e) => setCompare({ ...compare, after: e.target.value })}>
                {all.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number}
                  </option>
                ))}
              </select>
            </StField>
          </div>
          <DeskComparison
            before={before.definition}
            after={after.definition}
            beforeLabel={`v${before.number}`}
            afterLabel={`v${after.number}`}
            onBack={() => setCompare(null)}
          />
        </>
      );
  }
  return (
    <div className="desk-history">
      <p className="st-intro">Saving makes a version. The version in use applies from the next run.</p>
      {all.length === 1 && <p className="notice">v1 is the only version. Saving changes makes the next one.</p>}
      <ol className="desk-version-list">
        {all.map((version) => {
          const active = version.id === desk.activeVersionId;
          const draft =
            !active &&
            (version.number > desk.activeVersionNumber || (version.draftRunCount > 0 && !version.runCount)) &&
            !version.activationEvents.length;
          return (
            <li key={version.id}>
              <div className="desk-version-heading">
                <strong>v{version.number}</strong>
                {active ? (
                  <span className="product-tag desk-added">
                    <span className="dot" />
                    In use
                  </span>
                ) : draft ? (
                  <span className="product-tag desk-draft">Draft</span>
                ) : null}
                <span className="meta">
                  {version.authorName} · {dateTime(version.createdAt)}
                </span>
              </div>
              {version.proposalId && !version.note?.startsWith("Proposed by the desk") && (
                <p className="meta">Proposed by the desk</p>
              )}
              {version.note && <p>{version.note}</p>}
              {version.proposalId && desk.canManage && (
                <button className="link-button" onClick={() => onProposal(version.proposalId!)}>
                  View proposal
                </button>
              )}
              <p className="meta">
                {version.runCount || version.findingCount ? (
                  <>
                    {plural(version.runCount, "run")} · {version.usedCount} of {plural(version.findingCount, "finding")}{" "}
                    used
                  </>
                ) : (
                  "Not used yet"
                )}
                {version.draftRunCount > 0 && ` · ${plural(version.draftRunCount, "draft run")}`}
              </p>
              {version.draftEditors.map((editor) => (
                <p className="meta" key={editor.userId}>
                  Only {editor.userId === me?.userId ? "you" : editor.name} can see{" "}
                  {editor.userId === me?.userId ? "this" : "this draft run's"} brief.
                </p>
              ))}
              <div className="desk-version-actions">
                <button
                  className="button small ghost"
                  onClick={() => setCompare({ before: desk.activeVersionId ?? version.id, after: version.id })}
                >
                  Compare
                </button>
                {desk.canManage && (
                  <>
                    <button className="button small ghost" disabled={busy} onClick={() => onTry(version)}>
                      Try
                    </button>
                    {!active && (
                      <button className="button small" disabled={busy} onClick={() => setConfirm(version.id)}>
                        {version.number < desk.activeVersionNumber
                          ? `Roll back to v${version.number}`
                          : `Use v${version.number}`}
                      </button>
                    )}
                  </>
                )}
              </div>
              {confirm === version.id && (
                <div className="notice desk-version-confirm">
                  <p>
                    Use v{version.number} again? It replaces v{desk.activeVersionNumber} from the next run. v
                    {desk.activeVersionNumber} stays in history.
                  </p>
                  <button className="button small" ref={(el) => el?.focus()} onClick={() => setConfirm(null)}>
                    Keep v{desk.activeVersionNumber}
                  </button>
                  <button
                    className="button primary small"
                    disabled={busy}
                    onClick={() => {
                      setConfirm(null);
                      onUse(version);
                    }}
                  >
                    Use v{version.number}
                  </button>
                </div>
              )}
              {version.activationEvents.map((event, index) => (
                <p key={index} className="desk-version-event meta">
                  {event.authorName} {event.kind === "rollback" ? "rolled back to" : "started using"} v{version.number}{" "}
                  · {dateTime(event.createdAt)}
                </p>
              ))}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
