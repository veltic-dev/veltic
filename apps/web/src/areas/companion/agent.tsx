import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { AgentEvent, Workspace } from "@veltic/shared";
import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { trpc } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useProject } from "../../lib/session.ts";
import { StatePill } from "../../lib/ui.tsx";
import { Diff, StatsLabel } from "../agents/diff.tsx";
import { body, useAgentMutation, useChanges, useEvents, useWorkspace } from "../agents/hooks.ts";
import { openQuestion, usageOf } from "../agents/util.ts";
import { ConversationStep, StartupRow } from "../agents/workspace/conversation-step.tsx";
import {
  conversationRuns,
  isPlanUpdate,
  stepAssignments,
  stepKey,
  stepSummary,
} from "../agents/workspace/conversation-steps.ts";
import { activityOf, ToolActivityRow } from "../agents/workspace/tool-activity.tsx";
import { isKeysQuestion } from "../secrets/question.tsx";
import { RedactedText } from "../secrets/redaction.tsx";
import { AgentActions } from "./agents.tsx";
import { Question } from "./home.tsx";
import { useAnswer } from "./data.ts";
import { budgetPercent, previewSandbox, spendLabel } from "./helpers.ts";
import { usePhoneSearch } from "./shell.tsx";
import { LoadError, Skeleton, Title, moveTab } from "./ui.tsx";

