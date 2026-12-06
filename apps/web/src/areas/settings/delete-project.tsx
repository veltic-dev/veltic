import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useMe } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { errorMessage } from "./data.ts";
import { openSettingsAt } from "./nav.ts";
import { StRow } from "./parts.tsx";

export function DeleteProjectZone({ project, revision }: { project: Project; revision: number }) {
  const me = useMe().data;
  const dialog = useDialog();
  if (project.currentRole !== "admin" && !["owner", "admin"].includes(me?.role ?? "")) return null;
  const deletion = project.settings.deletion as { jobId?: string } | undefined;
  const openConfirmation = () =>
    dialog.open({
      title: `Delete ${project.name}?`,
      className: "project-delete-dialog",
      body: <DeleteProjectDialog project={project} revision={revision} existingJobId={deletion?.jobId} />,
    });
  return (
    <div className="st-related">
      <StRow
        title="Delete project"
        description="Permanently remove this project and every member’s workspaces and app data."
        action={
          <button className="button small danger" onClick={openConfirmation}>
            {deletion?.jobId ? "View deletion" : "Delete project"}
          </button>
        }
      />
    </div>
  );
}

function DeleteProjectDialog({
  project,
  revision,
  existingJobId,
}: {
  project: Project;
  revision: number;
  existingJobId?: string;
}) {
  const dialog = useDialog();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState("");
  const [jobId, setJobId] = useState(existingJobId);
  const requestKey = useRef(idempotencyKey());
  const finished = useRef(false);
  const status = useQuery({
    ...trpc.projects.deletion.queryOptions({ projectId: project.id, jobId: jobId ?? "" }),
    enabled: Boolean(jobId),
    refetchInterval: (query) => (query.state.data?.status === "pending" ? 1000 : false),
  });
  const remove = useMutation({
    mutationFn: async () => {
      const latest = jobId
        ? await queryClient.fetchQuery({
            ...trpc.settings.projectSettings.queryOptions({ projectId: project.id }),
            staleTime: 0,
          })
        : null;
      return trpcClient.projects.delete.mutate({
        projectId: project.id,
        confirmation,
        expectedRevision: latest?.revision ?? revision,
        idempotencyKey: requestKey.current,
      });
    },
    onSuccess: (result) => {
      setJobId(result.jobId);
      queryClient.setQueryData(trpc.projects.deletion.queryKey({ projectId: project.id, jobId: result.jobId }), result);
      void queryClient.invalidateQueries({
        queryKey: trpc.projects.deletion.queryKey({ projectId: project.id, jobId: result.jobId }),
      });
    },
  });
  const failed = status.data?.status === "failed";
  const pending = remove.isPending || Boolean(jobId && !failed && status.data?.status !== "succeeded");
  useEffect(() => {
    if (status.data?.status !== "succeeded" || finished.current) return;
    finished.current = true;
    notify(`${project.name} deleted.`);
    void queryClient.invalidateQueries();
    dialog.close();
    location.assign("/");
  }, [status.data?.status, project.name, queryClient, dialog, notify]);
  const error = status.error ?? remove.error;
  return (
    <>
      <div className="dialog-body">
        <p>
          This permanently deletes <strong>{project.name}</strong>. This cannot be undone.
        </p>
        <ul>
          <li>Repositories and published code in Veltic Git, tasks and desks.</li>
          <li>
            Every member’s workspaces and sandboxes, including other people’s private workspaces, files and terminals.
          </li>
          <li>Previews, app links, tokens and app data.</li>
        </ul>
        <p>Anything already synced to GitHub and billing records stay.</p>
        <p>All project workspaces and sandboxes are stopped and deleted before the project data is removed.</p>
        {jobId && (
          <p role="status">
            {failed
              ? "Deletion failed. The project has not been fully removed."
              : "Deleting project… This continues if you close this dialog."}
          </p>
        )}
        {status.data?.error && (
          <p role="alert" className="form-error">
            {status.data.error}
          </p>
        )}
        {error && (
          <p role="alert" className="form-error">
            {errorMessage(error)} Check the deletion status before retrying.
          </p>
        )}
        {!pending && (
          <form
            id="delete-project-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (confirmation !== project.name || remove.isPending) return;
              if (failed) requestKey.current = idempotencyKey();
              remove.mutate();
            }}
          >
            <Field label={`Type ${project.name} to confirm`}>
              <input
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
                autoComplete="off"
                required
              />
            </Field>
          </form>
        )}
      </div>
      <div className="dialog-foot">
        <button
          className="button"
          data-autofocus
          onClick={() => {
            if (jobId) dialog.close();
            else openSettingsAt({ scope: "project", id: project.id, section: "general" });
          }}
        >
          {jobId ? "Close" : "Keep project"}
        </button>
        {!pending && (
          <button
            className="button danger"
            type="submit"
            form="delete-project-form"
            disabled={confirmation !== project.name || remove.isPending}
          >
            {failed ? "Retry deletion" : "Delete project"}
          </button>
        )}
      </div>
    </>
  );
}
