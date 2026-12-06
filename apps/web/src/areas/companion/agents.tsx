import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Workspace } from "@veltic/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { trpc } from "../../lib/api.ts";
import { relativeTime, statusLabel } from "../../lib/format.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, useProject, useProjects } from "../../lib/session.ts";
import { Glyph } from "../../lib/ui.tsx";
import { body, STALE_MESSAGE, useAgentMutation } from "../agents/hooks.ts";
import { usageOf } from "../agents/util.ts";
import { decisionError, refreshHome } from "./data.ts";
import { groupAgents, spendLabel } from "./helpers.ts";
import { fullSession, usePhoneSearch } from "./shell.tsx";
import { haptic, LoadError, Sheet, Skeleton, Title } from "./ui.tsx";

export function AgentMenu({
  w,
  close,
  onRegroup,
}: {
  w: Workspace;
  close: () => void;
  onRegroup?: (status: Workspace["status"]) => void;
}) {
  const me = useMe().data;
  const [confirm, setConfirm] = useState(false);
  const done = () => {
    void refreshHome();
    haptic();
    for (const mutation of [pause, resume, start, stop]) mutation.reset();
  };
  const pause = useAgentMutation("pause", {
    onDone: (result) => {
      done();
      onRegroup?.(result.status);
      close();
    },
  });
  const resume = useAgentMutation("resume", {
    onDone: (result) => {
      done();
      onRegroup?.(result.status);
      close();
    },
  });
  const start = useAgentMutation("startWorkspace", {
    onDone: (result) => {
      done();
      if (onRegroup) {
        onRegroup(result.status);
        close();
      }
    },
  });
  const stop = useAgentMutation("stop", {
    onDone: (result) => {
      done();
      setConfirm(false);
      if (onRegroup) {
        onRegroup(result.status);
        close();
      }
    },
  });
  const input = { workspaceId: w.id, expectedRevision: w.revision };
  const busy = pause.isPending || resume.isPending || start.isPending || stop.isPending;
  const error = pause.error ?? resume.error ?? start.error ?? stop.error;
  return (
    <Sheet title={w.name} close={close}>
      <div className="cp-agent-actions" role="group" aria-label={`Agent actions for ${w.name}`}>
        {["running", "waiting"].includes(w.status) && (
          <button className="cp-list-row" disabled={busy} onClick={() => pause.mutate(input)}>
            <Icon name="pause" />
            Pause
          </button>
        )}
        {w.status === "paused" && (
          <button className="cp-list-row" disabled={busy} onClick={() => resume.mutate(input)}>
            <Icon name="play" />
            Resume
          </button>
        )}
        {w.status === "waiting" && (
          <Link className="cp-list-row" to="/m/agents/$workspaceId" params={{ workspaceId: w.id }} onClick={close}>
            <Icon name="chat" />
            Answer
          </Link>
        )}
        {w.status === "stopped" ? (
          <button className="cp-list-row" disabled={busy} onClick={() => start.mutate(input)}>
            <Icon name="play" />
            Start workspace
          </button>
        ) : (
          <button className="cp-list-row" disabled={busy || w.status === "starting"} onClick={() => setConfirm(true)}>
            <Icon name="stop" />
            Stop workspace
          </button>
        )}
        {fullSession(me) && (
          <Link className="cp-list-row" to="/agents/$agentId" params={{ agentId: w.id }}>
            <Icon name="external" />
            Open in full workspace
          </Link>
        )}
      </div>
      <p className="cp-help">Pause holds the agent. Stop also turns off this workspace's compute.</p>
      {!busy && error && (
        <p role="alert" className="form-error">
          {decisionError(error, STALE_MESSAGE)}
        </p>
      )}
      {confirm && (
        <div className="cp-confirm">
          <p>Stop this workspace? Your files stay. The agent stops.</p>
          <div className="cp-controls">
            <button className="button" autoFocus onClick={() => setConfirm(false)}>
              Keep running
            </button>
            <button className="button danger" disabled={busy} onClick={() => stop.mutate(input)}>
              Stop
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
export function AgentActions({ w }: { w: Workspace }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="icon-button"
        aria-label={`Actions for ${w.name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="more" />
      </button>
      {open && <AgentMenu w={w} close={() => setOpen(false)} />}
    </>
  );
}
function AgentRow({
  w,
  requestFocus,
}: {
  w: Workspace;
  requestFocus: (id: string, status: Workspace["status"]) => void;
}) {
  const project = useProject(w.projectId);
  const usage = usageOf(body(w));
  const start = useRef<{ x: number; y: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const held = useRef(false);
  const [open, setOpen] = useState(false);
  const link = useRef<HTMLAnchorElement>(null);
  const openActions = () => {
    link.current?.focus({ preventScroll: true });
    setOpen(true);
  };
  const clearHold = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <article
      className="cp-agent-item"
      aria-label={w.name}
      onContextMenu={(event) => {
        event.preventDefault();
        clearHold();
        held.current = true;
        openActions();
      }}
      onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
          event.preventDefault();
          openActions();
        }
      }}
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        start.current = { x: event.clientX, y: event.clientY };
        held.current = false;
        clearHold();
        timer.current = setTimeout(() => {
          held.current = true;
          haptic();
          openActions();
        }, 500);
      }}
      onPointerMove={(event) => {
        const before = start.current;
        if (before && Math.hypot(event.clientX - before.x, event.clientY - before.y) > 10) clearHold();
      }}
      onPointerUp={(event) => {
        clearHold();
        const before = start.current;
        start.current = null;
        if (before && Math.abs(event.clientY - before.y) < 45 && Math.abs(event.clientX - before.x) > 60) {
          held.current = true;
          openActions();
        }
      }}
      onPointerCancel={clearHold}
      onClickCapture={(event) => {
        if (held.current && (event.target as HTMLElement).closest(".cp-agent-link")) {
          event.preventDefault();
          event.stopPropagation();
          held.current = false;
        }
      }}
      onTouchStart={(event) => {
        const touch = event.touches[0];
        start.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchEnd={(event) => {
        clearHold();
        const touch = event.changedTouches[0];
        const before = start.current;
        start.current = null;
        if (touch && before && Math.abs(touch.clientY - before.y) < 45 && Math.abs(touch.clientX - before.x) > 60) {
          held.current = true;
          openActions();
        }
      }}
    >
      <Link
        className="cp-agent-link"
        ref={link}
        data-agent-id={w.id}
        to="/m/agents/$workspaceId"
        params={{ workspaceId: w.id }}
        aria-description="Hold or press Shift F10 for agent actions"
      >
        <div className="cp-agent-line">
          {project && <Glyph project={project} size="small" />}
          <h3>{w.name}</h3>
          <span className={`dot ${w.status}`} aria-hidden="true" />
          <Icon name="chevronR" size={14} />
        </div>
        <p>
          {body(w).live?.plan?.find((step) => ["in_progress", "doing"].includes(step.status))?.text ??
            body(w).progress ??
            w.model}
        </p>
        <small>
          {statusLabel[w.status] ?? w.status} · {spendLabel(usage.total, usage.limit)} · {relativeTime(w.updatedAt)}
        </small>
      </Link>
      {open && <AgentMenu w={w} close={() => setOpen(false)} onRegroup={(status) => requestFocus(w.id, status)} />}
    </article>
  );
}
export function Agents() {
  const { search, update } = usePhoneSearch();
  const projects = useProjects();
  const focus = useRef<{ id: string; status: Workspace["status"] } | null>(null);
  const mine = useQuery({
    ...trpc.agents.listMine.queryOptions(search.project ? { projectId: search.project } : {}),
    refetchInterval: false,
  });
  useLayoutEffect(() => {
    const target = focus.current;
    if (!target || !mine.data?.some((w) => w.id === target.id && w.status === target.status)) return;
    document.querySelector<HTMLAnchorElement>(`[data-agent-id="${target.id}"]`)?.focus({ preventScroll: true });
    focus.current = null;
  }, [mine.data]);
  return (
    <>
      <Title
        title="Agents"
        action={
          <button className="icon-button" aria-label="Start an agent" onClick={() => update({ start: 1 })}>
            <Icon name="plus" />
          </button>
        }
      />
      <div className="cp-chips" role="group" aria-label="Filter agents by project">
        <button aria-pressed={!search.project} onClick={() => update({ project: undefined })}>
          All projects
        </button>
        {projects.data?.map((project) => (
          <button
            key={project.id}
            aria-pressed={search.project === project.id}
            onClick={() => update({ project: project.id })}
          >
            <Glyph project={project} size="small" />
            {project.name}
          </button>
        ))}
      </div>
      {mine.isPending ? (
        <Skeleton />
      ) : mine.error ? (
        <LoadError retry={() => void mine.refetch()} />
      ) : (
        <>
          {groupAgents(mine.data ?? []).map(
            ({ name, agents }) =>
              agents.length > 0 && (
                <section className="cp-section" aria-label={name} key={name}>
                  <h2 className="cp-group-title">
                    {name}
                    <span>{agents.length}</span>
                  </h2>
                  <div className="cp-group">
                    {agents.map((w) => (
                      <AgentRow
                        key={w.id}
                        w={w}
                        requestFocus={(id, status) => {
                          focus.current = { id, status };
                        }}
                      />
                    ))}
                  </div>
                </section>
              ),
          )}
          {!mine.data?.length && (
            <p className="cp-empty">No agents here yet. Start one on something you'd like to move forward.</p>
          )}
        </>
      )}
    </>
  );
}
