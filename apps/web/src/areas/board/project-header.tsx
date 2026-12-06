import { Link } from "@tanstack/react-router";
import type { Project } from "@veltic/shared";
import type { ReactNode } from "react";
import { Icon, type IconName } from "../../lib/icons.tsx";
import { usePeople } from "../../lib/session.ts";
import { TabIndicator } from "../../lib/ui.tsx";
import { StageChip, StagePhoneStrip } from "../launcher/open.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import { useMembersDialog } from "./members.tsx";

/* A project page's header (mockups-mvp/app.js projectHeader, plus environment.js's
   settings gear): title, one line of context, actions, and the phone tabs. Shared by the
   board, repositories and project agents. */
export type ProjectPage = "board" | "repositories" | "agents";
const TITLES: Record<ProjectPage, string> = { board: "Board", repositories: "Repositories", agents: "My agents" };

export function memberNames(project: Project, viewer: string | undefined, name: (id: string) => string) {
  if (project.memberIds.length === 1) return "Just you";
  const names = project.memberIds.map((m) => (m === viewer ? "you" : name(m)));
  return `Shared with ${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function ProjectHeader({
  project,
  page,
  summary,
  actions,
  settings = false,
}: {
  project: Project;
  page: ProjectPage;
  summary?: ReactNode;
  actions?: ReactNode;
  /* Lead the actions with the project settings gear (environment.js adds it to every
     project page; pages that render their own pass false). */
  settings?: boolean;
}) {
  const { me, person } = usePeople();
  const openSettings = useOpenSettings();
  const tabs: Array<[ProjectPage, string, IconName, string]> = [
    ["board", "Board", "board", "/projects/$projectId"],
    ["repositories", "Repositories", "git", "/projects/$projectId/repositories"],
    ["agents", "My agents", "terminal", "/projects/$projectId/agents"],
  ];
  return (
    <div className="project-header">
      <div className="project-title">
        <div className="project-title-main">
          <h1>{TITLES[page]}</h1>
          <p className="project-summary">
            {summary ?? (
              <>
                <Icon name="users" size={12} />
                {memberNames(project, me?.userId, (id) => person(id)?.name ?? id)}
                <StageChip project={project} />
              </>
            )}
          </p>
        </div>
        <div className="actions">
          {settings && (
            <button
              type="button"
              className="button ghost"
              aria-label="Project settings"
              title="Project settings"
              onClick={() => openSettings({ scope: "project", id: project.id })}
            >
              <Icon name="settings" size={14} />
            </button>
          )}
          {actions}
        </div>
      </div>
      <nav className="project-tabs" aria-label="Project views">
        {tabs.map(([key, label, icon, to]) => (
          <Link
            key={key}
            to={to}
            params={{ projectId: project.id }}
            className={page === key ? "active" : ""}
            activeProps={{}}
            activeOptions={{ exact: true, includeSearch: false }}
            aria-current={page === key ? "page" : undefined}
          >
            <Icon name={icon} size={14} />
            {label}
            {page === key && <TabIndicator />}
          </Link>
        ))}
      </nav>
      {page === "board" && <StagePhoneStrip project={project} />}
    </div>
  );
}

/* "2 members", opening the project's members dialog. */
export function MembersButton({ project }: { project: Project }) {
  const members = useMembersDialog();
  const count = project.memberIds.length;
  return (
    <button className="button ghost" onClick={() => members(project.id, project.name)}>
      <Icon name="users" size={14} />
      {count} {count === 1 ? "member" : "members"}
    </button>
  );
}
