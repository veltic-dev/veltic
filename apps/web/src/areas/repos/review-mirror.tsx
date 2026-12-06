import { useId } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { reason, stale, useRepo, useRepoCache } from "./data.ts";
import "./review-mirror.css";

export function ReviewMirrorSettings({ repoId }: { repoId: string }) {
  const repository = useRepo(repoId);
  const cache = useRepoCache();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const help = useId();
  const repo = repository.data;
  const save = useMutation({
    mutationFn: (input: { enabled: boolean; idempotencyKey: string }) =>
      trpcClient.repos.setReviewMirror.mutate({
        ...input,
        repoId,
        expectedRevision: repo!.revision,
      }),
    onSuccess: (saved) => {
      cache(saved);
      void queryClient.invalidateQueries({ queryKey: trpc.reviewBots.get.queryKey({ projectId: saved.projectId }) });
      notify(saved.reviewMirror ? "GitHub review pull requests enabled." : "GitHub review pull requests disabled.");
    },
    onError: (error) => {
      if (stale(error)) void repository.refetch();
    },
  });
  if (!repo?.github) return null;
  return (
    <section className="review-mirror-settings" aria-label="GitHub review pull requests">
      <label className="cu-toggle">
        <span>
          <strong>Open a GitHub pull request for each review</strong>
          <small id={help}>
            Lets GitHub Actions and review bots such as CodeRabbit check the shared snapshot. Merging still happens in
            Veltic.
          </small>
        </span>
        <span className="hs-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label="Open a GitHub pull request for each review"
            aria-describedby={help}
            checked={repo.reviewMirror}
            disabled={!repo.canManageReviewMirror || save.isPending}
            onChange={(event) => save.mutate({ enabled: event.target.checked, idempotencyKey: idempotencyKey() })}
          />
          <span className="hs-switch-track" aria-hidden="true" />
        </span>
      </label>
      {!repo.canManageReviewMirror && <p className="st-help">Project Admins manage GitHub review pull requests.</p>}
      {save.isPending && (
        <p className="st-help" role="status">
          Saving…
        </p>
      )}
      {save.isError && (
        <p className="st-help" role="alert">
          {stale(save.error)
            ? "Someone changed this repository first. It now shows the latest. Try again."
            : reason(save.error, "The setting couldn't save. Try again.")}
        </p>
      )}
    </section>
  );
}
