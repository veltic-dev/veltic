import { Link } from "@tanstack/react-router";
import type { CompanionNeed } from "@veltic/shared";
import { useLayoutEffect, useRef, useState } from "react";
import { plural, relativeTime } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { QuickAnswers } from "../agents/workspace/question-answers.tsx";
import { decisionError, QUESTION_CHANGED, useAnswer, useHome, useHomeLayout } from "./data.ts";
import { sortNeeds, spendLabel } from "./helpers.ts";
import { usePhoneSearch } from "./shell.tsx";
import { haptic, LoadError, Section, Skeleton, Title } from "./ui.tsx";

const labels = {
  question: "Question",
  failure: "Failed",
  limit: "At limit",
  review: "Review",
};
export function Question({ need }: { need: CompanionNeed }) {
  const answer = useAnswer();
  return (
    <>
      {need.requiresSecureInput ? (
        <p className="cp-help">Add these keys on a computer</p>
      ) : (
        <QuickAnswers
          options={need.options}
          disabled={answer.isPending}
          onAnswer={(text) => {
            if (!need.agent || need.seq === null || need.workspaceRevision === null) return;
            answer.mutate(
              { workspaceId: need.agent.id, seq: need.seq, expectedRevision: need.workspaceRevision, answer: text },
              { onSuccess: haptic },
            );
          }}
        />
      )}
      {answer.error && (
        <p role="alert" className="form-error">
          {decisionError(answer.error, QUESTION_CHANGED)}
        </p>
      )}
    </>
  );
}
export function AskField() {
  const [text, setText] = useState("");
  const { update } = usePhoneSearch();
  return (
    <form
      className="cp-ask-field"
      onSubmit={(event) => {
        event.preventDefault();
        update({ ask: 1, compose: undefined, q: text.trim() || undefined });
      }}
    >
      <Icon name="sparkles" size={19} />
      <input
        aria-label="Ask Veltic"
        placeholder="Ask Veltic anything…"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button className="icon-button" aria-label="Open Ask">
        <Icon name="arrowR" />
      </button>
    </form>
  );
}
function NeedCard({ need }: { need: CompanionNeed }) {
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const element = text.current!;
    const check = () => {
      if (!expanded) setClipped(element.scrollHeight > element.clientHeight + 1);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [expanded]);
  const header = (
    <>
      <div className="cp-row-meta">
        <span>
          <Glyph project={need.project} size="small" />
          {need.project.name}
          <span className="cp-attention-label">{labels[need.kind]}</span>
        </span>
        <span>
          <time dateTime={need.occurredAt}>{relativeTime(need.occurredAt)}</time>
          <Icon name="chevronR" size={14} />
        </span>
      </div>
      <h3>{need.task?.title ?? need.agent?.name ?? need.project.name}</h3>
    </>
  );
  return (
    <article
      className={`cp-attention-row is-${need.kind}`}
      aria-label={`${labels[need.kind]}: ${need.agent?.name ?? need.task?.title ?? need.project.name}`}
    >
      {need.agent ? (
        <Link className="cp-need-header" to="/m/agents/$workspaceId" params={{ workspaceId: need.agent.id }}>
          {header}
        </Link>
      ) : (
        <Link
          className="cp-need-header"
          to="/m/projects/$projectId"
          params={{ projectId: need.project.id }}
          search={{ task: need.task?.id }}
        >
          {header}
        </Link>
      )}
      <p ref={text} className={`cp-need-text${expanded ? " is-expanded" : ""}`}>
        {need.text}
      </p>
      {clipped && (
        <button className="cp-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Less" : "More"}
        </button>
      )}
      {need.kind === "question" && <Question need={need} />}
      {need.kind === "limit" && (
        <p className="cp-computer">
          <Icon name="monitor" size={15} />
          Raise on a computer
        </p>
      )}
      {need.kind === "review" && (
        <>
          {need.rubricSummary && <p className="cp-help">{need.rubricSummary}</p>}
          <p className="cp-computer">
            <Icon name="monitor" size={15} />
            Review on a computer
          </p>
        </>
      )}
    </article>
  );
}
export function Home() {
  const home = useHome();
  const { hidden } = useHomeLayout();
  const data = home.data;
  return (
    <>
      <Title title="Home" />
      {home.isPending ? (
        <Skeleton />
      ) : home.error ? (
        <LoadError retry={() => void home.refetch()} />
      ) : (
        data && (
          <>
            <Section title="Needs you" action={<span>{data.needsYou.length || "All clear"}</span>}>
              <div className="cp-attention-list">
                {sortNeeds(data.needsYou).map((need, index) => (
                  <NeedCard need={need} key={`${need.kind}-${need.agent?.id ?? need.reviewId}-${need.seq}-${index}`} />
                ))}
              </div>
              {!data.needsYou.length && (
                <p className="cp-empty">
                  Nothing needs you. Questions, spending limits and reviews appear here when you can act on them.
                </p>
              )}
            </Section>
            {!hidden.includes("ask") && (
              <Section title="Ask Veltic">
                <AskField />
              </Section>
            )}
            {!hidden.includes("working") && (
              <Section title="Working now" action={<Link to="/m/agents">All agents</Link>}>
                {data.workingNow.length ? (
                  <div className="cp-strip">
                    {data.workingNow.map((agent) => (
                      <Link
                        className="cp-working-card"
                        key={agent.id}
                        to="/m/agents/$workspaceId"
                        params={{ workspaceId: agent.id }}
                      >
                        <strong>
                          <Glyph project={agent.project} size="small" />
                          {agent.name}
                          <span className="dot running" aria-hidden="true" />
                        </strong>
                        <p className="cp-working-progress">
                          {agent.currentPlanStep ?? "Working through the next step"}
                        </p>
                        <small>{spendLabel(agent.spend, agent.limit)}</small>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <p className="cp-empty">Your running agents appear here.</p>
                )}
              </Section>
            )}
            {!hidden.includes("brief") && (
              <Section
                title="Morning brief"
                action={
                  data.brief.newCount + data.brief.stillOpenCount > 0 && (
                    <span>
                      {data.brief.newCount} new · {data.brief.stillOpenCount} still open
                    </span>
                  )
                }
              >
                <div className="cp-group">
                  {data.brief.items.map((item) => (
                    <div className="cp-list-row" key={item.id}>
                      <div className="cp-list-copy">
                        <strong>{item.finding.title}</strong>
                        <small>{item.deskName}</small>
                      </div>
                    </div>
                  ))}
                </div>
                {!data.brief.items.length && (
                  <p className="cp-empty">You're caught up. New findings from your desks appear here.</p>
                )}
              </Section>
            )}
            {!hidden.includes("today") && (
              <Section title="Today pins">
                <div className="cp-group">
                  {data.today.map(({ project, facts }) => (
                    <Link
                      className="cp-list-row"
                      key={project.id}
                      to="/m/projects/$projectId"
                      params={{ projectId: project.id }}
                    >
                      <Glyph project={project} />
                      <div className="cp-list-copy">
                        <strong>{project.name}</strong>
                        <small>
                          {facts.working} working · {facts.needsYou} {facts.needsYou === 1 ? "needs" : "need"} you ·{" "}
                          {plural(facts.openTasks, "open task")}
                        </small>
                      </div>
                      <Icon name="chevronR" size={16} />
                    </Link>
                  ))}
                </div>
                {!data.today.length && <p className="cp-empty">Pin projects on a computer to keep them close.</p>}
              </Section>
            )}
          </>
        )
      )}
    </>
  );
}
