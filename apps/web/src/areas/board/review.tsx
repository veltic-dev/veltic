import { plural } from "../../lib/format.ts";
import { BinaryFileView } from "../../lib/binary-file.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Review } from "@veltic/shared";
import { Fragment, useEffect, useState, type FormEvent } from "react";
import { idempotencyKey, trpc, trpcClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useMe, usePeople, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { CommitSha, Field, StatePill } from "../../lib/ui.tsx";
import { useConfigureApp } from "../repos/open.tsx";
import { ApprovedSummary } from "../teams/run-summary.tsx";
import { DiffLines, DiffStats } from "./diff.tsx";
import { useReconcile } from "./reconcile.tsx";
import { errorText, useBoardDialog, useRefresh } from "./shared.tsx";
import { RubricCheck, reviewEvidenceId } from "./rubric-check.tsx";
import "./review-mirror.css";

/* One published snapshot inside a task (mockups-mvp/reviews.js rvReviewSection): its
   candidate-bound checks, line diff, discussion, the author's private feedback controls,
   blockers and merge. Replaced versions collapse into "Previous snapshot". */
const background = new Map<string, { kind: "merge" | "checks"; at: number }>();

export function ReviewSection({ review, assigneeUserId }: { review: Review; assigneeUserId?: string | null }) {
  const { me, person } = usePeople();
  const project = useProject(review.projectId);
  const canRegrade =
    me?.role !== "viewer" &&
    (project?.currentRole === "admin" || (project?.currentRole === "member" && me?.userId === assigneeUserId));
  const live = useMe().data?.runtime?.mode === "live";
  const queryClient = useQueryClient();
  const notify = useNotify();
  const refresh = useRefresh();
  const feedbackSent = useFeedbackSentDialog();
  const reconcile = useReconcile();
  const configureApp = useConfigureApp();
  const repositories = useQuery(trpc.repos.list.queryOptions({ projectId: review.projectId }));
  /* The pull request line matters only when a reviewed repository syncs with GitHub. */
  const onGitHub = review.repos.some((r) => repositories.data?.find((repo) => repo.slug === r.slug)?.github);
  const missingChecks = review.missingChecks?.length
    ? review.missingChecks
    : !review.checks.length && !review.checksRunning
      ? (repositories.data ?? [])
          .filter((repo) => review.repos.some((item) => item.slug === repo.slug))
          .map((repo) => ({ repoId: repo.id, slug: repo.slug }))
      : [];
  const author = person(review.authorUserId)?.name ?? "A teammate";
  const merged = review.status === "merged";
  const archived = review.status === "superseded" || review.status === "closed";
  const isAuthor = review.authorUserId === me?.userId;
  const source = review.source;
  const fileCount = review.files.length;
  const passed = review.checks.filter((c) => c.status === "passed").length;
  const allPassed = review.checks.length > 0 && passed === review.checks.length;
  const checksPending = review.checks.some((check) => check.status === "pending" || check.status === "running");
  const grading = review.checks.some((check) => check.rubric?.state === "pending");
  const feedbackForm = `rv-feedback-${review.id}`;
  const [threads, setThreads] = useState<string[]>([]);
  const [checks, setChecks] = useState<string[]>([]);
  const [confirmMerge, setConfirmMerge] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [markDone, setMarkDone] = useState<boolean | null>(null);
  const [comment, setComment] = useState({ text: "", file: "", outcome: "comment" });

  /* Merges and check runs finish in the background (the section may remount meanwhile,
     as the dialog reorders); say how they ended. */
  useEffect(() => {
    const pending = background.get(review.id);
    const kind = pending && Date.now() - pending.at < 60_000 ? pending.kind : null;
    if (pending && !kind) background.delete(review.id);
    if (kind === "merge" && !review.merging) {
      background.delete(review.id);
      notify(
        review.status === "merged"
          ? "Selected changes merged into project main. Agent workspaces remain private."
          : review.partial
            ? "One repository merged. The remaining repositories are unchanged; retry to finish."
            : "Project main changed. Ask the author to update and share a new snapshot before merging.",
        { tone: review.status === "merged" ? "done" : "warn" },
      );
      refresh("repos", "projects");
    }
    if (kind === "checks" && !review.checksRunning) {
      background.delete(review.id);
      notify(
        review.missingChecks?.length
          ? "No checks yet. Add a required check in Configure app."
          : "Candidate checks rerun. Failing code needs a revised snapshot.",
      );
    }
  }, [
    review.id,
    review.merging,
    review.checksRunning,
    review.status,
    review.partial,
    review.missingChecks?.length,
    notify,
    refresh,
  ]);

  const act = useMutation({
    mutationFn: async (
      action:
        | { kind: "merge" | "checks" | "interrupt" | "prepare" | "close" }
        | { kind: "resolve"; commentId: string }
        | { kind: "comment" }
        | { kind: "feedback" },
    ) => {
      const base = { shareId: review.id, idempotencyKey: idempotencyKey() };
      switch (action.kind) {
        case "close":
          return trpcClient.board.closeReview.mutate({ ...base, expectedRevision: review.revision });
        case "merge":
          return trpcClient.board.merge.mutate({
            ...base,
            expectedRevision: review.revision,
            markTaskDone: markDone ?? (review.otherOpenReviews ?? 0) === 0,
          });
        case "checks":
          return trpcClient.board.runChecks.mutate({ ...base, expectedRevision: review.revision });
        case "interrupt":
          return trpcClient.board.interruptMerge.mutate(base);
        case "prepare":
          return trpcClient.board.prepareAuthor.mutate(base);
        case "resolve":
          return trpcClient.board.resolveThread.mutate({ ...base, commentId: action.commentId });
        case "comment":
          return trpcClient.board.commentOnReview.mutate({
            ...base,
            text: comment.text,
            file: comment.file,
            request: comment.outcome === "request",
          });
        case "feedback":
          return trpcClient.board.sendFeedback.mutate({ ...base, commentIds: threads, checks });
      }
    },
    onSuccess: (result, action) => {
      refresh(action.kind === "feedback" || action.kind === "prepare" ? "agents" : "projects");
      if ((action.kind === "merge" || action.kind === "checks") && result && "merging" in result) {
        background.set(review.id, { kind: action.kind, at: Date.now() });
        queryClient.setQueryData(
          trpc.board.getTask.queryKey({ taskId: review.taskId }),
          (detail) => detail && { ...detail, reviews: detail.reviews.map((r) => (r.id === result.id ? result : r)) },
        );
      }
      if (action.kind === "interrupt") notify("The next merge will pause after the first repository (demo).");
      if (action.kind === "close") {
        setConfirmClose(false);
        notify("Review closed.");
      }
      if (action.kind === "prepare") notify("Your private review workspace is ready. Select the feedback to send.");
      if (action.kind === "comment") {
        notify(comment.outcome === "request" ? "Changes requested on this snapshot." : "Review comment posted.");
        setComment({ text: "", file: "", outcome: "comment" });
      }
      if (action.kind === "feedback" && result && "workspaceName" in result) {
        setThreads([]);
        setChecks([]);
        feedbackSent(result);
      }
    },
    onError: (error, action) =>
      notify(
        errorText(
          error,
          action.kind === "merge" ? "The merge didn’t start. Refresh and try again." : "That didn’t work. Try again.",
        ),
        { tone: "warn" },
      ),
  });

  const postReview = (e: FormEvent) => {
    e.preventDefault();
    if (!comment.text.trim()) return;
    act.mutate({ kind: "comment" });
  };
  const sendFeedback = (e: FormEvent) => {
    e.preventDefault();
    if (!threads.length && !checks.length)
      return notify("Select review threads or check output first.", { tone: "warn" });
    act.mutate({ kind: "feedback" });
  };
  const toggle = (list: string[], set: (next: string[]) => void, value: string, on: boolean) =>
    set(on ? [...list, value] : list.filter((v) => v !== value));

  const body = (
    <section className="shared-change" id={`review-${review.id}`} aria-label={`Snapshot from ${author}`}>
      <div className="shared-change-head">
        <div>
          <h3>Snapshot from {author}</h3>
          <p className="meta">
            Version {review.version} · {plural(fileCount, "file")}
          </p>
        </div>
        <StatePill status={review.tone} label={review.label} />
      </div>
      <p className="meta">
        Based on{" "}
        {review.repos.map((r, i) => (
          <Fragment key={r.slug}>
            {i > 0 && ", "}
            <span className="mono">
              {r.slug} @ <CommitSha sha={r.baseSha} />
            </span>
          </Fragment>
        ))}
      </p>
      {review.githubMirrorPending && (
        <p className="meta" role="status">
          Opening GitHub pull request…
        </p>
      )}
      {review.githubMirrorError && (
        <p className="meta" role="status">
          {review.githubMirrorError}
        </p>
      )}
      {review.githubPullRequests.length ? (
        <div className="review-pr-links" aria-label="GitHub pull requests">
          {review.githubPullRequests.map((pullRequest) => (
            <a
              key={pullRequest.repoId}
              className="button small review-pr-chip"
              href={pullRequest.url}
              target="_blank"
              rel="noreferrer"
              title={`${repositories.data?.find((repo) => repo.id === pullRequest.repoId)?.slug ?? "Snapshot"}: ${pullRequest.headSha}`}
            >
              <Icon name="git" size={13} />
              GitHub PR #{pullRequest.number}
              <span className="meta">{pullRequest.state[0]!.toUpperCase() + pullRequest.state.slice(1)}</span>
            </a>
          ))}
        </div>
      ) : onGitHub && !review.githubMirrorPending ? (
        <p className="meta">No GitHub pull request for this snapshot.</p>
      ) : null}
      <details className="rv-disclosure">
        <summary className={`check-line ${allPassed || !review.checks.length || checksPending ? "" : "failed"}`}>
          <Icon
            name={allPassed ? "checkCircle" : !review.checks.length || checksPending ? "clock" : "alert"}
            size={13}
          />
          {review.checks.length ? `${passed} of ${plural(review.checks.length, "check")} passed` : "No checks yet"}
          {grading && " · Grading…"}
        </summary>
        <p className="meta">
          Results belong to the selected snapshot content and its base.{" "}
          {!live && review.checks.some((check) => !check.detailsUrl) && "Local checks are scripted in this demo."}
        </p>
        {review.checks.map((c, i) =>
          c.rubric ? (
            <RubricCheck key="rubric-grade" check={c} review={review} index={i} canRegrade={canRegrade} />
          ) : (
            <details key={`${c.name}-${i}`} className="rv-check" id={reviewEvidenceId(review.id, "check", i)}>
              <summary data-testid={`review-check-${review.id}-${i}`}>
                {c.name} · {c.status}
                {!c.required && " · Optional"}
                {Object.entries(c.snapshotShas ?? {}).map(([repo, sha]) => (
                  <Fragment key={repo}>
                    {" "}
                    ·{" "}
                    <code className="mono" title={`${repo}: ${sha}`}>
                      {sha.slice(0, 7)}
                    </code>
                  </Fragment>
                ))}
                {c.outdated && <span className="side-tag check-outdated">Ran on an older version</span>}
              </summary>
              <p className="meta">
                {Object.entries(c.snapshotShas ?? {}).length
                  ? Object.entries(c.snapshotShas ?? {}).map(([repo, sha]) => (
                      <span className="check-sha mono" title={sha} key={repo}>
                        {repo} @ {sha.slice(0, 7)}
                      </span>
                    ))
                  : "Commit not recorded."}
              </p>
              {!c.detailsUrl && <p className="meta mono">{c.command ?? "Command not recorded"}</p>}
              {c.detailsUrl && (
                <p className="meta">
                  <a href={c.detailsUrl} target="_blank" rel="noreferrer">
                    View on GitHub
                  </a>
                </p>
              )}
              <pre>{c.output}</pre>
              {source && !merged && !archived && (
                <label className="check-option">
                  <input
                    type="checkbox"
                    name="checks"
                    value={i}
                    form={feedbackForm}
                    checked={checks.includes(c.name)}
                    onChange={(e) => toggle(checks, setChecks, c.name, e.target.checked)}
                  />
                  <span>Include {c.name} in agent feedback</span>
                </label>
              )}
            </details>
          ),
        )}
      </details>
      {!merged &&
        !archived &&
        missingChecks.map((repo) => (
          <button
            key={repo.repoId}
            className="button small"
            onClick={() => configureApp({ repoId: repo.repoId, checks: true })}
          >
            {missingChecks.length > 1 ? `Add a check · ${repo.slug}` : "Add a check"}
          </button>
        ))}
      {!merged && !archived && (
        <button
          className="button small"
          disabled={review.checksRunning || review.merging}
          onClick={() => act.mutate({ kind: "checks" })}
        >
          {review.checksRunning ? "Running checks…" : "Run candidate checks"}
        </button>
      )}
      {review.files.map((f, i) => (
        <details key={`${f.repo}/${f.file}`} className="review-file" id={reviewEvidenceId(review.id, "file", i)}>
          <summary>
            <Icon name="file" size={12} />
            <span>
              {f.repo} / {f.file}
            </span>
            {!f.binary && <DiffStats added={f.added} removed={f.removed} />}
          </summary>
          {f.binary ? (
            <BinaryFileView file={f.file} binary={f.binary} />
          ) : (
            <DiffLines rows={f.rows} label={`${f.file} changes`} />
          )}
        </details>
      ))}
      <ApprovedSummary shareId={review.id} />
      {(review.partial || (merged && review.repos.length > 1)) && (
        <div className="rv-merge-results" aria-label="Merge results">
          {review.repos.map((r) => (
            <p key={r.slug}>
              {r.slug} ·{" "}
              {r.merged ? (
                <>
                  Merged at <CommitSha sha={r.mergedSha} />
                </>
              ) : (
                "Not merged. Retry is available."
              )}
            </p>
          ))}
        </div>
      )}
      {(!archived || review.comments.length > 0) && (
        <details className="rv-disclosure" open={review.comments.length > 0}>
          <summary>Review discussion{review.comments.length ? ` (${review.comments.length})` : ""}</summary>
          {review.comments.length ? (
            review.comments.map((c) => (
              <div key={c.id} className="rv-comment">
                <p className="meta">
                  {c.external?.authorLogin ?? person(c.authorUserId)?.name ?? "A teammate"}
                  {c.external?.bot && (
                    <>
                      {" "}
                      <span className="product-tag">Bot</span>
                    </>
                  )}
                  {c.file ? ` · ${c.file}` : ""} ·{" "}
                  {c.resolved ? "Resolved" : c.request ? "Changes requested" : "Comment"}
                </p>
                {c.external && (
                  <p className="meta">
                    On <CommitSha sha={c.external.commitSha} /> ·{" "}
                    <a href={c.external.url} target="_blank" rel="noreferrer">
                      View on GitHub
                    </a>
                  </p>
                )}
                <p>{c.text}</p>
                {c.response && <p className="meta">Author: {c.response}</p>}
                {source && !merged && !archived && !c.resolved && (
                  <label className="check-option">
                    <input
                      type="checkbox"
                      name="comments"
                      value={c.id}
                      form={feedbackForm}
                      checked={threads.includes(c.id)}
                      onChange={(e) => toggle(threads, setThreads, c.id, e.target.checked)}
                    />
                    <span>Send this thread to my agent</span>
                  </label>
                )}
                {!archived && !c.resolved && c.authorUserId === me?.userId && (
                  <button
                    className="button small ghost"
                    onClick={() => act.mutate({ kind: "resolve", commentId: c.id })}
                  >
                    Resolve thread
                  </button>
                )}
              </div>
            ))
          ) : (
            <p className="meta">Discuss the published files with your team.</p>
          )}
          {!merged && !archived && (
            <form id={`rv-comment-${review.id}`} onSubmit={postReview}>
              <Field label="Review comment">
                <textarea
                  name="comment"
                  required
                  maxLength={2000}
                  placeholder="What should change, or what looks good?"
                  value={comment.text}
                  onChange={(e) => setComment({ ...comment, text: e.target.value })}
                />
              </Field>
              <div className="field-pair">
                <Field label="About">
                  <select
                    name="file"
                    value={comment.file}
                    onChange={(e) => setComment({ ...comment, file: e.target.value })}
                  >
                    <option value="">Whole snapshot</option>
                    {review.files.map((f) => (
                      <option key={`${f.repo}/${f.file}`}>
                        {f.repo} / {f.file}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Review outcome">
                  <select
                    name="outcome"
                    value={comment.outcome}
                    onChange={(e) => setComment({ ...comment, outcome: e.target.value })}
                  >
                    <option value="comment">Comment</option>
                    <option value="request">Request changes</option>
                  </select>
                </Field>
              </div>
              <button className="button small" type="submit">
                Post review
              </button>
            </form>
          )}
          {source && !archived && (
            <form id={feedbackForm} className="rv-feedback" onSubmit={sendFeedback}>
              <p className="meta">Only selected threads and check output will be sent to {source.name}.</p>
              <button className="button small" type="submit">
                Send selected feedback to my agent
              </button>
            </form>
          )}
        </details>
      )}
      {review.blocked && !archived && (
        <div className="notice warn">
          <Icon name="alert" size={13} />
          <span>{review.blocked}</span>
        </div>
      )}
      {review.stale && !archived && !merged && isAuthor && (
        <button className="button" onClick={() => reconcile({ shareId: review.id })}>
          Update in my workspace
        </button>
      )}
      {!source && !review.stale && !merged && !archived && isAuthor && (
        <button className="button" onClick={() => act.mutate({ kind: "prepare" })}>
          Prepare review workspace
        </button>
      )}
      {!merged && !archived && (
        <>
          <button className="button primary" disabled={Boolean(review.blocked)} onClick={() => setConfirmMerge(true)}>
            <Icon name="check" size={13} />
            {review.merging
              ? "Merging…"
              : review.partial
                ? "Retry remaining repositories"
                : `Merge ${plural(fileCount, "file")} into main`}
          </button>
          {confirmMerge && !review.merging && (
            <div className="rv-feedback" role="group" aria-label="Merge confirmation">
              <p className="meta">Merge these published files into project main?</p>
              <label className="check-option">
                <input
                  type="checkbox"
                  checked={markDone ?? (review.otherOpenReviews ?? 0) === 0}
                  onChange={(e) => setMarkDone(e.target.checked)}
                />
                <span>Mark {review.taskKey} done</span>
              </label>
              <button className="button" onClick={() => setConfirmMerge(false)}>
                Cancel
              </button>{" "}
              <button
                className="button primary"
                disabled={act.isPending || Boolean(review.blocked)}
                onClick={() => {
                  setConfirmMerge(false);
                  act.mutate({ kind: "merge" });
                }}
              >
                Confirm merge
              </button>
            </div>
          )}
          {!live && review.repos.length > 1 && !review.partial && (
            <details className="rv-disclosure rv-demo">
              <summary>Try a merge interruption</summary>
              <p className="meta">
                Pause the next merge after its first repository. Retry completes only the remaining repositories.
              </p>
              <button className="button small" onClick={() => act.mutate({ kind: "interrupt" })}>
                {review.interruptArmed ? "Interruption armed" : "Interrupt next merge"}
              </button>
            </details>
          )}
        </>
      )}
      {!merged &&
        !archived &&
        !review.partial &&
        (isAuthor || project?.currentRole === "admin") &&
        (confirmClose ? (
          <div className="rv-feedback" role="group" aria-label="Close review confirmation">
            <p className="meta">
              Close this review? Its GitHub pull requests will close and its review branches will be deleted.
            </p>
            <button className="button" autoFocus onClick={() => setConfirmClose(false)}>
              Keep review
            </button>{" "}
            <button
              className="button danger"
              disabled={act.isPending || review.merging}
              onClick={() => act.mutate({ kind: "close" })}
            >
              {act.isPending ? "Closing…" : "Close review"}
            </button>
          </div>
        ) : (
          <button className="button ghost" disabled={review.merging} onClick={() => setConfirmClose(true)}>
            Close review
          </button>
        ))}
    </section>
  );
  return archived ? (
    <details className="rv-disclosure">
      <summary>
        {review.status === "closed" ? "Closed review" : "Previous snapshot"} · version {review.version} ·{" "}
        {review.candidate}
      </summary>
      {body}
    </details>
  ) : (
    body
  );
}

/* After feedback goes to your own agent: its conversation stays private to you. */
function useFeedbackSentDialog() {
  const dialog = useBoardDialog();
  return (sent: { workspaceId: string; workspaceName: string; comments: number; checks: number }) =>
    dialog.open({
      title: "Feedback sent to your agent",
      body: (
        <p>
          {sent.workspaceName} received {sent.comments} review threads and {sent.checks} check results. Its private
          conversation remains visible only to you.
        </p>
      ),
      footer: <FeedbackSentFooter workspaceId={sent.workspaceId} onClose={dialog.close} />,
    });
}

function FeedbackSentFooter({ workspaceId, onClose }: { workspaceId: string; onClose: () => void }) {
  return (
    <>
      <button className="button" onClick={onClose}>
        Close
      </button>
      <Link className="button primary" to="/agents/$agentId" params={{ agentId: workspaceId }} onClick={onClose}>
        Open agent feedback
      </Link>
    </>
  );
}
