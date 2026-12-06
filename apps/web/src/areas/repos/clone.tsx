import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { CopyCode } from "../../components/actions.tsx";
import { trpc, trpcClient, idempotencyKey } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { useRepo } from "./data.ts";

/* Clone published main with Git. Veltic Git has no personal Git credential: the human path is
   git.issueCloneToken, a one-hour, read-only credential for this repository's published
   branch, issued through one of your own agent workspaces on it. It never reaches the
   agent's private refs and never pushes. The command carries no secret: Git asks for a
   password and the credential is pasted there, so it stays out of shell history, process
   lists and .git/config. git.revokeCloneTokens revokes these credentials only, leaving the
   agent's own Git access. */
export const cloneCommand = (origin: string, repoId: string, slug: string) => {
  const url = new URL(`/git/${repoId}.git`, origin);
  url.username = "veltic";
  return `git clone ${url.toString()} ${slug}`;
};

export function CloneBody({ repoId, onStartAgent }: { repoId: string; onStartAgent: () => void }) {
  const repo = useRepo(repoId).data;
  const dialog = useDialog();
  const notify = useNotify();
  const mine = useQuery({
    ...trpc.agents.listMine.queryOptions({ projectId: repo?.projectId ?? "" }),
    enabled: Boolean(repo),
  });
  const bound = (mine.data ?? []).filter((w) => ((w.body.repos ?? []) as string[]).includes(repo?.slug ?? ""));
  const [chosen, setChosen] = useState<string>();
  const workspace = bound.find((w) => w.id === chosen) ?? bound[0];
  const scope = () => ({
    repoId,
    workspaceId: workspace!.id,
    expectedRevision: workspace!.revision,
    idempotencyKey: idempotencyKey(),
  });
  const issue = useMutation({
    mutationFn: () => trpcClient.git.issueCloneToken.mutate(scope()),
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  const revoke = useMutation({
    mutationFn: () => trpcClient.git.revokeCloneTokens.mutate(scope()),
    onSuccess: () => {
      issue.reset();
      notify("Clone credentials revoked.");
    },
    onError: (error) => notify(error.message, { tone: "warn" }),
  });
  if (!repo || !mine.data) return null;
  if (!workspace)
    return (
      <>
        <p>
          A Git credential belongs to one of your agents on {repo.name}. Start an agent on this repository, then come
          back to clone it.
        </p>
        <div className="actions">
          <button
            type="button"
            className="button primary"
            onClick={() => {
              dialog.close();
              onStartAgent();
            }}
          >
            Start agent
          </button>
        </div>
      </>
    );
  const credential = issue.data;
  return (
    <>
      <p>
        Clone a read-only copy of {repo.name}’s published {repo.branch}. Changes reach {repo.branch} through a review,
        so pushing to it is refused.
      </p>
      {bound.length > 1 && (
        <Field label="Credential from">
          <select
            value={workspace.id}
            onChange={(e) => {
              setChosen(e.target.value);
              issue.reset();
            }}
          >
            {bound.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {credential ? (
        <>
          <CopyCode value={cloneCommand(window.location.origin, repo.id, repo.slug)} label="Copy clone command" />
          <p className="meta">When Git asks for a password, paste this credential:</p>
          <CopyCode value={credential.token} label="Copy credential" />
          <p className="meta">
            It reads only {repo.name}’s published {repo.branch}, works for one hour and isn’t shown again. Create
            another when it expires.
          </p>
          <div className="actions">
            <button type="button" className="button" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
              Revoke clone credentials
            </button>
          </div>
        </>
      ) : (
        <div className="actions">
          <button type="button" className="button primary" disabled={issue.isPending} onClick={() => issue.mutate()}>
            Create a one-hour credential
          </button>
          <button type="button" className="button" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
            Revoke clone credentials
          </button>
        </div>
      )}
    </>
  );
}
