import { Link } from "@tanstack/react-router";
import type { Project, ProjectOverview, Workspace } from "@veltic/shared";
import { useState } from "react";
import { Icon } from "../../lib/icons.tsx";
import { usePrefs, useUpdatePrefs } from "../../lib/prefs.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { isWaiting, type AttentionItem } from "../../shell/attention.ts";
import { appRunning, isWorking } from "./agents.ts";
import { useEnter } from "./entrance.ts";

/* Today (mockups-mvp/today.js): two to four pinned projects on the launcher, each one click
   from its own browser tab. Pins are personal preferences. */
export const TODAY_MAX = 4;

export function useTodayPins(projects: Project[] | undefined) {
  const prefs = usePrefs();
  return (prefs.today ?? []).flatMap((id) => projects?.find((p) => p.id === id) ?? []);
}

export function PinButton({ project, pins }: { project: Project; pins: Project[] }) {
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  const notify = useNotify();
  const pinned = pins.some((p) => p.id === project.id);
  const toggle = () => {
    const ids = pins.map((p) => p.id);
    if (!pinned && ids.length >= TODAY_MAX) {
      notify(`Today holds up to ${TODAY_MAX} projects. Unpin one first.`);
      return;
    }
    const next = pinned ? ids.filter((id) => id !== project.id) : [...ids, project.id];
    const keep = (prefs.today ?? []).filter((id) => !ids.includes(id));
    update.mutate(
      { today: [...next, ...keep] },
      {
        onSuccess: () => notify(pinned ? `${project.name} removed from Today.` : `${project.name} pinned to Today.`),
        onError: () => notify("Your pins didn’t save. Try again.", { tone: "warn" }),
      },
    );
  };
  return (
    <button
      type="button"
      className={`icon-button today-pin${pinned ? " is-pinned" : ""}`}
      aria-pressed={pinned}
      aria-label={`${pinned ? "Unpin" : "Pin"} ${project.name} ${pinned ? "from" : "to"} Today`}
      title={pinned ? "Pinned to Today" : "Pin to Today"}
      onClick={toggle}
    >
      <Icon name="bookmark" size={14} />
    </button>
  );
}

function Facts({
  agents,
  needs,
  overview,
}: {
  agents: Workspace[];
  needs: AttentionItem[];
  overview: ProjectOverview | undefined;
}) {
  const working = agents.filter(isWorking).length;
  const waiting = agents.filter(isWaiting).length;
  const apps = agents.filter(appRunning).length;
  const open = overview?.openTasks ?? 0;
  return (
    <ul className="today-facts">
      {needs.length > 0 && (
        <li className="attention">
          <span className="dot waiting" aria-hidden="true" />
          {needs.length} {needs.length === 1 ? "needs" : "need"} you
        </li>
      )}
      {working > 0 ? (
        <li>
          <span className="dot running" aria-hidden="true" />
          {working} {working === 1 ? "agent" : "agents"} working
        </li>
      ) : (
        !waiting && (
          <li className="quiet">
            <span className="dot stopped" aria-hidden="true" />
            No agents working
          </li>
        )
      )}
      {apps > 0 && (
        <li>
          <Icon name="globe" size={12} />
          {apps === 1 ? "App running" : `${apps} apps running`}
        </li>
      )}
      <li className="quiet">
        <Icon name="board" size={12} />
        {open} open {open === 1 ? "task" : "tasks"}
      </li>
    </ul>
  );
}

export function TodaySection({
  pins,
  agents,
  attention,
  overview,
}: {
  pins: Project[];
  agents: Workspace[];
  attention: AttentionItem[];
  overview: ProjectOverview[] | undefined;
}) {
  const notify = useNotify();
  const enter = useEnter();
  const [blocked, setBlocked] = useState<{ opened: number; rest: Project[] } | null>(null);
  if (!pins.length) return null;
  const openAll = () => {
    const rest: Project[] = [];
    for (const p of pins) {
      const tab = window.open(new URL(`/projects/${p.id}`, location.href).href, "_blank");
      if (tab) tab.opener = null;
      else rest.push(p);
    }
    if (!rest.length) {
      setBlocked(null);
      notify(`Opened ${pins.length} projects in new tabs.`);
    } else setBlocked({ opened: pins.length - rest.length, rest });
  };
  return (
    <>
      <div className="section-heading">
        <h2>Today</h2>
        {pins.length > 1 && (
          <button type="button" className="button ghost small" onClick={openAll}>
            <Icon name="external" size={13} />
            Open all in tabs
          </button>
        )}
      </div>
      <div className="today-blocked" id="today-blocked" role="status" hidden={!blocked?.rest.length}>
        {blocked && blocked.rest.length > 0 && (
          <>
            <span>
              <Icon name="info" size={13} />
              Your browser opened {blocked.opened} of {pins.length}. Open the rest:
            </span>
            {blocked.rest.map((p) => (
              <a
                key={p.id}
                className="button small"
                href={`/projects/${p.id}`}
                target="_blank"
                rel="noopener"
                onClick={() =>
                  setTimeout(() => setBlocked((b) => (b ? { ...b, rest: b.rest.filter((r) => r.id !== p.id) } : b)))
                }
              >
                <Glyph project={p} size="small" />
                {p.name}
                <Icon name="external" size={12} />
              </a>
            ))}
          </>
        )}
      </div>
      <section
        className="today-grid"
        aria-label="Today"
        style={{ "--today-cols": Math.min(4, Math.max(2, pins.length)) } as React.CSSProperties}
      >
        {pins.map((p, i) => (
          <article
            key={p.id}
            className={`today-card spotlight${enter(i).className}`}
            style={enter(i).style}
            aria-labelledby={`today-${p.id}`}
          >
            <div className="today-card-head">
              <Glyph project={p} />
              <div>
                <h3 id={`today-${p.id}`}>
                  <Link className="today-open" to="/projects/$projectId" params={{ projectId: p.id }}>
                    {p.name}
                  </Link>
                </h3>
                <p>{p.description}</p>
              </div>
              <PinButton project={p} pins={pins} />
            </div>
            <Facts
              agents={agents.filter((a) => a.projectId === p.id)}
              needs={attention.filter((item) => item.projectId === p.id)}
              overview={overview?.find((o) => o.projectId === p.id)}
            />
            <a
              className="today-tab"
              href={`/projects/${p.id}`}
              target="_blank"
              rel="noopener"
              aria-label={`Open ${p.name} in a new tab`}
            >
              <Icon name="external" size={12} />
              New tab
            </a>
          </article>
        ))}
      </section>
    </>
  );
}
