import { useMutation } from "@tanstack/react-query";
import type { Repository } from "@veltic/shared";
import { idempotencyKey, trpcClient } from "../../lib/api.ts";
import { useDialog } from "../../lib/dialog.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { useMe } from "../../lib/session.ts";
import { Field } from "../../lib/ui.tsx";
import { reason, stale, useRepo, useRepoCache } from "./data.ts";
import { syncLabel } from "./sync.ts";

/* GitHub sync for one repository (mockups-mvp/app.js syncDialog, with reviews.js's
   divergence controls). Any project member manages it; only the published branch syncs,
   and a diverged remote is reconciled in a private workspace, never force-pushed. New
   GitHub commits arrive through verified push deliveries or Check for changes; mock mode
   keeps a simulated incoming change to try the reconcile. */
const REMOTE = "[A-Za-z0-9_.\\-]+/[A-Za-z0-9_.\\-]+";

function useFailure() {
  const notify = useNotify();
  return (error: unknown) =>
    notify(
      stale(error)
        ? "Someone changed this repository first. It now shows the latest."
        : reason(error, "That didn’t work. Try again."),
      { tone: "warn" },
    );
}

export function SyncBody({ repoId, onReconcile }: { repoId: string; onReconcile: (repo: Repository) => void }) {
  const repo = useRepo(repoId).data;
  const cache = useRepoCache();
  const notify = useNotify();
  const failed = useFailure();
  const sync = useMutation({
    mutationKey: ["repos.syncGithub", repoId],
    mutationFn: (v: { repo: Repository; remote: string }) =>
      trpcClient.repos.syncGithub.mutate({
        repoId: v.repo.id,
        remote: v.remote,
        expectedRevision: v.repo.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (r) => {
      cache(r);
      notify("Syncing published main…");
    },
    onError: failed,
  });
  const check = useMutation({
    mutationKey: ["repos.checkGithub", repoId],
    mutationFn: (r: Repository) =>
      trpcClient.repos.checkGithub.mutate({
        repoId: r.id,
        expectedRevision: r.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (r) => {
      cache(r);
      notify("Checking GitHub for new commits…");
    },
    onError: failed,
  });
  const live = useMe().data?.runtime?.mode === "live";
  const diverge = useMutation({
    mutationFn: (r: Repository) =>
      trpcClient.repos.simulateGithubPush.mutate({
        repoId: r.id,
        expectedRevision: r.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: cache,
    onError: failed,
  });
  if (!repo) return null;
  const checking = githubCheckOf(repo)?.state === "checking" || check.isPending;
  const busy = repo.sync === "syncing" || repo.sync === "conflict" || sync.isPending || checking;
  return (
    <>
      <p>Veltic hosts this repository. GitHub sync applies only to its published main branch.</p>
      <form
        id="github-form"
        onSubmit={(e) => {
          e.preventDefault();
          const remote = String(new FormData(e.currentTarget).get("remote") ?? "").trim();
          if (!busy && remote) sync.mutate({ repo, remote });
        }}
      >
        <Field label="GitHub repository">
          <input
            key={repo.github ?? ""}
            name="remote"
            defaultValue={repo.github ?? ""}
            placeholder="owner/repository"
            pattern={REMOTE}
            required
          />
        </Field>
        <p className="meta">
          {syncLabel(repo)}. Private workspaces and unshared branches are excluded. Project members can manage this
          connection.
        </p>
        {repo.sync === "conflict" && (
          <div className="notice">
            The remote has new commits. Reconcile them in a private workspace, then review the result. Sync never force
            pushes.
          </div>
        )}
      </form>
      {repo.sync === "conflict" ? (
        <div data-rv-github="">
          <button type="button" className="button" onClick={() => onReconcile(repo)}>
            Reconcile in my workspace
          </button>
        </div>
      ) : repo.github && repo.sync !== "syncing" ? (
        <>
          <div data-rv-github-check="">
            <button type="button" className="button small" disabled={busy} onClick={() => check.mutate(repo)}>
              {checking ? "Checking GitHub…" : "Check for changes"}
            </button>
            <p className="meta" role="status">
              {checkLabel(repo)}
            </p>
          </div>
          {!live && <DivergeDemo pending={diverge.isPending} onSimulate={() => diverge.mutate(repo)} />}
        </>
      ) : null}
    </>
  );
}

/* Mock mode only: the server refuses it in live mode. */
function DivergeDemo({ pending, onSimulate }: { pending: boolean; onSimulate: () => void }) {
  return (
    <details className="rv-disclosure rv-demo" data-rv-github="">
      <summary>Try a diverged GitHub branch</summary>
      <p className="meta">A teammate changed the README on GitHub while Veltic main also moved.</p>
      <button type="button" className="button small" disabled={pending} onClick={onSimulate}>
        Simulate incoming changes
      </button>
    </details>
  );
}

type GithubCheck = { state: "checking" | "done" | "failed"; at: string; moved?: boolean; error?: string };
const githubCheckOf = (repo: Repository) =>
  (repo.settings as { githubCheck?: GithubCheck } | null | undefined)?.githubCheck;
function checkLabel(repo: Repository) {
  const last = githubCheckOf(repo);
  if (!last) return "Looks for commits on GitHub that aren't in Veltic. Checking never pushes.";
  if (last.state === "checking") return "Looking for commits on GitHub that aren't in Veltic.";
  const at = new Date(last.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (last.state === "failed") return `Couldn't check GitHub at ${at}. ${last.error ?? "Try again."}`;
  return last.moved ? `GitHub had new commits at ${at}.` : `No new commits on GitHub as of ${at}.`;
}

export function SyncFooter({ repoId }: { repoId: string }) {
  const repo = useRepo(repoId).data;
  const dialog = useDialog();
  const cache = useRepoCache();
  const notify = useNotify();
  const failed = useFailure();
  const restore = async (r: Repository) => {
    try {
      cache(
        await trpcClient.repos.restoreGithub.mutate({
          repoId: r.id,
          expectedRevision: r.revision,
          idempotencyKey: idempotencyKey(),
        }),
      );
      notify("GitHub connection restored.");
    } catch (error) {
      failed(error);
    }
  };
  const disconnect = useMutation({
    mutationFn: (r: Repository) =>
      trpcClient.repos.disconnectGithub.mutate({
        repoId: r.id,
        expectedRevision: r.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: (r) => {
      cache(r);
      dialog.close();
      notify("GitHub disconnected. Veltic repository retained.", { undo: () => void restore(r) });
    },
    onError: failed,
  });
  if (!repo) return null;
  return (
    <>
      {repo.github && (
        <button
          type="button"
          className="button ghost"
          disabled={disconnect.isPending}
          onClick={() => disconnect.mutate(repo)}
        >
          Disconnect
        </button>
      )}
      <button
        className="button primary"
        type="submit"
        form="github-form"
        disabled={repo.sync === "syncing" || repo.sync === "conflict"}
      >
        {repo.github ? "Sync main" : "Connect GitHub"}
      </button>
    </>
  );
}
