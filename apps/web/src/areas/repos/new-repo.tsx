import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { REPO_STACKS, npGithub, setupProfileId, type SetupProfileId } from "@veltic/shared";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { GitHubRepositoryPicker } from "../github/repository-picker.tsx";
import { useProject } from "../../lib/session.ts";
import { useLiveMode } from "../../lib/runtime.ts";
import { Field } from "../../lib/ui.tsx";
import { reason, useRepos, useStore, type Nav, type Store } from "./data.ts";

/* Add repository (mockups-mvp/app.js new-repo, with environment.js's optional app setup):
   a new Veltic-hosted repository or a GitHub import, which copies the default branch with
   simulated progress. Either way Veltic hosts it. */
export type NewRepoState = { source: "new" | "github"; pending: boolean };
export const NAME_PATTERN = "[a-zA-Z0-9_.\\-]+";

export function NewRepoForm({
  projectId,
  store,
  nav,
  onImported,
}: {
  projectId: string;
  store: Store<NewRepoState>;
  nav: Nav;
  onImported: () => void;
}) {
  const { source } = useStore(store);
  const github = source === "github";
  const [remotes, setRemotes] = useState<string[]>([]);
  const remoteInput = useRef<HTMLInputElement>(null);
  const requestKey = useRef({ input: "", key: "" });
  const project = useProject(projectId);
  const repositories = useRepos(projectId);
  const live = useLiveMode();
  const dialog = useDialog();
  const notify = useNotify();
  const queryClient = useQueryClient();
  const create = useMutation({
    mutationFn: async (v: { name: string; remotes: string[]; stack: string; template: SetupProfileId | undefined }) => {
      const input = JSON.stringify({ source, ...v });
      if (requestKey.current.input !== input) requestKey.current = { input, key: idempotencyKey() };
      if (github)
        return trpcClient.repos.import.mutate({
          projectId,
          remotes: v.remotes,
          idempotencyKey: requestKey.current.key,
        });
      const repo = await trpcClient.repos.create.mutate({
        projectId,
        source: "new",
        name: v.name,
        stack: v.stack as (typeof REPO_STACKS)[number],
        ...(v.template ? { template: v.template } : {}),
        idempotencyKey: requestKey.current.key,
      });
      return [repo];
    },
    onMutate: () => store.set({ pending: true }),
    onSettled: () => store.set({ pending: false }),
    onSuccess: (created, v) => {
      void queryClient.invalidateQueries({ queryKey: trpc.repos.list.queryKey({ projectId }) });
      void queryClient.invalidateQueries({ queryKey: trpc.projects.pathKey() });
      dialog.close();
      if (github) onImported();
      else if (created[0]) nav.repo(created[0].id, { setup: Boolean(v.template) });
    },
    onError: (error) => notify(reason(error, "The repository wasn’t created. Try again."), { tone: "warn" }),
  });
  return (
    <form
      id="repo-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (create.isPending) return;
        if (github && (!remotes.length || remotes.some((remote) => !npGithub(remote)))) {
          notify("Choose at least one GitHub repository, using owner/repository or a github.com link.", {
            tone: "warn",
          });
          remoteInput.current?.focus();
          return;
        }
        const data = new FormData(e.currentTarget);
        const template = setupProfileId.safeParse(data.get("envTemplate"));
        create.mutate({
          name: String(data.get("name") ?? "").trim(),
          remotes: remotes.map(npGithub),
          stack: String(data.get("stack")),
          template: template.success ? template.data : undefined,
        });
      }}
    >
      <fieldset className="np-lock" disabled={create.isPending}>
        <div className="segmented" role="radiogroup" aria-label="Repository source">
          <label>
            <input
              type="radio"
              name="source"
              value="new"
              checked={!github}
              onChange={() => store.set({ source: "new" })}
            />
            <span>
              <Icon name="plus" size={13} />
              New repository
            </span>
          </label>
          <label>
            <input
              type="radio"
              name="source"
              value="github"
              checked={github}
              onChange={() => store.set({ source: "github" })}
            />
            <span>
              <Icon name="git" size={13} />
              Import from GitHub
            </span>
          </label>
        </div>
        <div data-source="new" hidden={github}>
          <Field label="Repository name">
            <input name="name" required={!github} pattern={NAME_PATTERN} maxLength={60} placeholder="my-app" />
          </Field>
        </div>
        <div data-source="github" hidden={!github}>
          {github && (
            <GitHubRepositoryPicker
              value={remotes}
              onChange={setRemotes}
              inputRef={remoteInput}
              live={live}
              existing={{
                remotes: (repositories.data ?? []).flatMap((repo) => (repo.github ? [repo.github] : [])),
                projectName: project?.name ?? "this project",
              }}
            />
          )}
          <p className="meta field-note">
            Copies the default branch into Veltic-hosted Git and keeps the connection for optional sync. Only the
            published main branch is ever synced back.
          </p>
        </div>
        <div hidden={github}>
          <Field label="Project type">
            <select name="stack">
              {REPO_STACKS.map((stack) => (
                <option key={stack}>{stack}</option>
              ))}
            </select>
          </Field>
          <p className="meta">Veltic hosts the repository either way.</p>
          <details className="env-details">
            <summary>App setup (optional)</summary>
            <Field label="Sample source">
              <select name="envTemplate">
                <option value="">Repository only</option>
                <option value="starter">React + API starter</option>
                <option value="static">React frontend starter</option>
                <option value="imported">Existing app with setup issues</option>
              </select>
            </Field>
            <p className="meta">Adds sample files and opens guided setup after creation.</p>
          </details>
        </div>
      </fieldset>
    </form>
  );
}

export function NewRepoFooter({ store }: { store: Store<NewRepoState> }) {
  const { source, pending } = useStore(store);
  const dialog = useDialog();
  return (
    <>
      <button type="button" className="button" onClick={dialog.close}>
        Cancel
      </button>
      <button className="button primary" type="submit" form="repo-form" id="repo-submit" disabled={pending}>
        {source === "github" ? "Import repositories" : "Create repository"}
      </button>
    </>
  );
}
