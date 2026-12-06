import { useMutation } from "@tanstack/react-query";
import { trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { shortSha } from "../../lib/format.ts";
import { createStore, useRepo, useRepos, useStore, type Store } from "./data.ts";

/* Export published code (mockups-mvp/environment.js envExportDialog): a .tar of a
   repository's published revision, built by the server. Private working changes,
   conversations, secrets and app data stay in Veltic. */
export type ExportState = { pending: boolean };
export const exportStore = () => createStore<ExportState>({ pending: false });

/* The project comes from the target, or from the repository it names. */
export function useExportProject(target: { projectId?: string; repoId?: string }) {
  const repo = useRepo(target.repoId ?? "");
  return target.projectId ?? (target.repoId ? repo.data?.projectId : undefined);
}

function download(fileName: string, base64: string) {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/x-tar" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ExportBody({
  target,
  store,
}: {
  target: { projectId?: string; repoId?: string };
  store: Store<ExportState>;
}) {
  const projectId = useExportProject(target);
  const repos = useRepos(projectId ?? "").data;
  const notify = useNotify();
  const archive = useMutation({
    mutationFn: (repoId: string) => trpcClient.repos.exportCode.query({ repoId }),
    onMutate: () => store.set({ pending: true }),
    onSettled: () => store.set({ pending: false }),
    onSuccess: (result) => {
      download(result.fileName, result.archive);
      notify(
        `Downloaded published ${repos?.find((r) => r.id === result.repoId)?.name ?? "code"} at ${shortSha(result.sha)}.`,
      );
    },
    onError: () => notify("The archive wasn’t created. Try again.", { tone: "warn" }),
  });
  if (!repos) return null;
  return (
    <>
      <p>Download the published files as a .tar archive, with the repository revision and startup instructions.</p>
      <form
        id="env-export-form"
        onSubmit={(e) => {
          e.preventDefault();
          const repoId = String(new FormData(e.currentTarget).get("repo") ?? "");
          if (repoId && !archive.isPending) archive.mutate(repoId);
        }}
      >
        <Field label="Repository">
          <select name="repo" required defaultValue={target.repoId}>
            {repos.map((r) => (
              <option key={r.id} value={r.id} title={r.sha}>
                {r.name} · {r.branch} @ {shortSha(r.sha)}
              </option>
            ))}
          </select>
        </Field>
        <p className="meta">
          The export contains published source only. Private working changes, conversations, secrets and app data stay
          in Veltic.
        </p>
      </form>
      <details className="env-details">
        <summary>Run or deploy elsewhere</summary>
        <ol className="env-deploy-steps">
          <li>Extract the archive and install the project’s dependencies.</li>
          <li>Set environment variables in your chosen hosting service.</li>
          <li>Run the build and configure frontend/API startup commands.</li>
          <li>Create or restore your app database separately.</li>
        </ol>
        <p className="meta">
          Export downloads source files. It does not deploy an app or provide a production-ready template.
        </p>
      </details>
    </>
  );
}

export function ExportFooter({
  target,
  store,
}: {
  target: { projectId?: string; repoId?: string };
  store: Store<ExportState>;
}) {
  const dialog = useDialog();
  const { pending } = useStore(store);
  const projectId = useExportProject(target);
  const repos = useRepos(projectId ?? "").data;
  return (
    <>
      <button type="button" className="button" onClick={dialog.close}>
        Close
      </button>
      <button className="button primary" type="submit" form="env-export-form" disabled={!repos?.length || pending}>
        Download source archive
      </button>
    </>
  );
}
