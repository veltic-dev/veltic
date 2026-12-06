import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { deskDefinition, type DeskDefinition, type DeskImprovementField, improvementValue } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { money, plural } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { StField } from "../settings/parts.tsx";
import { DiffLines } from "../board/diff.tsx";
import { lineDiff } from "../agents/diff.tsx";
import { cadence, dateTime } from "./presentation.ts";
import { deskBriefHref } from "./brief-links.ts";
import {
  idempotencyKey,
  useDeskImprovements,
  useImproveDesk,
  useTryDeskImprovement,
  useApproveDeskImprovement,
  useDismissDeskImprovement,
  useDeskImprovementSchedule,
  useDeskRuns,
  useDeskVersions,
  type Desk,
  type DeskImprovement,
} from "./data.ts";
import { Switch } from "./setup.tsx";
import "./improvements.css";

const labels: Record<DeskImprovementField, string> = {
  instructions: "Instructions",
  sources: "Sources",
  schedule: "When it runs",
  routing: "Where findings go",
  budget: "Budget",
};
const destinations = { suggestions: "Suggested lane", tasks: "Board", brief: "Brief only" };
const triggerNames = {
  schedule: "On schedule",
  main_merge: "Merges to main",
  lockfile_change: "Lockfile changes",
  release_tag: "Release tags",
};
const severityNames = { p0: "Urgent", p1: "High and above", p2: "Medium and above", p3: "Every finding" };
function valueText(field: DeskImprovementField, d: DeskDefinition) {
  if (field === "schedule")
    return `${cadence(d.settings)} · ${d.settings.timezone}\n${d.triggers.map((t) => triggerNames[t]).join(" · ") || "No automatic runs"}\nCadence multiplier: ${d.cadenceMultiplier}`;
  if (field === "budget") return `${money(d.settings.perRun)} per run · ${money(d.settings.monthlyCap)} per month`;
  if (field === "routing")
    return `${destinations[d.routing.to]} · at most ${d.routing.maxItems} findings\n${d.routing.rules.map((r) => `${r.when.severityAtLeast ? severityNames[r.when.severityAtLeast] : "Any severity"}${r.when.engine ? ` · ${r.when.engine}` : ""} → ${destinations[r.to]}`).join("\n") || "No exceptions"}`;
  if (field === "sources")
    return `Search topics: ${d.sources.queries.join("; ") || "None"}\nPages: ${d.sources.urls.join("; ") || "None"}\nPublic GitHub: ${d.sources.githubRepositories.join("; ") || "None"}`;
  return d.instructions;
}
function checkedDefinition(definition: DeskDefinition) {
  const parsed = deskDefinition.safeParse(definition);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? "Check the proposed fields and try again.");
  return parsed.data;
}
function ProposalDiff({ proposal, definition }: { proposal: DeskImprovement; definition: DeskDefinition }) {
  return (
    <div className="desk-proposal-diff" data-testid="desk-proposal-diff" aria-label="Proposed definition changes">
      {(["instructions", "sources", "schedule", "routing", "budget"] as const)
        .filter(
          (field) =>
            JSON.stringify(improvementValue(proposal.baseDefinition, field)) !==
            JSON.stringify(improvementValue(definition, field)),
        )
        .map((field) => (
          <section className="desk-change" key={field}>
            <h4>{labels[field]}</h4>
            {field === "instructions" ? (
              <DiffLines
                label="Proposed instruction changes"
                rows={lineDiff(proposal.baseDefinition.instructions, definition.instructions).map((r) => ({
                  ...r,
                  old: r.old ?? null,
                  new: r.new ?? null,
                }))}
              />
            ) : (
              <div className="desk-proposal-columns">
                <div>
                  <span className="meta">Current version</span>
                  <pre>{valueText(field, proposal.baseDefinition)}</pre>
                </div>
                <div>
                  <span className="meta">Proposed version</span>
                  <pre>{valueText(field, definition)}</pre>
                </div>
              </div>
            )}
            <p className="meta">
              {proposal.payload?.changes.find((c) => c.field === field)?.why ?? "Edited by you before approval."}
            </p>
          </section>
        ))}
    </div>
  );
}
function TrialComparison({
  desk,
  proposal,
  definition,
}: {
  desk: Desk;
  proposal: DeskImprovement;
  definition: DeskDefinition;
}) {
  const runs = useDeskRuns(desk.id);
  const trial = runs.data?.find((r) => r.id === proposal.trialRunId);
  const versions = useDeskVersions(desk.id);
  const trialDefinition = versions.data?.find((v) => v.id === trial?.versionId)?.definition;
  const changed =
    trialDefinition &&
    JSON.stringify({ ...trialDefinition, legacyKind: undefined }) !==
      JSON.stringify({ ...definition, legacyKind: undefined });
  const current = useQuery({
    ...trpc.desks.brief.queryOptions({ deskId: desk.id, runId: proposal.sourceRunId ?? "" }),
    enabled: Boolean(proposal.sourceRunId),
    refetchInterval: false,
  });
  const proposed = useQuery({
    ...trpc.desks.brief.queryOptions({ deskId: desk.id, runId: proposal.trialRunId ?? "" }),
    enabled: trial?.status === "succeeded",
    refetchInterval: false,
  });
  return (
    <section className="desk-proposal-trial" aria-label="Draft comparison">
      <h3>Same inputs, two definitions</h3>
      <p className="meta">
        The draft evaluates the latest run's captured sources and observations. Its brief is only for you. Nothing is
        delivered.
      </p>
      {trial && trial.status !== "succeeded" && (
        <p role={trial.status === "failed" || trial.status === "stopped" ? "alert" : "status"}>
          {trial.status === "queued" || trial.status === "running" ? "Running draft comparison…" : trial.summary}
        </p>
      )}
      {(current.isError || proposed.isError) && (
        <p role="alert">The comparison could not load. Open the brief or try again.</p>
      )}
      {changed && (
        <p className="notice warn" role="status">
          {proposal.status === "approved"
            ? "This trial used an earlier draft. The approved version includes later edits."
            : "You edited the proposal after this trial. Try it again to compare the latest changes."}
        </p>
      )}
      <div className="desk-proposal-columns">
        {[
          { label: "Current version", data: current.data },
          { label: changed ? "Earlier draft" : "Proposed version · Draft", data: proposed.data },
        ].map(({ label, data }) => (
          <div key={label}>
            <h4>{label}</h4>
            {data ? (
              <>
                <p className="meta">
                  {plural(data.items.length, "finding")} · {money(data.costUsd)}
                </p>
                {data.items.length ? (
                  <ul>
                    {data.items.map((i) => (
                      <li key={i.id}>
                        <strong>{i.finding.title}</strong>
                        <p>{i.finding.problem}</p>
                        <span className="meta">
                          {i.wouldDestination
                            ? `Would go to ${i.wouldDestination === "tasks" ? "Board" : i.wouldDestination === "suggestions" ? "Suggested" : "Brief only"}`
                            : "Reported by the current version"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="meta">No findings.</p>
                )}
              </>
            ) : (
              <p className="meta">
                {label.startsWith("Proposed") ? "Draft findings appear here." : "Loading current findings…"}
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
export function DeskImprovements({
  desk,
  initialId,
  nextVersion,
  onBack,
  onApproved,
}: {
  desk: Desk;
  initialId?: string | undefined;
  nextVersion: number;
  onBack: () => void;
  onApproved: () => void;
}) {
  const proposals = useDeskImprovements(desk.id);
  const generate = useImproveDesk(),
    trial = useTryDeskImprovement(),
    approve = useApproveDeskImprovement(),
    dismiss = useDismissDeskImprovement(),
    weekly = useDeskImprovementSchedule();
  const [selected, setSelected] = useState(initialId);
  const proposal = proposals.data?.find((p) => p.id === selected) ?? proposals.data?.[0];
  const [editing, setEditing] = useState(false),
    [dismissing, setDismissing] = useState(false);
  const [edited, setEdited] = useState<DeskDefinition | null>(null),
    [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const started = useRef(false);
  const generationKey = useRef(idempotencyKey());
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = [generate, trial, approve, dismiss, weekly].some((m) => m.isPending);
  const definition = edited ?? proposal?.proposedDefinition;
  useEffect(() => {
    heading.current?.focus();
  }, []);
  useEffect(() => {
    if (!proposals.isSuccess || proposals.data.length || started.current) return;
    started.current = true;
    void generate
      .mutateAsync({ deskId: desk.id, expectedRevision: desk.revision, idempotencyKey: generationKey.current })
      .then((p) => setSelected(p.id))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Analysis could not start."));
  }, [proposals.isSuccess, proposals.data, desk.id, desk.revision, generate]);
  const perform = async (work: () => Promise<unknown>) => {
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The change could not be saved.");
    }
  };
  const input = proposal
    ? {
        deskId: desk.id,
        proposalId: proposal.id,
        proposalRevision: proposal.proposalRevision,
        expectedRevision: desk.revision,
        idempotencyKey: idempotencyKey(),
      }
    : null;
  const ready = proposal?.status === "ready";
  const stale = ready && proposal.baseVersionId !== desk.activeVersionId;
  return (
    <div
      className="desk-dialog-inner desk-improvements"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onBack();
        }
      }}
    >
      <div className="desk-proposal-heading">
        <button className="button ghost small" onClick={onBack}>
          <Icon name="chevronL" size={14} />
          Back to desk
        </button>
        <h2 ref={heading} tabIndex={-1}>
          Improve this desk
        </h2>
        <p className="meta">Changes take effect only after you approve a new version.</p>
      </div>
      <div className="desk-dialog-scroll">
        {error && (
          <p className="notice warn" role="alert">
            {error}
          </p>
        )}
        {proposals.isError && (
          <p role="alert">
            Proposals could not load.{" "}
            <button className="link-button" onClick={() => void proposals.refetch()}>
              Try again
            </button>
          </p>
        )}
        {proposals.isPending && <p role="status">Loading proposals…</p>}
        {proposals.data && proposals.data.length > 1 && (
          <StField label="Proposal">
            <select
              value={proposal?.id}
              onChange={(e) => {
                setSelected(e.target.value);
                setEdited(null);
                setEditing(false);
                setDismissing(false);
              }}
            >
              {proposals.data.map((p) => (
                <option value={p.id} key={p.id}>
                  {dateTime(p.createdAt)} · {p.status}
                </option>
              ))}
            </select>
          </StField>
        )}
        {(!proposal || proposal.status === "queued") && !error && (
          <p className="notice" role="status">
            Reviewing recent runs, findings, decisions and costs… Up to {money(desk.definition?.settings.perRun ?? 0)}{" "}
            from this desk's budget.
          </p>
        )}
        {proposal && (
          <>
            <div className="desk-proposal-facts">
              <span className="product-tag">Proposed by the desk</span>
              <span className="meta">
                Analysis {money(proposal.costUsd)} · cap {money(proposal.reservedUsd)}
              </span>
            </div>
            {proposal.error && proposal.status !== "failed" && <p className="notice">{proposal.error}</p>}
            {proposal.status === "failed" && (
              <p className="notice warn" role="alert">
                {proposal.error ?? "Analysis failed. Analyze again to prepare a new proposal."}
              </p>
            )}
            {stale && (
              <p className="notice warn" role="alert">
                The current version changed. Analyze again before approving.
              </p>
            )}
            {proposal.payload && definition && (
              <>
                <section className="desk-proposal-observations">
                  <h3>What the desk noticed</h3>
                  {proposal.payload.observations.length ? (
                    <ul>
                      {proposal.payload.observations.map((o, index) => (
                        <li key={index}>
                          <p>{o.text}</p>
                          <div className="desk-proposal-evidence">
                            {o.evidence.map((id) => (
                              <EvidenceLink key={id} desk={desk} proposal={proposal} id={id} />
                            ))}
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="meta">No run history yet. This proposal follows the desk's template.</p>
                  )}
                </section>
                <ProposalDiff proposal={proposal} definition={definition} />
                {editing && <ProposalEditor definition={definition} onChange={setEdited} />}
                <section className="desk-proposal-impact">
                  <h3>Expected impact</h3>
                  <p>{proposal.payload.expected}</p>
                  <dl>
                    {(Object.keys(labels) as DeskImprovementField[])
                      .filter(
                        (field) =>
                          JSON.stringify(improvementValue(proposal.baseDefinition, field)) !==
                          JSON.stringify(improvementValue(definition, field)),
                      )
                      .map((field) => (
                        <div key={field}>
                          <dt>{labels[field]}</dt>
                          <dd>
                            {field === "instructions" ? (
                              "Updated instructions"
                            ) : (
                              <>
                                {valueText(field, proposal.baseDefinition)} → {valueText(field, definition)}
                              </>
                            )}
                          </dd>
                        </div>
                      ))}
                  </dl>
                  <p className="meta">
                    {plural(
                      (Object.keys(labels) as DeskImprovementField[]).filter(
                        (field) =>
                          JSON.stringify(improvementValue(proposal.baseDefinition, field)) ===
                          JSON.stringify(improvementValue(definition, field)),
                      ).length,
                      "field",
                    )}{" "}
                    unchanged
                  </p>
                </section>
                {proposal.trialRunId && <TrialComparison desk={desk} proposal={proposal} definition={definition} />}
                {ready && (
                  <p className="meta">
                    Try it runs a private draft on the latest captured inputs, up to{" "}
                    {money(Math.min(proposal.baseDefinition.settings.perRun, definition.settings.perRun))}. It uses the
                    latest captured sources and observations.
                  </p>
                )}
                {proposal.status === "approved" && <p className="notice">Approved by {proposal.approvedByName}.</p>}
                {proposal.status === "dismissed" && (
                  <p className="notice">Dismissed{proposal.dismissReason ? `: ${proposal.dismissReason}` : "."}</p>
                )}
              </>
            )}
            {dismissing && (
              <StField label="Why dismiss this proposal? (optional)">
                <textarea
                  autoFocus
                  rows={3}
                  maxLength={2000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </StField>
            )}
          </>
        )}
        <div className="desk-proposal-weekly">
          <Switch
            title="Propose improvements weekly"
            checked={desk.improvementWeekly}
            disabled={busy}
            help="Off by default. Analysis uses this desk's budget and always waits for approval."
            onChange={(enabled) =>
              void perform(() =>
                weekly.mutateAsync({
                  deskId: desk.id,
                  expectedRevision: desk.revision,
                  enabled,
                  idempotencyKey: idempotencyKey(),
                }),
              )
            }
          />
        </div>
      </div>
      <div className="dialog-foot desk-footer">
        {dismissing && input ? (
          <>
            <button className="button" disabled={busy} onClick={() => setDismissing(false)}>
              Keep proposal
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await dismiss.mutateAsync({ ...input, reason });
                  setDismissing(false);
                })
              }
            >
              {busy ? "Saving…" : "Dismiss proposal"}
            </button>
          </>
        ) : (
          <>
            {(ready || proposal?.status === "failed") && (
              <button className="button ghost" disabled={busy} onClick={() => setDismissing(true)}>
                Dismiss
              </button>
            )}
            <span className="desk-footer-spacer" />
            {ready && !stale && input && definition ? (
              <>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setEditing(!editing);
                    if (!editing)
                      requestAnimationFrame(() =>
                        document.querySelector<HTMLTextAreaElement>(".desk-proposal-editor textarea")?.focus(),
                      );
                  }}
                >
                  {editing ? "Done editing" : "Edit"}
                </button>
                <button
                  className="button"
                  disabled={busy || !proposal.sourceRunId}
                  onClick={() =>
                    void perform(async () => {
                      await trial.mutateAsync({ ...input, definition: checkedDefinition(definition) });
                    })
                  }
                >
                  {trial.isPending ? "Queuing…" : "Try it"}
                </button>
                <button
                  className="button primary"
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      const parsed = checkedDefinition(definition);
                      await approve.mutateAsync({ ...input, definition: parsed });
                      onApproved();
                    })
                  }
                >
                  {approve.isPending ? "Approving…" : `Approve as v${nextVersion}`}
                </button>
              </>
            ) : (
              <>
                <button
                  className="button"
                  disabled={busy || proposal?.status === "queued"}
                  onClick={() =>
                    void perform(async () => {
                      const p = await generate.mutateAsync({
                        deskId: desk.id,
                        expectedRevision: desk.revision,
                        idempotencyKey: idempotencyKey(),
                      });
                      setSelected(p.id);
                      setEdited(null);
                    })
                  }
                >
                  Analyze again
                </button>
                <button className="button primary" onClick={onBack}>
                  Done
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
function EvidenceLink({ desk, proposal, id }: { desk: Desk; proposal: DeskImprovement; id: string }) {
  const run = runsForEvidence(proposal, id);
  const brief = useQuery({
    ...trpc.desks.brief.queryOptions({ deskId: desk.id, runId: run ?? "" }),
    enabled: Boolean(run),
  });
  const title = brief.data?.items.find((item) => item.id === id)?.finding.title;
  const label = title ?? (brief.data ? `Brief · ${dateTime(brief.data.createdAt)}` : "Open source brief");
  return (
    <a href={deskBriefHref(desk, run, id === run ? undefined : id)}>
      {label}
      <Icon name="arrowR" size={11} />
    </a>
  );
}
function runsForEvidence(proposal: DeskImprovement, id: string) {
  return proposal.evidence?.find((e) => e.id === id)?.runId ?? proposal.sourceRunId ?? undefined;
}
function ProposalEditor({
  definition: d,
  onChange,
}: {
  definition: DeskDefinition;
  onChange: (d: DeskDefinition) => void;
}) {
  const settings = (patch: Partial<DeskDefinition["settings"]>) =>
    onChange({ ...d, settings: { ...d.settings, ...patch } });
  const source = (key: keyof DeskDefinition["sources"], value: string) =>
    onChange({ ...d, sources: { ...d.sources, [key]: value.split("\n").filter(Boolean) } });
  return (
    <section className="desk-proposal-editor">
      <h3>Edit before approving</h3>
      <StField label="Proposed instructions">
        <textarea
          rows={6}
          maxLength={8000}
          value={d.instructions}
          onChange={(e) => onChange({ ...d, instructions: e.target.value })}
        />
      </StField>
      <details>
        <summary>Sources</summary>
        <StField label="Search topics, one per line">
          <textarea rows={3} value={d.sources.queries.join("\n")} onChange={(e) => source("queries", e.target.value)} />
        </StField>
        <StField label="Pages, one URL per line">
          <textarea rows={3} value={d.sources.urls.join("\n")} onChange={(e) => source("urls", e.target.value)} />
        </StField>
        <StField label="GitHub repositories, one owner/repo per line">
          <textarea
            rows={3}
            value={d.sources.githubRepositories.join("\n")}
            onChange={(e) => source("githubRepositories", e.target.value)}
          />
        </StField>
      </details>
      <details>
        <summary>When it runs</summary>
        <div className="desk-proposal-editor-grid">
          <StField label="Repeat">
            <select
              value={d.settings.cadence}
              onChange={(e) => settings({ cadence: e.target.value as DeskDefinition["settings"]["cadence"] })}
            >
              {["hourly", "daily", "weekdays", "weekly"].map((v) => (
                <option key={v} value={v}>
                  {v.charAt(0).toUpperCase() + v.slice(1)}
                </option>
              ))}
            </select>
          </StField>
          {d.settings.cadence === "weekly" && (
            <StField label="Day">
              <select
                value={d.settings.dayOfWeek ?? 1}
                onChange={(e) => settings({ dayOfWeek: Number(e.target.value) })}
              >
                {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day, i) => (
                  <option value={i} key={day}>
                    {day}
                  </option>
                ))}
              </select>
            </StField>
          )}
          <StField label="At">
            <input
              type="time"
              value={d.settings.time ?? "07:00"}
              onChange={(e) => settings({ time: e.target.value })}
            />
          </StField>
          <StField label="Time zone">
            <input value={d.settings.timezone} onChange={(e) => settings({ timezone: e.target.value })} />
          </StField>
          <StField label="Cadence multiplier">
            <input
              type="number"
              min={1}
              max={30}
              value={d.cadenceMultiplier}
              onChange={(e) => onChange({ ...d, cadenceMultiplier: Number(e.target.value) })}
            />
          </StField>
        </div>
        {(
          [
            ["schedule", "On schedule"],
            ["main_merge", "A merge to main"],
            ["lockfile_change", "A lockfile changes on main"],
            ["release_tag", "A release tag"],
          ] as const
        ).map(([trigger, label]) => (
          <label className="check-line" key={trigger}>
            <input
              type="checkbox"
              checked={d.triggers.includes(trigger)}
              onChange={(e) =>
                onChange({
                  ...d,
                  triggers: e.target.checked ? [...d.triggers, trigger] : d.triggers.filter((t) => t !== trigger),
                })
              }
            />
            {label}
          </label>
        ))}
      </details>
      <details>
        <summary>Where findings go</summary>
        <StField label="Findings go to">
          <select
            value={d.routing.to}
            onChange={(e) =>
              onChange({ ...d, routing: { ...d.routing, to: e.target.value as DeskDefinition["routing"]["to"] } })
            }
          >
            <option value="suggestions">Suggested lane</option>
            <option value="tasks">Board</option>
            <option value="brief">Brief only</option>
          </select>
        </StField>
        <Switch
          title="Urgent ones go straight to the board"
          checked={d.routing.rules.some((r) => r.to === "tasks")}
          onChange={(on) =>
            onChange({
              ...d,
              routing: { ...d.routing, rules: on ? [{ when: { severityAtLeast: "p1" }, to: "tasks" }] : [] },
            })
          }
        />
        {d.routing.rules.some((r) => r.to === "tasks") && (
          <StField label="Send straight to the board">
            <select
              value={d.routing.rules.find((r) => r.to === "tasks")?.when.severityAtLeast ?? "p1"}
              onChange={(e) =>
                onChange({
                  ...d,
                  routing: {
                    ...d.routing,
                    rules: [{ when: { severityAtLeast: e.target.value as "p0" | "p1" }, to: "tasks" }],
                  },
                })
              }
            >
              <option value="p0">Urgent only</option>
              <option value="p1">Urgent and high</option>
            </select>
          </StField>
        )}
        <StField label="At most items per brief">
          <input
            type="number"
            min={1}
            max={50}
            value={d.routing.maxItems}
            onChange={(e) => onChange({ ...d, routing: { ...d.routing, maxItems: Number(e.target.value) } })}
          />
        </StField>
      </details>
      <details>
        <summary>Budget</summary>
        <div className="desk-proposal-editor-grid">
          <StField label="Each run stops at ($)">
            <input
              type="number"
              min={0.01}
              step={0.01}
              value={d.settings.perRun}
              onChange={(e) => settings({ perRun: Number(e.target.value) })}
            />
          </StField>
          <StField label="Each month pauses at ($)">
            <input
              type="number"
              min={0.01}
              step={0.01}
              value={d.settings.monthlyCap}
              onChange={(e) => settings({ monthlyCap: Number(e.target.value) })}
            />
          </StField>
        </div>
      </details>
    </section>
  );
}
