import { Link, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { isCode } from "../../lib/api.ts";
import { FileViewer } from "../../lib/code.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useProject } from "../../lib/session.ts";
import { CommitSha, PageLoading } from "../../lib/ui.tsx";
import { useOpenSettings } from "../settings/open.tsx";
import { useAppSetup, useRepo } from "./data.ts";
import { useRepoActions } from "./open.tsx";
import type { RepoSearch } from "./routes.tsx";
import { syncLabel } from "./sync.ts";

/* A repository's published main (mockups-mvp/app.js renderRepository, with environment.js's
   app setup and export, and settings.js's repository settings): shared, read-only files,
   the branch and revision, and the GitHub connection. */
export function RepoViewer() {
  const { repoId } = useParams({ strict: false }) as { repoId: string };
  const search = useSearch({ strict: false }) as RepoSearch;
  const navigate = useNavigate();
  const repo = useRepo(repoId);
  const setup = useAppSetup(repoId);
  const project = useProject(repo.data?.projectId);
  const actions = useRepoActions();
  const openSettings = useOpenSettings();
  const opened = useRef(false);
  const r = repo.data;

  useEffect(() => {
    if (r) document.title = `${project ? `${project.name} · ` : ""}${r.name} · Veltic`;
  }, [r, project]);
  /* ?setup=1 and ?do=sync|export open their dialog once, then leave the URL. */
  useEffect(() => {
    if (!search.setup && !search.do) {
      opened.current = false;
      return;
    }
    if (!r || opened.current) return;
    opened.current = true;
    if (search.setup) actions.setup(r.id);
    else if (search.do === "export") actions.exportCode({ repoId: r.id });
    else actions.sync(r.id);
    void navigate({
      to: "/repositories/$repoId",
      params: { repoId: r.id },
      search: search.file ? { file: search.file } : {},
      replace: true,
    });
  }, [r, search, actions, navigate]);

  if (repo.isError && isCode(repo.error, "NOT_FOUND", "BAD_REQUEST"))
    return (
      <section className="empty">
        <Icon name="lock" size={25} />
        <h1>Repository unavailable</h1>
        <p>You need project access to view this repository.</p>
        <Link className="button" to="/">
          Open projects
        </Link>
      </section>
    );
  if (!r)
    return <PageLoading label="Loading the repository…" failed={repo.isError} retry={() => void repo.refetch()} />;
  const needsAttention = setup.data?.enabled && setup.data.stage !== "ready";
  /* A project built from Explore pins its explore repository (stage.js). */
  const explore = project?.settings.explore as { repo?: string; sha?: string } | undefined;
  const pinned = explore?.sha && (explore.repo === r.id || explore.repo === r.slug) ? explore.sha : undefined;
  return (
    <>
      <header className="repository-header">
        <div>
          <h1>{r.name}</h1>
          <p>
            {r.description} · {r.stack}
          </p>
        </div>
        <div className="actions">
          <button type="button" className="button ghost" onClick={() => actions.setup(r.id)}>
            Configure app
          </button>
          <button
            className="button ghost"
            aria-label="Repository settings"
            title="Repository settings"
            onClick={() => openSettings({ scope: "repository", id: r.id })}
          >
            <Icon name="settings" size={14} />
          </button>
          <button className="button" onClick={() => actions.sync(r.id)}>
            <Icon name="git" size={14} />
            {r.github ? "GitHub sync" : "Connect GitHub"}
          </button>
          <button
            className="button primary"
            onClick={() => actions.startAgent({ projectId: r.projectId, repoId: r.id })}
          >
            <Icon name="plus" size={14} />
            Start agent
          </button>
        </div>
        {pinned && project && (
          <p className="sg-reference">
            <Icon name="bookmark" size={12} />
            Reference for {project.name}’s build, pinned at <CommitSha sha={pinned} />
            {r.sha !== pinned && (
              <>
                {" "}
                · main has moved to <CommitSha sha={r.sha} />
              </>
            )}
            .
          </p>
        )}
      </header>
      <div className="repository-toolbar">
        <span className="repository-branch">
          <Icon name="branch" size={13} />
          <span className="mono">{r.branch}</span>
          <CommitSha sha={r.sha} />
          <span className="muted">Shared project files</span>
        </span>
        <span className="origin-label">
          <Icon name="checkCircle" size={13} />
          Hosted in Veltic
        </span>
        <button type="button" className="button small ghost" onClick={() => actions.clone(r)}>
          <Icon name="git" size={13} />
          Clone
        </button>
        <button type="button" className="button small ghost" onClick={() => actions.exportCode({ repoId: r.id })}>
          Export code
        </button>
      </div>
      {needsAttention && (
        <div className="env-setup-banner">
          <span>
            <Icon name="alert" size={14} /> App setup needs attention
          </span>
          <button type="button" className="button small" onClick={() => actions.setup(r.id)}>
            Continue setup
          </button>
        </div>
      )}
      <section className="repository-workbench">
        <FileViewer
          key={r.id}
          files={r.files}
          repos={[r.slug]}
          repo={r.slug}
          readOnlyLabel="Project main · read only"
          initialFile={search.file}
        />
      </section>
      <footer className="workspace-footer" aria-label="Workspace status">
        <span>{syncLabel(r)}</span>
        <span>Private agent branches aren’t shown or synced</span>
      </footer>
    </>
  );
}
