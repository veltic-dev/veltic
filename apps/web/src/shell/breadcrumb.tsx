import { Link, useNavigate } from "@tanstack/react-router";
import type { Project } from "@veltic/shared";
import { useCallback, useRef } from "react";
import { useNewProject } from "../areas/launcher/open.tsx";
import { useDialog } from "../lib/dialog.tsx";
import { Icon } from "../lib/icons.tsx";
import { useMe, useProjects } from "../lib/session.ts";
import { Glyph } from "../lib/ui.tsx";
import type { useShellRoute } from "./context.ts";
import { OrgMark } from "./identity.tsx";
import { moveFocus, usePopover } from "./popover.ts";

/* The breadcrumb shows where a page lives, never the page itself (mockups-mvp/app.js
   breadcrumb): the organisation on the launcher, the project switcher inside a project, and
   its list page on detail pages. On phones only the switcher and the current page remain. */
export function Breadcrumb({
  route,
  menuOpen,
  onSwitch,
}: {
  route: ReturnType<typeof useShellRoute>;
  menuOpen: boolean;
  onSwitch: (trigger: HTMLElement) => void;
}) {
  const me = useMe().data;
  const org = me?.accountName ?? "Veltic";
  const { page, project, unavailable } = route;
  if (page === "home")
    return (
      <span className="crumb-root">
        <OrgMark />
        {org}
      </span>
    );
  if (!project || unavailable || page === "agents" || page === "other") return <Link to="/">{org}</Link>;
  const switcher = (
    <button
      type="button"
      className="crumb-project"
      aria-label={`Switch project, ${project.name}`}
      aria-haspopup="dialog"
      aria-expanded={menuOpen}
      aria-controls="project-menu"
      onClick={(e) => onSwitch(e.currentTarget)}
    >
      <Glyph project={project} />
      <span>{project.name}</span>
      <Icon name="chevronD" size={12} />
    </button>
  );
  if (page === "repository")
    return (
      <>
        {switcher}
        <span className="sep">/</span>
        <Link to="/projects/$projectId/repositories" params={{ projectId: project.id }}>
          Repositories
        </Link>
      </>
    );
  if (page === "agent")
    return (
      <>
        {switcher}
        <span className="sep">/</span>
        <Link to="/projects/$projectId/agents" params={{ projectId: project.id }}>
          My agents
        </Link>
      </>
    );
  return switcher;
}

function place(menu: HTMLElement, trigger: HTMLElement) {
  const box = trigger.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${box.bottom + 6}px`;
}
const ITEMS = ".project-menu-link, .project-menu-foot > *";

/* The project switcher: each project with its description, the current one marked, Open in
   a new tab, All projects and New project. */
export function ProjectMenu({
  trigger,
  current,
  onClosed,
}: {
  trigger: HTMLElement | null;
  current: string | undefined;
  onClosed: () => void;
}) {
  const projects = useProjects();
  const newProject = useNewProject();
  const menu = useRef<HTMLDivElement>(null);
  usePopover(menu, trigger, {
    place,
    onClosed,
    focus: current ? `.project-menu-link[aria-current]` : ".project-menu-link",
  });
  const close = useCallback(() => menu.current?.hidePopover(), []);
  return (
    <div
      ref={menu}
      id="project-menu"
      className="project-menu"
      popover="auto"
      role="dialog"
      aria-label="Switch project"
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") moveFocus(e, ITEMS);
      }}
    >
      {trigger && (
        <>
          <div className="project-menu-list">
            {projects.data?.map((p) => (
              <div key={p.id} className="project-menu-row">
                <Link
                  className="project-menu-link"
                  to="/projects/$projectId"
                  params={{ projectId: p.id }}
                  aria-label={p.name}
                  aria-current={p.id === current ? "page" : undefined}
                  onClick={close}
                >
                  <Glyph project={p} />
                  <span>
                    <strong>{p.name}</strong>
                    <small>{p.import && p.import.status !== "succeeded" ? p.import.status === "failed" ? "Import needs attention" : "Importing…" : p.description}</small>
                  </span>
                  {p.id === current && <Icon name="check" size={14} />}
                </Link>
                <a
                  className="icon-button"
                  href={`/projects/${p.id}`}
                  target="_blank"
                  rel="noopener"
                  aria-label={`Open ${p.name} in a new tab`}
                  title="Open in a new tab"
                >
                  <Icon name="external" size={13} />
                </a>
              </div>
            ))}
          </div>
          <div className="project-menu-foot">
            <Link to="/" onClick={close}>
              <Icon name="layers" size={14} />
              All projects
            </Link>
            <button
              type="button"
              onClick={() => {
                close();
                newProject();
              }}
            >
              <Icon name="plus" size={14} />
              New project
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* Where there is no breadcrumb switcher (the launcher), Switch project is a dialog. */
export function useSwitchProjectDialog() {
  const dialog = useDialog();
  const navigate = useNavigate();
  const projects = useProjects();
  return () => {
    const go = (p: Project) => (e: React.MouseEvent) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      dialog.close();
      void navigate({ to: "/projects/$projectId", params: { projectId: p.id } });
    };
    dialog.open({
      title: "Switch project",
      body: (
        <>
          <p>Each project opens with its own repositories, board and agents.</p>
          <div className="switch-project-list">
            {projects.data?.map((p) => (
              <div key={p.id} className="switch-project-row">
                <Glyph project={p} />
                <a href={`/projects/${p.id}`} onClick={go(p)}>
                  {p.name}
                </a>
                <a
                  className="icon-button"
                  href={`/projects/${p.id}`}
                  target="_blank"
                  rel="noopener"
                  aria-label={`Open ${p.name} in a new tab`}
                >
                  <Icon name="external" size={14} />
                </a>
              </div>
            ))}
          </div>
        </>
      ),
      footer: (
        <>
          <a
            className="button ghost"
            href="/"
            onClick={(e) => {
              e.preventDefault();
              dialog.close();
              void navigate({ to: "/" });
            }}
          >
            All projects
          </a>
          <button className="button" onClick={dialog.close}>
            Close
          </button>
        </>
      ),
    });
  };
}
