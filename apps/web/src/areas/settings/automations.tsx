import { CopyCode, StatusLine } from "../../components/actions.tsx";
import { LimitInput } from "../../lib/limit-input.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  AU_EVENTS,
  AU_OUTCOMES,
  AU_PER_RUN,
  AU_REPEAT,
  AU_REPORT,
  AU_TEMPLATES,
  automationEventKind,
  automationNext,
  type Automation,
  type AutomationRun,
  type AutomationWhen,
} from "@veltic/shared";
import { useEffect, useId, useState } from "react";
import { trpc } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { money } from "../../lib/format.ts";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { useMe, useProjects } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { cachedComputeProfile, computeName, useComputeProfile } from "./compute-data.ts";
import { call, errorMessage, useAgentSettings, useRepos } from "./data.ts";
import { openSettingsAt } from "./nav.ts";
import { Options, StField, useNow } from "./parts.tsx";
import { go } from "./routing.ts";
import type { DialogApiLike } from "./signal.ts";

/* Automations (mockups-mvp/automations.js): one of your private agents runs on a schedule or
   when something happens. Each run is capped, the month pauses at a cap, and nothing moves to
   paid AI or paid compute on its own. Verified provider deliveries and, in mock mode only,
   explicit simulations enqueue durable server jobs. */
export const tz = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const clockText = (time = "09:00") => time.replace(/^0(\d)/, "$1");
export function auDay(ts: number) {
  const d = new Date(ts);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  const days = Math.round((new Date(ts).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 864e5);
  if (days === 0) return `today ${time}`;
  if (days === 1) return `tomorrow ${time}`;
  if (days === -1) return `yesterday ${time}`;
  const weekday = d.toLocaleDateString("en-GB", { weekday: "short" });
  return Math.abs(days) < 7
    ? `${weekday} ${time}`
    : `${weekday} ${d.getDate()} ${d.toLocaleDateString("en-GB", { month: "short" })} ${time}`;
}
export function auRel(ts: number) {
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  if (abs < 6e4) return diff > 0 ? "in a moment" : "just now";
  const [n, unit] =
    abs < 36e5
      ? [Math.round(abs / 6e4), "min"]
      : abs < 864e5
        ? [Math.round(abs / 36e5), "h"]
        : [Math.round(abs / 864e5), abs < 1.5 * 864e5 ? "day" : "days"];
  return diff > 0 ? `in ${n} ${unit}` : `${n} ${unit} ago`;
}
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export function whenText(when: AutomationWhen, repoName = "") {
  if (when.kind === "schedule")
    return when.every === "hourly" ? "Every hour" : `${AU_REPEAT[when.every]} at ${clockText(when.time)}`;
  const labels: Record<string, string> = {
    "github-issue": `When an issue in ${repoName || when.repo} is labelled “${when.label}”`,
    sentry: "On new Sentry issues",
    check: "When a check fails on main",
    review: "When a teammate shares changes for your review",
    webhook: "When its webhook is called",
  };
  return labels[when.event] ?? AU_EVENTS[when.event].label;
}
export const automationIcon = (au: Pick<Automation, "when">): IconName =>
  au.when.kind === "schedule" ? "clock" : ((AU_EVENTS[au.when.event]?.icon as IconName | undefined) ?? "zap");
/* "Every weekday at 9:00 · next in 3 h", for My agents rows and the sidebar. */
export function listLine(au: Automation, repoName = "") {
  const last = au.runs.at(-1);
  if (au.status === "paused")
    return `${whenText(au.when, repoName)} · ${au.pauseReason === "cap" ? "paused, monthly cap reached" : au.pauseReason && au.pauseReason !== "user" ? `paused, ${au.pauseReason}` : "paused"}`;
  if (au.when.kind === "schedule" && au.nextRun)
    return `${whenText(au.when, repoName)} · next ${auRel(new Date(au.nextRun).getTime())}`;
  return `${whenText(au.when, repoName)} · ${last ? `last ran ${auRel(new Date(last.at).getTime())}` : "no runs yet"}`;
}
function vars(kind: string, reviewer: string, label = "bug", runs: AutomationRun[] = []): Record<string, string> {
  const last = [...runs].reverse().find((r) => !["running", "continuing"].includes(r.outcome));
  return (
    (
      {
        schedule: {
          date: new Date().toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }),
          last_run: last
            ? `${(AU_OUTCOMES[last.outcome]?.[0] ?? last.outcome).toLowerCase()}, ${auDay(new Date(last.at).getTime())}`
            : "none yet",
        },
        "github-issue": {
          "issue.number": "#142",
          "issue.title": "Sign-in button overlaps the footer on small phones",
          "issue.label": label,
          "issue.url": "github.com/Larkspur/lumen-web/issues/142",
        },
        sentry: {
          "error.title": "TypeError: Cannot read properties of undefined (reading 'rows')",
          "error.count": "23 events",
          "error.url": "sentry.io/issues/481",
        },
        check: { "check.name": "test:e2e", "commit.sha": "a1b2c3d", "check.log": "2 failed, 41 passed" },
        review: {
          "review.title": "LUM-24 · Export a date range as CSV",
          "review.author": reviewer,
          "review.files": "3 files",
        },
        webhook: { payload: '{"event":"deploy.finished","env":"staging"}' },
      } as Record<string, Record<string, string>>
    )[kind] ?? {}
  );
}
const render = (template: string, values: Record<string, string>) =>
  String(template || "").replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => values[key] ?? match);