function Timeline({ w, events }: { w: Workspace; events: AgentEvent[] }) {
  const b = body(w);
  const runs = conversationRuns(events, b.live?.plan, b.live?.planFor).map((run) => {
    const assigned = stepAssignments(run);
    const final = run.events.findLast((event) => event.kind === "agent");
    if (final && (final.data.final === true || w.status === "done")) assigned.delete(final.seq);
    const steps = run.plan.map((step, index) => {
      const key = stepKey(step, index);
      const group = run.events.filter((event) => assigned.get(event.seq) === key);
      return { key, step, group, summary: group.findLast((event) => stepSummary(event)) };
    });
    return { ...run, assigned, steps };
  });
  const summaries = new Set(runs.flatMap((run) => run.steps.flatMap(({ summary }) => (summary ? [summary.seq] : []))));
  const headings = new Set<number>();
  let previousAuthor = "";
  for (const event of events) {
    if (
      summaries.has(event.seq) ||
      activityOf(event) ||
      isPlanUpdate(event) ||
      !event.text ||
      (event.kind === "question" && b.answered?.[String(event.seq)] === undefined)
    )
      continue;
    const author = event.kind === "user" ? "user" : "agent";
    if (author !== previousAuthor) headings.add(event.seq);
    previousAuthor = author;
  }
  const render = (event: AgentEvent) => {
    const activity = activityOf(event);
    if (activity) return <ToolActivityRow key={event.seq} activity={activity} disclosure={{}} />;
    if (
      isPlanUpdate(event) ||
      (event.kind === "question" && b.answered?.[String(event.seq)] === undefined) ||
      !event.text
    )
      return null;
    return (
      <article
        key={event.seq}
        className={`chat-message ${event.kind === "user" ? "from-user" : "from-agent"}`}
        aria-label={event.kind === "user" ? "Message from you" : "Agent update"}
      >
        {headings.has(event.seq) && (
          <div className="chat-message-heading">
            <strong>{event.kind === "user" ? "You" : w.name}</strong>
          </div>
        )}
        <p>
          <RedactedText text={event.text} />
          {event.kind === "question" && (
            <span className="question-hint answered">Answered: {b.answered?.[String(event.seq)]}</span>
          )}
        </p>
      </article>
    );
  };
  return (
    <div className="cp-timeline" role="log" aria-label="Agent conversation">
      <StartupRow w={w} events={events} />
      {runs.map((run) => {
        const { assigned } = run;
        const entries: ReactNode[] = [];
        let inserted = false;
        const steps = run.steps.map(({ key, step, group, summary: summaryEvent }) => {
          return (
            <ConversationStep
              key={key}
              step={step}
              events={group}
              messages={group
                .filter((event) => event.seq !== summaryEvent?.seq && !activityOf(event) && !isPlanUpdate(event))
                .map(render)}
              actions={group.filter((event) => activityOf(event) && !isPlanUpdate(event)).map(render)}
              notices={[]}
              state={w.status}
              summary={summaryEvent ? (stepSummary(summaryEvent) ?? undefined) : undefined}
            />
          );
        });
        for (const event of run.events) {
          if (!inserted && (assigned.has(event.seq) || isPlanUpdate(event))) {
            entries.push(...steps);
            inserted = true;
          }
          if (!assigned.has(event.seq)) entries.push(render(event));
        }
        if (!inserted) entries.push(...steps);
        return <Fragment key={run.key}>{entries}</Fragment>;
      })}
      {w.status === "running" && b.live?.draft && (
        <article className="chat-message from-agent streaming" aria-label="Agent is writing">
          {previousAuthor !== "agent" && <strong>{w.name}</strong>}
          <p>
            <RedactedText text={b.live.draft} />
          </p>
        </article>
      )}
      {!events.length && <p className="cp-empty">The agent's progress will appear here.</p>}
    </div>
  );
}
function Changes({ w }: { w: Workspace }) {
  const changes = useChanges(w.id, w.updatedAt);
  const [file, setFile] = useState<string | null>(null);
  const selected =
    changes.data?.changes.find((change) => `${change.repo}/${change.file}` === file) ?? changes.data?.changes[0];
  return (
    <section aria-label="Workspace changes">
      <p className="cp-help">Share changes, discard them or ask about a line on a computer.</p>
      {changes.isPending ? (
        <Skeleton />
      ) : changes.error ? (
        <LoadError retry={() => void changes.refetch()} />
      ) : (
        <>
          <div className="cp-group cp-file-list" role="region" aria-label="Changed files">
            {changes.data?.changes.map((change) => (
              <button
                className="cp-list-row"
                key={`${change.repo}/${change.file}`}
                aria-pressed={selected === change}
                onClick={() => setFile(`${change.repo}/${change.file}`)}
              >
                <Icon name="file" size={16} />
                <span className="cp-list-copy">
                  <strong>{change.file}</strong>
                  <small>{change.repo}</small>
                </span>
                <StatsLabel before={change.base} after={change.content} />
              </button>
            ))}
          </div>
          {selected ? (
            <div className="cp-diff">
              <h3>{selected.file}</h3>
              {selected.binary ? (
                <p className="cp-empty">{selected.message ?? "Binary file changed. Open it on a computer."}</p>
              ) : (
                <Diff before={selected.base} after={selected.content} label={`Changes in ${selected.file}`} />
              )}
            </div>
          ) : (
            <p className="cp-empty">No working changes yet.</p>
          )}
          {changes.data?.warnings?.map((warning) => (
            <p key={`${warning.repo}/${warning.file}`} className="cp-help">
              {warning.file}: {warning.reason}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
function Preview({ w }: { w: Workspace }) {
  const preview = useQuery({
    ...trpc.agents.livePreview.queryOptions({ workspaceId: w.id }),
    enabled: w.status !== "stopped" && w.status !== "starting",
    refetchInterval: false,
  });
  const [reload, setReload] = useState(0);
  if (w.status === "stopped") return <p className="cp-empty">Workspace stopped. Start it to see the preview.</p>;
  if (w.status === "starting")
    return (
      <p className="cp-empty" role="status">
        Starting your workspace
      </p>
    );
  if (preview.isPending) return <Skeleton />;
  if (preview.error) return <LoadError retry={() => void preview.refetch()}>Preview unavailable.</LoadError>;
  return preview.data?.url ? (
    <section className="cp-preview" aria-label="App preview">
      <div className="cp-controls">
        <button
          className="button"
          onClick={() => {
            setReload(reload + 1);
            void preview.refetch();
          }}
        >
          <Icon name="refresh" size={15} />
          Reload
        </button>
        <a className="button" href={preview.data.url} target="_blank" rel="noreferrer">
          Open
          <Icon name="external" size={15} />
        </a>
      </div>
      <iframe
        key={reload}
        title="App preview"
        src={preview.data.url}
        sandbox={previewSandbox(preview.data.url, location.origin)}
      />
    </section>
  ) : (
    <p className="cp-empty">{preview.data?.message || "No preview configured. Set up your app on a computer."}</p>
  );
}
export function Agent() {
  const { workspaceId } = useParams({ strict: false }) as { workspaceId: string };
  const workspace = useWorkspace(workspaceId);
  const events = useEvents(workspaceId);
  const w = workspace.data;
  const project = useProject(w?.projectId);
  const { search, update } = usePhoneSearch();
  const [text, setText] = useState("");
  const composer = useRef<HTMLFormElement>(null);
  const showsComposer = Boolean(w) && !search.tab;
  useLayoutEffect(() => {
    if (!showsComposer) return;
    const form = composer.current;
    if (!form) return;
    const shell = form.closest<HTMLElement>(".cp-shell")!;
    const changed = () => shell.style.setProperty("--cp-composer-height", `${form.offsetHeight}px`);
    changed();
    const observer = new ResizeObserver(changed);
    observer.observe(form);
    return () => {
      observer.disconnect();
      shell.style.removeProperty("--cp-composer-height");
    };
  }, [showsComposer]);
  const answer = useAnswer();
  const send = useAgentMutation("send", { onDone: () => setText("") });
  useLayoutEffect(() => {
    if (!text && composer.current) {
      const field = composer.current.querySelector("textarea");
      if (field) field.style.height = "auto";
    }
  }, [text]);
  const back = (
    <header className="cp-agent-header">
      <div className="cp-agent-topbar">
        <Link className="cp-topbar-back" aria-label="Back" to="/m/agents" search={{ insets: search.insets }}>
          <Icon name="chevronL" size={24} />
        </Link>
        <h1 id="companion-title" tabIndex={-1}>
          Agent
        </h1>
        <span />
      </div>
    </header>
  );
  if (workspace.isPending)
    return (
      <>
        {back}
        <Skeleton />
      </>
    );
  if (!w)
    return (
      <>
        {back}
        <LoadError retry={() => void workspace.refetch()}>This agent is unavailable, or is no longer yours.</LoadError>
      </>
    );
  const b = body(w);
  const usage = usageOf(b);
  const tab = search.tab ?? "progress";
  const pending = openQuestion(events.data ?? [], b);
  const secure = Boolean(
    pending?.data.requiresSecureInput || pending?.data.kind === "secret" || isKeysQuestion(pending),
  );
  const input = { workspaceId, expectedRevision: w.revision, message: text.trim(), timing: "now" as const };
  const submitMessage = () => {
    if (!text.trim() || secure || send.isPending || answer.isPending) return;
    if (pending)
      answer.mutate(
        { workspaceId, expectedRevision: w.revision, seq: pending.seq, answer: text.trim() },
        { onSuccess: () => setText("") },
      );
    else send.mutate(input);
  };
  return (
    <>
      <header className="cp-agent-header">
        <div className="cp-agent-topbar">
          <Link className="cp-topbar-back" aria-label="Back" to="/m/agents" search={{ insets: search.insets }}>
            <Icon name="chevronL" size={24} />
          </Link>
          <Title
            title={w.name}
            subtitle={
              <>
                <span>{project?.name}</span>
                <StatePill status={w.status} />
                <span className={budgetPercent(usage.total, usage.limit) >= 80 ? "cp-spend-warning" : undefined}>
                  {spendLabel(usage.total, usage.limit)}
                </span>
              </>
            }
          />
          <AgentActions w={w} />
        </div>
        <div className="cp-segments" role="tablist" aria-label="Agent view" onKeyDown={moveTab}>
          {(["progress", "changes", "preview"] as const).map((name) => (
            <button
              key={name}
              role="tab"
              tabIndex={tab === name ? 0 : -1}
              aria-selected={tab === name}
              aria-controls={`cp-panel-${name}`}
              id={`cp-tab-${name}`}
              onClick={() => update({ tab: name === "progress" ? undefined : name }, true)}
            >
              {name[0]!.toUpperCase() + name.slice(1)}
            </button>
          ))}
        </div>
      </header>
      <div role="tabpanel" id={`cp-panel-${tab}`} aria-labelledby={`cp-tab-${tab}`}>
        {tab === "progress" && (
          <>
            {w.status === "starting" && (
              <p className="cp-boot" role="status">
                Starting your workspace
              </p>
            )}
            {events.isPending ? (
              <Skeleton />
            ) : events.error ? (
              <LoadError retry={() => void events.refetch()} />
            ) : (
              <Timeline w={w} events={events.data ?? []} />
            )}
            {pending && project && (
              <section className="cp-question" aria-label="Pending question">
                <span className="cp-attention-label">Needs your answer</span>
                <h2>{pending.text}</h2>
                <Question
                  need={{
                    kind: "question",
                    project,
                    agent: { id: w.id, name: w.name, revision: w.revision, status: w.status },
                    task: null,
                    text: pending.text,
                    occurredAt: pending.createdAt,
                    seq: pending.seq,
                    workspaceRevision: w.revision,
                    options: (pending.data.options as string[]) ?? [],
                    requiresSecureInput: secure,
                    reviewId: null,
                  }}
                />
              </section>
            )}
          </>
        )}
        {tab === "changes" && <Changes w={w} />}
        {tab === "preview" && <Preview w={w} />}
      </div>
      {tab === "progress" && (
        <form
          className="cp-composer"
          ref={composer}
          onSubmit={(event) => {
            event.preventDefault();
            submitMessage();
          }}
        >
          {w.status === "stopped" && <p className="cp-help">Sending starts your workspace.</p>}
          <div className="cp-message-field">
            <label className="sr-only" htmlFor="cp-message">
              Message {w.name}
            </label>
            <textarea
              id="cp-message"
              value={text}
              rows={1}
              aria-describedby="cp-message-description"
              disabled={secure}
              placeholder={
                secure ? "Add these keys on a computer" : pending ? "Or type your own answer" : "Message your agent"
              }
              onChange={(event) => {
                setText(event.target.value);
                event.target.style.height = "auto";
                event.target.style.height = `${Math.min(event.target.scrollHeight, 118)}px`;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  submitMessage();
                }
              }}
            />
            <span className="sr-only" id="cp-message-description">
              Only you and your agent.
            </span>
            <button
              className="cp-send"
              aria-label={pending ? "Send answer" : "Send"}
              disabled={!text.trim() || secure || send.isPending || answer.isPending || w.status === "starting"}
            >
              <Icon name="arrowD" size={20} />
            </button>
          </div>
        </form>
      )}
    </>
  );
}
