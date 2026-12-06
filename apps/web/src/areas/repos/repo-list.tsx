import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, type CSSProperties } from "react";
import { isCode } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useProject, useProjects } from "../../lib/session.ts";
import { CommitSha, PageLoading, StatePill } from "../../lib/ui.tsx";
import { useProjectMembers } from "../board/open.tsx";
import { ProjectHeader } from "../board/project-header.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import { useRepos } from "./data.ts";
import { ImportProgress } from "../launcher/import-progress.tsx";
import { useRepoActions } from "./open.tsx";
import type { RepoListSearch } from "./routes.tsx";
import { syncLabel, syncState } from "./sync.ts";

/* A project's repositories (mockups-mvp/app.js renderRepositories, with environment.js's
   project settings shortcut): each one's published branch and revision, its GitHub
   connection and sync state, and a per-row GitHub action. */
export function RepoList() {
  const { projectId } = useParams({ strict: false }) as { projectId: string };
  const project = useProject(projectId);
  const projects = useProjects();
  const repos = useRepos(projectId);
  const actions = useRepoActions();
  const openSettings = useOpenSettings();
  const members = useProjectMembers();
  const search = useSearch({ strict: false }) as RepoListSearch;
  const navigate = useNavigate();
  const opened = useRef(false);
  useEffect(() => {
    if (project) document.title = `${project.name} · Repositories · Veltic`;
  }, [project]);
  /* ?do=<dialog> opens it once, then leaves the URL. */
  useEffect(() => {
    if (!search.do) {
      opened.current = false;
      return;
    }
    if (!project || !repos.data || opened.current) return;
    opened.current = true;
    const open = {
      connections: () => actions.connections(project.id),
      configure: () => actions.chooseRepo(project.id),
      export: () => actions.exportCode({ projectId: project.id }),
      usage: () => actions.usage(),
    }[search.do];
    open();
    void navigate({ to: "/projects/$projectId/repositories", params: { projectId: project.id }, replace: true });
  }, [project, repos.data, search.do, actions, navigate]);

  if ((repos.isError && isCode(repos.error, "NOT_FOUND")) || (projects.data && !project))
    return (
      <section className="empty">
        <Icon name="lock" size={25} />
        <h1>Project unavailable</h1>
        <p>Choose a project you belong to.</p>
        <Link className="button" to="/">
          Open projects
        </Link>
      </section>
    );
  if (!project || !repos.data)
    return <PageLoading label="Loading repositories…" failed={repos.isError} retry={() => void repos.refetch()} />;
  const list = repos.data;
  const canManage = project.currentRole === "admin" || project.currentRole === "member";
  const header = (
    <ProjectHeader
      project={project}
      page="repositories"
      summary={
        <>
          <Icon name="users" size={12} />
          {list.length} {list.length === 1 ? "repository" : "repositories"} hosted in Veltic · shared with project
          members
        </>
      }
      actions={
        <>
          <button
            type="button"
            className="button ghost"
            aria-label="Project settings"
            title="Project settings"
            onClick={() => openSettings({ scope: "project", id: project.id })}
          >
            <Icon name="settings" size={14} />
          </button>
          <button className="button ghost" onClick={() => members(project.id)}>
            <Icon name="users" size={14} />
            {project.memberIds.length} {project.memberIds.length === 1 ? "member" : "members"}
          </button>
          {canManage && (
            <button className="button primary repo-add-button" onClick={() => actions.newRepo(project.id)}>
              <Icon name="plus" size={14} />
              Add repository
            </button>
          )}
        </>
      }
    />
  );
  if (!list.length)
    return (
      <>
        {header}
        <div className="project-body">
          <section className="empty-block" aria-label="No repositories">
            <Icon name="git" size={24} />
            <h2>No repositories yet</h2>
            <p>
              Create a repository hosted in Veltic, or import one from GitHub. Tasks and agents in {project.name} work
              against these repositories.
            </p>
            {canManage && (
              <button className="button primary repo-add-button" onClick={() => actions.newRepo(project.id)}>
                <Icon name="plus" size={14} />
                Add your first repository
              </button>
            )}
          </section>
        </div>
      </>
    );
  return (
    <>
      {header}
      <div className="project-body">
        <ImportProgress project={project} showNextSteps={false} />
        <div className="repo-list">
          {list.map((r, i) => (
            <article
              key={r.id}
              className="repo-row spotlight enter-item"
              style={{ "--i": Math.min(i, 8) } as CSSProperties}
              aria-label={r.name}
              onPointerMove={(e) => {
                if (e.pointerType !== "mouse") return;
                const box = e.currentTarget.getBoundingClientRect();
                e.currentTarget.style.setProperty("--mx", `${Math.round(e.clientX - box.left)}px`);
                e.currentTarget.style.setProperty("--my", `${Math.round(e.clientY - box.top)}px`);
              }}
            >
              <div>
                <h2>
                  <Icon name="git" size={16} />
                  <Link to="/repositories/$repoId" params={{ repoId: r.id }}>
                    {r.name}
                  </Link>
                </h2>
                <p>
                  {r.description} · {r.stack}
                </p>
              </div>
              <div className="repo-sync">
                <span className="origin-label">
                  <Icon name="checkCircle" size={13} />
                  <span>Hosted in Veltic</span>
                  <span className="mono repo-revision">
                    <span title={r.branch}>{r.branch}</span> <CommitSha sha={r.sha} />
                  </span>
                </span>
                <p>
                  {r.github && <span className="mono">{r.github}</span>}
                  <StatePill status={syncState(r)} label={syncLabel(r)} />
                </p>
              </div>
              <div className="actions">
                <button className="button ghost" onClick={() => actions.sync(r.id)}>
                  <Icon name="git" size={13} />
                  {r.github ? "GitHub sync" : "Connect GitHub"}
                </button>
                <Link className="button" to="/repositories/$repoId" params={{ repoId: r.id }}>
                  Open files <Icon name="arrowR" size={13} />
                </Link>
              </div>
            </article>
          ))}
        </div>
        <p className="repo-note">
          Veltic keeps the project’s Git repositories. GitHub sync is optional and applies per repository to the
          published main branch only.
        </p>
      </div>
    </>
  );
}
