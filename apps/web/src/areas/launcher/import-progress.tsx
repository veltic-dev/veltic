import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Project, ProjectImport } from "@veltic/shared";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { Glyph } from "../../lib/ui.tsx";
import { useProjectMembers } from "../board/open.tsx";
import { useAddSecret } from "../secrets/open.tsx";
import "./import-progress.css";

const labels = { connect: "Connecting to GitHub", copy: "Copying history", prepare: "Preparing the board" };
export function ImportProgress({ project, showNextSteps = true }: { project: Project; showNextSteps?: boolean }) {
  const imports = project.imports?.length ? project.imports : project.import ? [project.import] : [];
  const complete = imports.every((progress) => progress.status === "succeeded");
  const members = useProjectMembers();
  const addSecret = useAddSecret();
  if (!imports.length) return null;
  if (complete && showNextSteps)
    return (
      <section className="import-progress chat-card chat-next" aria-label="Next steps">
        <header>
          <strong>Next, when you’re ready</strong>
          <small>
            {imports.length === 1
              ? `${imports[0]!.remote} is ready in Veltic.`
              : `${imports.length} repositories are ready in Veltic.`}
          </small>
        </header>
        <div className="chat-next-actions">
          <Link to="/projects/$projectId/repositories" params={{ projectId: project.id }}>
            <Icon name="git" size={16} />
            <span>{imports.length === 1 ? "Open the repository" : "Open repositories"}</span>
          </Link>
          <Link to="/projects/$projectId/agents" params={{ projectId: project.id }}>
            <Icon name="terminal" size={16} />
            <span>Continue setup with your agent</span>
          </Link>
          {project.currentRole === "admin" && (
            <button type="button" onClick={() => members(project.id)}>
              <Icon name="users" size={16} />
              <span>Invite someone</span>
            </button>
          )}
          <button type="button" onClick={() => addSecret({ projectId: project.id })}>
            <Icon name="key" size={16} />
            <span>Add a secret</span>
          </button>
        </div>
      </section>
    );
  return (
    <section className="import-progress setup-panel" aria-label="Repository imports">
      <div className="setup-head">
        <Glyph project={project} size="large" />
        <div>
          <h2>
            {complete
              ? "Repositories imported"
              : imports.length === 1
                ? `Importing ${imports[0]!.remote}`
                : `Importing ${imports.length} repositories`}
          </h2>
          <p>Your project is saved. You can leave and come back.</p>
        </div>
      </div>
      {imports.map((progress) => (
        <RepositoryProgress key={progress.repositoryId ?? progress.remote} project={project} progress={progress} />
      ))}
    </section>
  );
}

function RepositoryProgress({ project, progress }: { project: Project; progress: ProjectImport }) {
  const client = useQueryClient();
  const retry = useMutation({
    mutationFn: () =>
      trpcClient.projects.retryImport.mutate({
        projectId: project.id,
        ...(progress.repositoryId ? { repositoryId: progress.repositoryId } : {}),
        expectedRevision: progress.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: trpc.projects.pathKey() }),
        client.invalidateQueries({ queryKey: trpc.repos.list.queryKey({ projectId: project.id }) }),
      ]);
    },
  });
  const status =
    progress.status === "succeeded" ? "Ready" : progress.status === "failed" ? "Needs attention" : "Importing";
  return (
    <section className="repository-import" aria-label={`Importing ${progress.remote}`}>
      <header className="repository-import-heading">
        <h3>{progress.remote}</h3>
        <span className={progress.status === "failed" ? "state-pill warn" : "meta"}>{status}</span>
      </header>
      <ol className="setup-steps" aria-label="Repository import progress" aria-live="polite" aria-atomic="true">
        {progress.steps.map((step) => (
          <li
            key={step.id}
            className={
              step.status === "succeeded"
                ? "done"
                : step.status === "failed"
                  ? "attention"
                  : step.status === "running"
                    ? "active"
                    : "pending"
            }
          >
            <span className="setup-mark" aria-hidden="true">
              {step.status === "succeeded" ? (
                <Icon name="check" size={14} />
              ) : step.status === "failed" ? (
                <Icon name="alert" size={14} />
              ) : step.status === "running" ? (
                <span className="boot-spinner" />
              ) : (
                <Icon name="clock" size={14} />
              )}
            </span>
            <div className="setup-step-copy">
              <strong>
                {labels[step.id]}
                {step.id === "copy" && progress.commitCount !== null ? ` · ${progress.commitCount} commits` : ""}
              </strong>
              <span className="sr-only">
                {step.status === "succeeded"
                  ? "Done"
                  : step.status === "running"
                    ? "In progress"
                    : step.status === "failed"
                      ? "Failed"
                      : "Waiting"}
              </span>
              {step.error && <p role="alert">{step.error}</p>}
              {step.status === "failed" && (project.currentRole === "admin" || project.currentRole === "member") && (
                <button
                  type="button"
                  className="button small"
                  disabled={retry.isPending}
                  onClick={() => retry.mutate()}
                >
                  {retry.isPending ? "Retrying…" : "Try again"}
                </button>
              )}
            </div>
          </li>
        ))}
      </ol>
      {retry.isError && (
        <p className="st-help" role="alert">
          {retry.error.message}
        </p>
      )}
    </section>
  );
}