function Tokens({ template }: { template: string }) {
  const parts = template.split(/(\{\{\s*[\w.]+\s*\}\})/g);
  return (
    <>
      {parts.map((p, i) =>
        /^\{\{/.test(p) ? (
          <span key={i} className="au-token">
            {`{{${p.replace(/[{}\s]/g, "")}}}`}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}
function useReviewer() {
  const me = useMe().data;
  return me?.people.find((p) => p.id !== me.userId)?.name ?? "Sarah";
}

/* ---------- The fields: Start agent and the editor ---------- */
/* Events something really sends: GitHub App deliveries and the signed Sentry webhook.
   Older definitions keep their own event in the list. */
export const TRIGGER_EVENTS = [
  "github.issue",
  "github.pull_request",
  "github.push",
  "github.check_failed",
  "sentry.issue",
  "sentry.alert",
] as const satisfies ReadonlyArray<keyof typeof AU_EVENTS>;
export interface AutomationValues {
  action: "agent" | "task";
  branch: string;
  allowUntrustedAuthors: boolean;
  mode: "now" | "schedule" | "trigger";
  every: keyof typeof AU_REPEAT;
  time: string;
  event: keyof typeof AU_EVENTS;
  repo: string;
  label: string;
  hook: string;
  prompt: string;
  promptIsTemplate: boolean;
  perRun: number;
  cap: number;
  report: "attention" | "quiet";
}
export function valuesOf(au: Automation | null | undefined, start = false): AutomationValues {
  const when = au?.when;
  return {
    action: au?.action ?? "agent",
    branch: when?.kind === "trigger" ? (when.branch ?? "") : "",
    allowUntrustedAuthors: when?.kind === "trigger" ? (when.allowUntrustedAuthors ?? false) : false,
    mode: when?.kind ?? (start ? "now" : "schedule"),
    every: when?.kind === "schedule" ? when.every : "weekdays",
    time: when?.kind === "schedule" ? when.time : "09:00",
    event: when?.kind === "trigger" ? when.event : "github.issue",
    repo: when?.kind === "trigger" ? when.repo : "",
    label: when?.kind === "trigger" ? when.label : "bug",
    hook: when?.kind === "trigger" && when.hook ? when.hook : Math.random().toString(36).slice(2, 10),
    prompt: au?.prompt ?? (start ? "" : (AU_TEMPLATES.schedule ?? "")),
    promptIsTemplate: !au && !start,
    perRun: au?.perRun ?? 1,
    cap: au?.cap ?? 20,
    report: au?.report ?? "attention",
  };
}
const kindOf = (v: AutomationValues) => (v.mode === "trigger" ? v.event : "schedule");
export function toWhen(v: AutomationValues): AutomationWhen {
  return v.mode === "trigger"
    ? {
        kind: "trigger",
        event: v.event,
        repo: v.event === "github-issue" || v.event.startsWith("github.") ? v.repo : "",
        label: v.label.trim(),
        hook: v.event === "webhook" ? v.hook : "",
        ...(v.branch ? { branch: v.branch } : {}),
        allowUntrustedAuthors: v.allowUntrustedAuthors,
      }
    : { kind: "schedule", every: v.every, time: v.time || "09:00", tz: tz() };
}
export function problem(v: AutomationValues, syncedRepos: string[]): [string, string] | null {
  if (v.mode === "now") return null;
  if (v.mode === "schedule" && v.every !== "hourly" && !/^\d{2}:\d{2}$/.test(v.time))
    return ["Choose a time for the schedule.", "auTime"];
  if (v.mode === "trigger" && (v.event === "github-issue" || v.event.startsWith("github."))) {
    if (!syncedRepos.includes(v.repo))
      return ["Turn on GitHub sync for a repository first, or choose another event.", "auEvent"];
    if (v.event === "github-issue" && !v.label.trim()) return ["Enter the label that starts a run.", "auLabel"];
  }
  if (v.cap < v.perRun) return ["The monthly cap must cover at least one run.", "auCap"];
  return null;
}
const hookUrl = (token: string) => `${location.origin}/hooks/automations/${token}`;
/* This server's built-in compute, as its profile names it. */
const builtIn = () => computeName(cachedComputeProfile());
/* "When should it run?" (automations.js auFields): Now / On a schedule / When something happens. */
export function AutomationFields({
  values: v,
  onChange,
  projectId,
  start = false,
  template = false,
  runs = [],
}: {
  values: AutomationValues;
  onChange: (next: AutomationValues) => void;
  projectId: string;
  start?: boolean;
  template?: boolean;
  runs?: AutomationRun[];
}) {
  const legend = useId();
  const reviewer = useReviewer();
  const repos = useRepos(projectId).data ?? [];
  const project = useProjects().data?.find((p) => p.id === projectId);
  const synced = repos.filter((r) => r.github);
  const modes: Array<[AutomationValues["mode"], string]> = [
    ...(start ? [["now", "Now"] as [AutomationValues["mode"], string]] : []),
    ["schedule", "On a schedule"],
    ["trigger", "When something happens"],
  ];
  const shown = (panels: string) => panels.split(" ").includes(v.mode);
  const kind = kindOf(v);
  const legacyKind =
    (
      {
        "sentry.issue": "sentry",
        "sentry.alert": "sentry",
        "github.issue": "github-issue",
        "github.check_failed": "check",
      } as Record<string, string>
    )[kind] ?? kind;
  const values = vars(legacyKind, reviewer, v.label || "bug", runs);
  const now = useNow();
  const next = automationNext({ kind: "schedule", every: v.every, time: v.time || "09:00", tz: tz() }, now);
  const set = (patch: Partial<AutomationValues>) => {
    const merged = { ...v, ...patch };
    if ((patch.event && automationEventKind(patch.event) !== "github.issue") || patch.mode === "schedule")
      merged.action = "agent";
    if (patch.event && patch.event !== "github.check_failed") merged.branch = "";
    if (
      ("mode" in patch || "event" in patch) &&
      merged.mode !== "now" &&
      (!merged.prompt.trim() || merged.promptIsTemplate)
    )
      Object.assign(merged, { prompt: AU_TEMPLATES[kindOf(merged)] ?? "", promptIsTemplate: true });
    if (patch.mode === "now" && merged.promptIsTemplate) Object.assign(merged, { prompt: "", promptIsTemplate: false });
    if (patch.event && (patch.event === "github-issue" || patch.event.startsWith("github.")) && !merged.repo)
      merged.repo = synced[0]?.id ?? "";
    onChange(merged);
  };
  useEffect(() => {
    if ((v.event === "github-issue" || v.event.startsWith("github.")) && !v.repo && synced[0])
      onChange({ ...v, repo: synced[0].id });
  });
  const insert = (key: string) => {
    const text = document.querySelector<HTMLTextAreaElement>('textarea[name="auPrompt"], textarea[name="prompt"]');
    const token = `{{${key}}}`;
    const startAt = text?.selectionStart ?? v.prompt.length;
    const end = text?.selectionEnd ?? v.prompt.length;
    onChange({ ...v, prompt: v.prompt.slice(0, startAt) + token + v.prompt.slice(end), promptIsTemplate: false });
    requestAnimationFrame(() => {
      text?.focus();
      text?.setSelectionRange(startAt + token.length, startAt + token.length);
    });
  };
  return (
    <fieldset className="au-when">
      <legend id={legend}>When should it run?</legend>
      <div className="segmented au-modes" role="radiogroup" aria-labelledby={legend}>
        {modes.map(([id, label]) => (
          <label key={id}>
            <input type="radio" name="auMode" value={id} checked={v.mode === id} onChange={() => set({ mode: id })} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div className="au-panel" data-au-panel="schedule" hidden={!shown("schedule")}>
        <div className="au-row">
          <StField label="Repeat">
            <select
              name="auRepeat"
              value={v.every}
              onChange={(e) => set({ every: e.target.value as AutomationValues["every"] })}
            >
              <Options options={AU_REPEAT} />
            </select>
          </StField>
          <StField label="At">
            <input
              type="time"
              name="auTime"
              value={v.time}
              step={300}
              disabled={v.every === "hourly"}
              onChange={(e) => set({ time: e.target.value })}
            />
          </StField>
        </div>
        <p className="au-hint" data-au-next>
          Times in {tz()}
          {next ? ` · ${start ? "first" : "next"} run ${auDay(next.getTime())}` : ""}
        </p>
      </div>
      <div className="au-panel" data-au-panel="trigger" hidden={!shown("trigger")}>
        <StField label="Event">
          <select
            name="auEvent"
            value={v.event}
            onChange={(e) => set({ event: e.target.value as AutomationValues["event"] })}
          >
            <Options
              options={Object.fromEntries(
                [...TRIGGER_EVENTS, ...(TRIGGER_EVENTS.some((id) => id === v.event) ? [] : [v.event])].map((id) => [
                  id,
                  AU_EVENTS[id].label,
                ]),
              )}
            />
          </select>
        </StField>
        <div className="au-event-detail">
          {v.event === "github-issue" || v.event.startsWith("github.") ? (
            synced.length ? (
              <>
                <div className="au-row">
                  <StField label="Repository">
                    <select name="auRepo" value={v.repo} onChange={(e) => set({ repo: e.target.value })}>
                      {synced.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </StField>
                  {automationEventKind(v.event) === "github.issue" && (
                    <StField label="Label">
                      <input
                        name="auLabel"
                        value={v.label}
                        maxLength={40}
                        autoComplete="off"
                        spellCheck={false}
                        onChange={(e) => set({ label: e.target.value })}
                      />
                    </StField>
                  )}
                </div>
                <p className="au-hint">Verified GitHub App deliveries for this repository.</p>
                {["github.issue", "github.pull_request"].includes(automationEventKind(v.event)) && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={v.allowUntrustedAuthors}
                        onChange={(e) => set({ allowUntrustedAuthors: e.target.checked })}
                      />{" "}
                      Anyone who can open issues or PRs
                    </label>
                    <p className="au-hint warn">
                      Allows outside authors and fork PRs to start this private automation. Their text may contain
                      malicious instructions.
                    </p>
                  </>
                )}
                {v.event === "github.check_failed" && (
                  <StField label="Branch">
                    <select value={v.branch} onChange={(e) => set({ branch: e.target.value })}>
                      <option value="default">Default branch</option>
                      <option value="">Default branch and linked reviews</option>
                    </select>
                  </StField>
                )}
              </>
            ) : (
              <p className="au-hint warn">
                <Icon name="alert" size={12} />
                <span>
                  No repository in {project?.name ?? "this project"} syncs with GitHub yet. Turn on sync in
                  Repositories, or choose another event.
                </span>
              </p>
            )
          ) : v.event === "sentry" || v.event.startsWith("sentry.") ? (
            <p className="au-hint">
              From the signed Sentry webhook for {project?.name ?? "this project"}. Connect Sentry in Project
              Integrations.
            </p>
          ) : v.event === "check" ? (
            <p className="au-hint">One run per failing revision of a published check on main.</p>
          ) : v.event === "review" ? (
            <p className="au-hint">
              When a teammate shares changes on a task you review. The agent drafts a first-pass review; only you post
              it.
            </p>
          ) : v.event === "webhook" ? (
            <>
              <CopyCode value={hookUrl(v.hook)} label="Copy webhook URL" />
              <p className="au-hint">Sample URL. Nothing listens in this prototype.</p>
            </>
          ) : (
            <p className="au-hint">From this project's connected integration.</p>
          )}
        </div>
      </div>
      {template && (
        <div className="au-panel" data-au-panel="schedule trigger" hidden={!shown("schedule trigger")}>
          {automationEventKind(v.event) === "github.issue" && (
            <StField label="Action">
              <select value={v.action} onChange={(e) => set({ action: e.target.value as AutomationValues["action"] })}>
                <option value="agent">Run my agent</option>
                <option value="task">Create a task</option>
              </select>
            </StField>
          )}
          {v.action === "task" && (
            <p className="au-hint">
              Creates one task per delivery, assigned to you. No model spend. The prompt becomes its description.
            </p>
          )}
          <StField label="What should each run do?">
            <textarea
              name="auPrompt"
              rows={4}
              maxLength={1200}
              value={v.prompt}
              onChange={(e) => onChange({ ...v, prompt: e.target.value, promptIsTemplate: false })}
            />
          </StField>
        </div>
      )}
      <div className="au-panel au-vars" data-au-panel="schedule trigger" hidden={!shown("schedule trigger")}>
        <div className="au-var-list" role="group" aria-label="Insert a variable">
          <span>Insert</span>
          {Object.keys(values).map((key) => (
            <button key={key} type="button" className="au-var" onClick={() => insert(key)}>
              {`{{${key}}}`}
            </button>
          ))}
        </div>
        <p className="au-preview">
          <span>Sample run</span>
          <q data-au-preview>{render(v.prompt.trim() || AU_TEMPLATES[kind] || "", values)}</q>
        </p>
      </div>
      <div
        className="au-panel au-limits"
        data-au-panel="schedule trigger"
        hidden={!shown("schedule trigger") || v.action === "task"}
      >
        <div className="au-row">
          <StField label="Each run stops at">
            <LimitInput
              name="auPerRun"
              label="Each run stops at"
              value={v.perRun}
              onChange={(amount) => set({ perRun: Number(amount) })}
              max={100}
              options={AU_PER_RUN}
            />
          </StField>
          <StField label="Each month pauses at">
            <LimitInput
              name="auCap"
              label="Each month pauses at"
              value={v.cap}
              onChange={(amount) => set({ cap: Number(amount) })}
              max={10000}
            />
          </StField>
        </div>
        <StField label="Tell me">
          <select
            name="auReport"
            value={v.report}
            onChange={(e) => set({ report: e.target.value as AutomationValues["report"] })}
          >
            <Options options={AU_REPORT} />
          </select>
        </StField>
      </div>
    </fieldset>
  );
}

/* ---------- Dialogs ---------- */
function RunRow({
  agentId,
  run,
  onDecide,
}: {
  agentId: string;
  run: AutomationRun;
  onDecide: (action: "cloud" | "skip") => void;
}) {
  const dialog = useDialog();
  const [label, tone] = AU_OUTCOMES[run.outcome] ?? AU_OUTCOMES.nothing ?? ["", ""];
  const live = ["running", "continuing"].includes(run.outcome);
  const detail = run.reason || (run.summary && !live ? run.summary : "");
  return (
    <li className={`au-run ${tone}`}>
      <div className="au-run-main">
        <strong>
          Run {run.n} · {run.cause}
        </strong>
        <span>
          {cap(auDay(new Date(run.at).getTime()))}
          {run.cloud ? ` · ${builtIn()}, once` : ""}
          {detail && detail !== label ? ` · ${detail}` : ""}
        </span>
      </div>
      <span className={`au-outcome ${tone}`}>
        {live && <span className="boot-spinner" aria-hidden="true" />}
        {label}
      </span>
      <span className="au-run-cost">
        {live ? (
          ""
        ) : ["missed", "waiting", "blocked", "skipped"].includes(run.outcome) ? (
          <span aria-label="Nothing spent">$0.00</span>
        ) : (
          money(run.cost)
        )}
      </span>
      <span className="au-run-link">
        {run.event !== undefined && (
          <button
            type="button"
            className="link-button"
            aria-label={`View run ${run.n} in the conversation`}
            onClick={() => {
              dialog.close();
              go(`/agents/${agentId}`);
            }}
          >
            View
          </button>
        )}
      </span>
      {run.outcome === "missed" && !run.resolved && (
        <div className="au-run-actions">
          <button type="button" className="button small" onClick={() => onDecide("cloud")}>
            Run on {builtIn()}…
          </button>
          <button type="button" className="button small ghost" onClick={() => onDecide("skip")}>
            Skip
          </button>
        </div>
      )}
      {run.outcome === "waiting" && (
        <div className="au-run-actions">
          <button
            type="button"
            className="button small"
            onClick={() => openSettingsAt({ scope: "personal", section: "subscriptions" })}
          >
            AI access
          </button>
        </div>
      )}
    </li>
  );
}
function useAutomationQuery(workspaceId: string) {
  return useQuery({
    ...trpc.settings.getAutomation.queryOptions({ workspaceId }),
  });
}
function AutomationView({ workspaceId }: { workspaceId: string }) {
  const au = useAutomationQuery(workspaceId).data;
  const agent = useAgentSettings(workspaceId).data;
  const repos = useRepos(agent?.projectId).data ?? [];
  const dialog = useDialog();
  const notify = useNotify();
  const [demoOpen, setDemoOpen] = useState(false);
  const live = useMe().data?.runtime?.mode === "live";
  if (!au) return <p className="meta">Loading…</p>;
  const repoName =
    au.when.kind === "trigger" ? (repos.find((r) => r.id === (au.when as { repo: string }).repo)?.name ?? "") : "";
  const paused = au.status === "paused";
  const pct = Math.min(100, Math.round((au.spent / au.cap) * 100));
  const status = paused
    ? au.pauseReason === "cap"
      ? "Paused · monthly cap reached"
      : au.pauseReason && au.pauseReason !== "user"
        ? `Paused · ${au.pauseReason}`
        : "Paused by you"
    : "Active";
  const nextRun = au.nextRun ? new Date(au.nextRun).getTime() : 0;
  const when =
    au.when.kind === "schedule"
      ? paused
        ? "No runs while paused"
        : `Next run ${auDay(nextRun)} · ${auRel(nextRun)}`
      : au.runs.length
        ? `Last event ${auRel(new Date(au.runs.at(-1)!.at).getTime())}`
        : "Waiting for the first event";
  const act = async (action: "run-now" | "simulate" | "pause" | "resume" | "cloud" | "skip", runId?: string) => {
    try {
      const next = await call("automationAction", { automationId: au.id, action, ...(runId ? { runId } : {}) });
      const last = next?.runs.at(-1);
      if (action === "run-now" || action === "simulate")
        notify(
          last?.outcome === "running"
            ? `Run ${last.n} started.`
            : last
              ? `Run ${last.n}: ${(AU_OUTCOMES[last.outcome]?.[0] ?? "").toLowerCase()}.`
              : "Run started.",
        );
      if (action === "pause") notify("Automation paused. The agent is unchanged.");
      if (action === "resume") notify("Automation resumed.");
      if (action === "cloud")
        notify(
          last?.outcome === "running" ? `Run ${last.n} started on ${builtIn()}, once.` : "That run couldn’t start.",
        );
      if (action === "skip") notify(`Run ${au.runs.find((r) => r.id === runId)?.n} skipped.`);
      if (action === "cloud") openAutomation(dialog, workspaceId);
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  const demo: [string, "simulate"] = [
    au.when.kind === "schedule" ? "Fast-forward to the next run" : AU_EVENTS[au.when.event].demo,
    "simulate",
  ];
  return (
    <div className="au-view" data-agent={workspaceId}>
      <div className="au-summary">
        <span className="au-summary-icon" aria-hidden="true">
          <Icon name={automationIcon(au)} size={16} />
        </span>
        <div>
          <strong>{whenText(au.when, repoName)}</strong>
          <p>
            {when}
            {au.when.kind === "schedule" ? ` · ${au.when.tz || tz()}` : ""}
          </p>
        </div>
        <StatusLine label={status} status={paused ? "paused" : "running"} />
      </div>
      <blockquote className="au-template">
        <span>Each run</span>
        <p>
          <Tokens template={au.prompt} />
        </p>
      </blockquote>
      <div className="au-budget">
        <div
          className={`au-budget-bar ${pct >= 100 ? "full" : pct >= 80 ? "warn" : ""}`}
          role="img"
          aria-label={`${money(au.spent)} of ${money(au.cap)} used this month`}
        >
          <span style={{ width: `${pct}%` }} />
        </div>
        <p>
          <strong>{money(au.spent)}</strong> of {money(au.cap)} this month · each run stops at {money(au.perRun)} ·{" "}
          {au.report === "attention"
            ? "tells you when it needs you or has changes"
            : "tells you only when it needs an answer"}
        </p>
      </div>
      <div className="au-actions">
        <button type="button" className="button small" disabled={paused} onClick={() => void act("run-now")}>
          <Icon name="play" size={12} />
          Run now
        </button>
        <button type="button" className="button small" onClick={() => void act(paused ? "resume" : "pause")}>
          <Icon name={paused ? "play" : "pause"} size={12} />
          {paused ? "Resume automation" : "Pause automation"}
        </button>
        <button type="button" className="button small" onClick={() => openEditor(dialog, workspaceId, au)}>
          <Icon name="edit" size={12} />
          Edit
        </button>
      </div>
      <section className="au-runs" aria-labelledby="au-runs-h">
        <h3 id="au-runs-h">Runs</h3>
        {au.runs.length ? (
          <ol className="au-run-list">
            {[...au.runs]
              .reverse()
              .slice(0, 8)
              .map((r) => (
                <RunRow
                  key={r.id}
                  agentId={workspaceId}
                  run={r}
                  onDecide={(action) =>
                    action === "cloud" ? openCloud(dialog, workspaceId, au, r) : void act("skip", r.id)
                  }
                />
              ))}
          </ol>
        ) : (
          <p className="meta au-empty">No runs yet.</p>
        )}
      </section>
      {!live && (
        <details className="au-demo" open={demoOpen} onToggle={(e) => setDemoOpen(e.currentTarget.open)}>
          <summary>Demo · simulate</summary>
          <p className="meta">
            Inject a sample event to test this automation. Connected services also send verified events.
          </p>
          <button type="button" className="button small" disabled={paused} onClick={() => void act(demo[1])}>
            {demo[0]}
          </button>
        </details>
      )}
      <p className="meta au-foot">
        Pausing or deleting the automation leaves {au.agentName} and its workspace as they are. Pausing the agent is
        separate.
      </p>
    </div>
  );
}
function DeleteFooter({ workspaceId }: { workspaceId: string }) {
  const dialog = useDialog();
  return (
    <>
      <button type="button" className="button danger au-delete" onClick={() => openDelete(dialog, workspaceId)}>
        Delete automation
      </button>
      <button className="button primary" onClick={dialog.close}>
        Done
      </button>
    </>
  );
}
function OpenAutomation({ workspaceId }: { workspaceId: string }) {
  const query = useAutomationQuery(workspaceId);
  const dialog = useDialog();
  useEffect(() => {
    if (query.isSuccess && query.data === null) openEditor(dialog, workspaceId, null);
    if (query.data?.runs.some((r) => ["changes", "notes"].includes(r.outcome) && !r.seen))
      void call("automationAction", { automationId: query.data.id, action: "seen" }).catch(() => undefined);
    // Once, when the automation loads.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [query.isSuccess]);
  return <AutomationView workspaceId={workspaceId} />;
}
export function openAutomation(dialog: DialogApiLike, workspaceId: string) {
  dialog.open({
    title: "Schedule and triggers",
    className: "au-dialog",
    body: <OpenAutomation key={workspaceId} workspaceId={workspaceId} />,
    footer: <DeleteFooter workspaceId={workspaceId} />,
  });
}
function Editor({
  workspaceId,
  au,
  initial,
}: {
  workspaceId: string;
  au: Automation | null;
  initial?: Partial<AutomationValues> | undefined;
}) {
  const agent = useAgentSettings(workspaceId).data;
  const repos = useRepos(agent?.projectId).data ?? [];
  const dialog = useDialog();
  const notify = useNotify();
  const [values, setValues] = useState(() => ({ ...valuesOf(au), ...initial }));
  if (!agent) return <p className="meta">Loading…</p>;
  const submit = async () => {
    const issue =
      problem(
        values,
        repos.filter((r) => r.github).map((r) => r.id),
      ) ??
      (values.prompt.trim().length < 3
        ? (["Describe what each run should do.", "auPrompt"] as [string, string])
        : null);
    if (issue) {
      notify(issue[0], { tone: "warn" });
      document.querySelector<HTMLElement>(`#au-form [name="${issue[1]}"]`)?.focus();
      return;
    }
    try {
      await call("saveAutomation", {
        workspaceId,
        action: values.action,
        when: toWhen(values),
        prompt: values.prompt.trim(),
        perRun: values.perRun,
        cap: values.cap,
        report: values.report,
        expectedRevision: au?.revision ?? 0,
      });
      openAutomation(dialog, workspaceId);
      notify(au ? "Automation saved for future runs." : "Automation created.");
    } catch (error) {
      notify(errorMessage(error), { tone: "warn" });
    }
  };
  return (
    <form
      id="au-form"
      className="au-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p className="au-intro">
        {au
          ? `Changes apply to ${agent.name}’s next runs. Past runs stay as they were.`
          : `Run ${agent.name} on a schedule or when something happens. Each run is capped, and you choose when Veltic tells you.`}
      </p>
      <AutomationFields
        values={values}
        onChange={setValues}
        projectId={agent.projectId}
        template
        runs={au?.runs ?? []}
      />
    </form>
  );
}
export function openEditor(
  dialog: DialogApiLike,
  workspaceId: string,
  au: Automation | null,
  initial?: Partial<AutomationValues>,
) {
  dialog.open({
    title: au ? "Edit automation" : "Schedule and triggers",
    className: "au-dialog",
    body: (
      <Editor key={`${workspaceId}:${au?.revision ?? "new"}`} workspaceId={workspaceId} au={au} initial={initial} />
    ),
    footer: (
      <>
        <button
          type="button"
          className="button"
          onClick={() => (au ? openAutomation(dialog, workspaceId) : dialog.close())}
        >
          {au ? "Back" : "Cancel"}
        </button>
        <button className="button primary" type="submit" form="au-form">
          {au ? "Save automation" : "Create automation"}
        </button>
      </>
    ),
  });
}
function DeleteConfirm({ workspaceId }: { workspaceId: string }) {
  const agent = useAgentSettings(workspaceId).data;
  return (
    <p>
      Future runs of <strong>{agent?.name}</strong> stop. The agent, its workspace and past runs in the conversation
      stay.
    </p>
  );
}
function DeleteConfirmButton({ workspaceId }: { workspaceId: string }) {
  const query = useAutomationQuery(workspaceId);
  const agent = useAgentSettings(workspaceId).data;
  const dialog = useDialog();
  const notify = useNotify();
  return (
    <button
      className="button danger"
      onClick={async () => {
        if (!query.data) return;
        try {
          await call("automationAction", { automationId: query.data.id, action: "delete" });
          dialog.close();
          notify(`Automation deleted. ${agent?.name} is still here.`);
        } catch (error) {
          notify(errorMessage(error), { tone: "warn" });
        }
      }}
    >
      Delete automation
    </button>
  );
}
function openDelete(dialog: DialogApiLike, workspaceId: string) {
  dialog.open({
    title: "Delete this automation?",
    className: "au-dialog",
    body: <DeleteConfirm workspaceId={workspaceId} />,
    footer: (
      <>
        <button className="button" autoFocus onClick={() => openAutomation(dialog, workspaceId)}>
          Keep automation
        </button>
        <DeleteConfirmButton workspaceId={workspaceId} />
      </>
    ),
  });
}
function CloudBody({ workspaceId, au, run }: { workspaceId: string; au: Automation; run: AutomationRun }) {
  const agent = useAgentSettings(workspaceId).data;
  const compute = useComputeProfile().data;
  const limit = Math.min(au.perRun, Math.max(0, au.cap - au.spent));
  return (
    <>
      <p>
        {run.reason} when run {run.n} was due, {auDay(new Date(run.at).getTime())}. Veltic can run this once on{" "}
        {computeName(compute)} from your last saved files, then stop. {agent?.name} stays on its machine.
      </p>
      <dl className="au-facts">
        <div>
          <dt>Compute</dt>
          <dd>{compute ? `${compute.cost.label} · ${compute.cost.note}` : "Checking…"}</dd>
        </div>
        <div>
          <dt>This run</dt>
          <dd>
            Stops at {money(limit)}
            {agent?.source === "veltic" ? ", model use included" : `; your plan covers the model`}
          </dd>
        </div>
      </dl>
    </>
  );
}
function openCloud(dialog: DialogApiLike, workspaceId: string, au: Automation, run: AutomationRun) {
  dialog.open({
    title: `Run once on ${builtIn()}?`,
    className: "au-dialog",
    body: <CloudBody workspaceId={workspaceId} au={au} run={run} />,
    footer: <CloudFooter workspaceId={workspaceId} au={au} run={run} />,
  });
}
function CloudFooter({ workspaceId, au, run }: { workspaceId: string; au: Automation; run: AutomationRun }) {
  const dialog = useDialog();
  const notify = useNotify();
  return (
    <>
      <button className="button" onClick={() => openAutomation(dialog, workspaceId)}>
        Back
      </button>
      <button
        className="button primary"
        onClick={async () => {
          try {
            const next = await call("automationAction", { automationId: au.id, action: "cloud", runId: run.id });
            const last = next?.runs.at(-1);
            notify(
              last?.outcome === "running" ? `Run ${last.n} started on ${builtIn()}, once.` : "That run couldn’t start.",
            );
            openAutomation(dialog, workspaceId);
          } catch (error) {
            notify(errorMessage(error), { tone: "warn" });
          }
        }}
      >
        Run on {builtIn()}
      </button>
    </>
  );
}

/* Your automations' attention items for Needs you (automations.js auAttention). */
export function useAutomationAttention(projectId?: string) {
  const list = useQuery(trpc.settings.listAutomations.queryOptions({})).data ?? [];
  return list
    .filter((au) => !projectId || au.projectId === projectId)
    .flatMap((au) => {
      const items: Array<{
        tone: "warn" | "review";
        chip: string;
        title: string;
        detail: string;
        action: string;
        workspaceId: string;
      }> = [];
      const base = { workspaceId: au.workspaceId };
      if (au.status === "paused" && au.pauseReason === "cap")
        items.push({
          ...base,
          tone: "warn",
          chip: "Automation paused",
          title: `${au.agentName} · automation paused`,
          detail: `Monthly cap reached: ${money(au.spent)} of ${money(au.cap)}. Raise the cap, or runs wait for next month.`,
          action: "Review",
        });
      const missed = au.runs.filter((r) => r.outcome === "missed" && !r.resolved).at(-1);
      if (missed)
        items.push({
          ...base,
          tone: "warn",
          chip: "Missed run",
          title: `${au.agentName} missed a run`,
          detail: `${missed.reason} when run ${missed.n} was due, ${auDay(new Date(missed.at).getTime())}. Run it on ${builtIn()}, or skip it.`,
          action: "Decide",
        });
      const last = au.runs.at(-1);
      if (last && ["waiting", "blocked"].includes(last.outcome) && !last.resolved)
        items.push({
          ...base,
          tone: "warn",
          chip: last.outcome === "waiting" ? "Run waiting" : "Run blocked",
          title: `${au.agentName} · run ${last.outcome === "waiting" ? "waiting" : "didn’t start"}`,
          detail: last.reason ?? "",
          action: "Open",
        });
      if (au.report === "attention")
        for (const run of au.runs.filter((r) => ["changes", "notes"].includes(r.outcome) && !r.seen))
          items.push({
            ...base,
            tone: "review",
            chip: "Run finished",
            title: `${au.agentName} · ${run.summary}`,
            detail: `Run ${run.n} · ${run.cause} · ${money(run.cost)}`,
            action: "Review",
          });
      return items;
    });
}
