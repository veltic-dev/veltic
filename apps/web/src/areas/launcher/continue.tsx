import { Link } from "@tanstack/react-router";
import type { Project, Workspace } from "@veltic/shared";
import type { ReactNode } from "react";
import { statusLabel } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { isWaiting } from "../../shell/attention.ts";
import { frontendOf, progressOf, terminalsOf } from "./agents.ts";
import { useEnter } from "./entrance.ts";

/* Pick up where you left off (mockups-mvp/app.js continueCard): a window onto each running
   agent, its app's state and preview link when the frontend is up, otherwise its terminal.
   The card is not one big link, so the preview link is not nested inside the workspace
   link; the workspace link stretches over the card instead. */
function TerminalLine({ line }: { line: string }): ReactNode {
  if (/^\$ /.test(line))
    return (
      <>
        <span className="t-prompt">$</span> <span className="t-command">{line.slice(2)}</span>
      </>
    );
  if (line.includes("✓")) return <span className="terminal-success">{line}</span>;
  if (/^\? /.test(line)) return <span className="t-question">{line}</span>;
  if (/\b(error|failed|fail|stopped)\b/i.test(line)) return <span className="t-error">{line}</span>;
  const time = line.match(/^(\d\d:\d\d:\d\d)(.*)$/);
  return time ? (
    <>
      <span className="t-faint">{time[1]}</span>
      {time[2]}
    </>
  ) : (
    line
  );
}

/* A running app is shown as what Veltic knows about it: its name, repository, port and a
   real link to its preview, never a picture of a page it didn't capture. */
const previewPath = (agent: Workspace, serviceId: string) =>
  `/preview-app/w/${encodeURIComponent(agent.id)}?service=${encodeURIComponent(serviceId)}`;

/* Labels join only the parts that exist, so a missing repository or project leaves no dangling dot. */
const joined = (...parts: Array<string | undefined | null>) => parts.filter((part) => part?.trim()).join(" · ");

function ContinueWindow({ agent }: { agent: Workspace }) {
  const web = frontendOf(agent);
  if (web && web.status === "running" && agent.status !== "starting")
    return (
      <div className="continue-window app">
        <span className="continue-chrome" aria-hidden="true">
          <i />
          <i />
          <i />
          <span>
            {web.repo} · :{web.port}
          </span>
        </span>
        <div className="continue-app">
          <span className="state">
            <span className="dot running" />
            App running
          </span>
          <strong>{web.name}</strong>
          <a
            className="button small continue-open"
            href={previewPath(agent, web.id)}
            target="_blank"
            rel="noopener"
            aria-label={`Open ${web.name} app preview in a new tab`}
          >
            Open app <Icon name="external" size={13} />
          </a>
        </div>
      </div>
    );
  const terms = terminalsOf(agent);
  const term = terms.find((t) => t.id === "agent") ?? terms[0];
  const lines = (term?.lines ?? []).slice(-4);
  return (
    <div className="continue-window terminal" aria-hidden="true">
      <span className="continue-chrome">
        <i />
        <i />
        <i />
        <span>{joined(term?.name ?? "Agent", term?.repo)}</span>
      </span>
      <pre>
        <code>
          {lines.length ? (
            lines.map((line, i) => (
              <span key={i}>
                {i > 0 && "\n"}
                <TerminalLine line={line} />
              </span>
            ))
          ) : (
            <span className="continue-empty">No output yet</span>
          )}
          <span className="continue-caret" />
        </code>
      </pre>
    </div>
  );
}

export function ContinueCard({
  agent,
  project,
  index,
}: {
  agent: Workspace;
  project: Project | undefined;
  index: number;
}) {
  const waiting = isWaiting(agent);
  const status = waiting ? "waiting" : agent.status;
  const enter = useEnter()(index);
  return (
    <article className={`continue-card spotlight${enter.className}`} style={enter.style}>
      <ContinueWindow agent={agent} />
      <Link
        className="continue-copy continue-link"
        to="/agents/$agentId"
        params={{ agentId: agent.id }}
        aria-label={`Open ${agent.name} workspace`}
      >
        <span className="state">
          <span className={`dot ${status}`} />
          {waiting ? "Needs your answer" : (statusLabel[agent.status] ?? agent.status)}
        </span>
        <strong>{agent.name}</strong>
        <p>{joined(project?.name, progressOf(agent))}</p>
      </Link>
    </article>
  );
}
