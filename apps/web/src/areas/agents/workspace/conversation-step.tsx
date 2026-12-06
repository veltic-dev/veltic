import { startupProgress, type AgentEvent, type PlanItem, type StartupProgress, type Workspace } from "@veltic/shared";
import { useEffect, useState, type ReactNode } from "react";
import { Icon, type IconName } from "../../../lib/icons.tsx";
import { RedactedText } from "../../secrets/redaction.tsx";
import { activityOf } from "./tool-activity.tsx";
import { elapsedLabel, isPlanUpdate } from "./conversation-steps.ts";
import "./conversation-steps.css";

function useClock(running: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

const runStateText: Record<Workspace["status"], string> = {
  starting: "Starting",
  running: "Running",
  waiting: "Waiting for an answer",
  paused: "Paused",
  stopped: "Stopped",
  done: "Incomplete",
  failed: "Interrupted",
};
const runStateIcon: Record<Workspace["status"], IconName> = {
  starting: "clock",
  running: "play",
  waiting: "chat",
  paused: "pause",
  stopped: "stop",
  done: "alert",
  failed: "alert",
};

export function ConversationStep({
  step,
  events,
  messages,
  actions,
  notices,
  state,
  summary,
}: {
  step: PlanItem;
  events: AgentEvent[];
  messages: ReactNode[];
  actions: ReactNode[];
  notices: ReactNode[];
  state: Workspace["status"];
  summary?: string;
}) {
  const working = ["doing", "in_progress"].includes(step.status);
  const active = state === "running" && working;
  const status =
    step.status === "done" ? "Done" : step.status === "dropped" ? "Dropped" : working ? runStateText[state] : "Pending";
  const phase = `${step.status}:${active}`;
  const [disclosure, setDisclosure] = useState<{ phase: string; open: boolean } | null>(null);
  const open = disclosure?.phase === phase ? disclosure.open : active && !matchMedia("(max-width: 760px)").matches;
  const now = useClock(active);
  const tools = events.flatMap((event) => {
    const activity = activityOf(event);
    return activity ? [activity.tool] : [];
  });
  const duration = tools.reduce(
    (sum, tool) =>
      sum +
      (tool.durationMs ?? (tool.status === "running" && active ? Math.max(0, now - Date.parse(tool.startedAt)) : 0)),
    0,
  );
  const count = `${actions.length} ${actions.length === 1 ? "action" : "actions"}`;
  return (
    <section
      className="conversation-step"
      data-testid="conversation-step"
      data-status={step.status}
      aria-label={step.text}
    >
      <div className="conversation-step-heading">
        <Icon
          name={
            step.status === "done"
              ? "checkCircle"
              : step.status === "dropped"
                ? "minus"
                : working
                  ? runStateIcon[state]
                  : "clock"
          }
          size={15}
        />
        <h3>
          <RedactedText text={step.text} />
        </h3>
        <span className="sr-only">{status}</span>
        {duration > 0 && <time aria-label="Step duration">{elapsedLabel(duration)}</time>}
      </div>
      {(summary || !messages.length) && (
        <p className="conversation-step-summary">
          <RedactedText
            text={
              summary ??
              step.note ??
              (actions.length
                ? `${count}${duration > 0 ? ` · ${elapsedLabel(duration)}` : ""}`
                : active
                  ? "Working on this step"
                  : step.status === "dropped"
                    ? "Skipped"
                    : step.status === "done"
                      ? "Completed"
                      : working
                        ? status
                        : "Waiting to start")
            }
          />
        </p>
      )}
      {messages}
      {actions.length > 0 && (
        <details
          className="step-actions"
          open={open}
          onToggle={(event) => setDisclosure({ phase, open: event.currentTarget.open })}
        >
          <summary>{count}</summary>
          <div>{actions}</div>
        </details>
      )}
      {notices}
    </section>
  );
}

const startupLabels: Record<StartupProgress["stage"], string> = {
  machine_created: "Machine created",
  volume_attached: "Volume attached",
  repositories_cloned: "Repositories cloned",
  agent_ready: "Agent ready",
};

export function StartupRow({ w, events }: { w: Workspace; events: AgentEvent[] }) {
  const progress = new Map<StartupProgress["stage"], StartupProgress>();
  const lastActivity = events.findLastIndex(
    (event) => !isPlanUpdate(event) && (typeof event.data.stepId === "string" || activityOf(event)),
  );
  const startup = events.slice(lastActivity + 1);
  if (w.status === "starting") {
    const saved = w.body.live as { startup?: Record<string, unknown> } | undefined;
    for (const value of Object.values(saved?.startup ?? {})) {
      const parsed = startupProgress.safeParse(value);
      if (parsed.success) progress.set(parsed.data.stage, parsed.data);
    }
  }
  for (const event of startup) {
    const parsed = startupProgress.safeParse(event.data.startup);
    if (parsed.success) progress.set(parsed.data.stage, parsed.data);
  }
  const visible = w.status === "starting" || progress.size > 0;
  return visible ? (
    <StartupProgressRow
      steps={[...progress.values()]}
      starting={w.status === "starting"}
      fallback={String(w.body.progress ?? "Preparing your private workspace")}
    />
  ) : null;
}

function StartupProgressRow({
  steps,
  starting,
  fallback,
}: {
  steps: StartupProgress[];
  starting: boolean;
  fallback: string;
}) {
  const stages = Object.keys(startupLabels) as StartupProgress["stage"][];
  const failed = steps.some((step) => step.status === "failed");
  const pending = stages.find((stage) => !steps.some((step) => step.stage === stage));
  let previous: StartupProgress | undefined;
  return (
    <section className="conversation-startup" aria-label="Starting your sandbox" role="status" aria-atomic="false">
      <h3>
        <Icon name="clock" size={15} />
        Starting your sandbox
      </h3>
      {steps.length ? (
        <ol>
          {stages.map((stage) => {
            const step = steps.find((candidate) => candidate.stage === stage);
            if (!step && !starting) return null;
            const status = step?.status ?? (stage === pending && !failed ? "running" : "pending");
            const duration = step && previous ? Math.max(0, Date.parse(step.at) - Date.parse(previous.at)) : undefined;
            if (step) previous = step;
            return (
              <li key={stage} data-status={status}>
                <Icon name={status === "completed" ? "check" : status === "failed" ? "alert" : "clock"} size={12} />
                <span>
                  <RedactedText text={startupLabels[stage]} />
                  <span className="sr-only"> · {status}</span>
                </span>
                {duration !== undefined && (
                  <time aria-label={`${startupLabels[stage]} duration`}>{elapsedLabel(duration)}</time>
                )}
              </li>
            );
          })}
        </ol>
      ) : (
        <p>
          <RedactedText text={fallback} />
        </p>
      )}
      {steps.length > 0 && !steps.some((step) => step.stage === "agent_ready" && step.status === "completed") && (
        <p>
          <RedactedText text={fallback} />
        </p>
      )}
    </section>
  );
}
