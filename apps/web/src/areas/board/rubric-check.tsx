import { useMutation } from "@tanstack/react-query";
import type { Review } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { idempotencyKey, trpcClient } from "../../lib/api.ts";
import { Icon } from "../../lib/icons.tsx";
import { useNotify } from "../../lib/toast.tsx";
import { errorText, useRefresh } from "./shared.tsx";
import "./rubric.css";

export const reviewEvidenceId = (reviewId: string, kind: "file" | "check", index: number) =>
  `review-${reviewId}-${kind}-${index}`;

export function RubricCheck({
  check,
  review,
  index,
  canRegrade,
}: {
  check: Review["checks"][number];
  review: Review;
  index: number;
  canRegrade: boolean;
}) {
  const refresh = useRefresh();
  const notify = useNotify();
  const [image, setImage] = useState<string | null>(null);
  const imageContainer = useRef<HTMLElement>(null);
  const imageTrigger = useRef<HTMLButtonElement | null>(null);
  const closeImage = useRef<HTMLButtonElement>(null);
  const rerun = useMutation({
    mutationFn: () =>
      trpcClient.rubrics.regrade.mutate({
        shareId: review.id,
        expectedRevision: review.revision,
        idempotencyKey: idempotencyKey(),
      }),
    onSuccess: () => refresh(),
    onError: (error) => notify(errorText(error, "Grading could not start. Refresh and try again."), { tone: "warn" }),
  });
  const rubric = check.rubric;
  const screenshot = rubric?.screenshots.find((item) => item.id === image);
  useEffect(() => {
    if (!screenshot) return;
    closeImage.current?.focus({ preventScroll: true });
    imageContainer.current?.scrollIntoView({ block: "nearest" });
  }, [screenshot]);
  if (!rubric) return null;
  const pending = rubric.state === "pending" || rerun.isPending;
  const reveal = (kind: "file" | "check", ref: string) => {
    const targetIndex =
      kind === "file"
        ? review.files.findIndex((file) => `${file.repo}/${file.file}` === ref)
        : review.checks.findIndex((item) => item.name === ref);
    if (targetIndex < 0) return;
    const target = document.getElementById(reviewEvidenceId(review.id, kind, targetIndex));
    if (!target) return;
    let parent: HTMLElement | null = target;
    while (parent) {
      if (parent instanceof HTMLDetailsElement) parent.open = true;
      parent = parent.parentElement;
    }
    const summary = target.querySelector("summary");
    summary?.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest" });
  };
  return (
    <details className="rv-check rubric-check" id={reviewEvidenceId(review.id, "check", index)}>
      <summary>
        {pending ? "Done when · Grading…" : check.name}
        {!check.required && " · Optional"}
      </summary>
      <p className="meta rubric-shas">
        Graded against{" "}
        {Object.entries(check.snapshotShas ?? {}).map(([repo, sha], i) => (
          <span key={repo}>
            {i > 0 && ", "}
            <code className="mono" title={`${repo}: ${sha}`}>
              {sha.slice(0, 7)}
            </code>
          </span>
        ))}
      </p>
      {pending ? (
        <p className="meta" role="status">
          Grading…
        </p>
      ) : rubric.error ? (
        <p className="meta" role="status">
          {rubric.error}
        </p>
      ) : (
        <>
          {rubric.grade?.summary && <p className="rubric-summary">{rubric.grade.summary}</p>}
          <ul className="rubric-list rubric-verdicts">
            {rubric.grade?.criteria.map((criterion) => (
              <li key={criterion.index}>
                <span
                  className={`rubric-verdict ${criterion.verdict}`}
                  title={criterion.verdict === "met" ? "Met" : criterion.verdict === "not_met" ? "Not met" : "Unclear"}
                >
                  <Icon
                    name={
                      criterion.verdict === "met" ? "checkCircle" : criterion.verdict === "not_met" ? "close" : "info"
                    }
                    size={15}
                  />
                  <span className="sr-only">
                    {criterion.verdict === "met" ? "Met" : criterion.verdict === "not_met" ? "Not met" : "Unclear"}
                  </span>
                </span>
                <div className="rubric-criterion">
                  <p>{rubric.criteria[criterion.index]}</p>
                  {criterion.reason !== rubric.grade?.summary && <p className="meta">{criterion.reason}</p>}
                  <div className="rubric-evidence">
                    {criterion.evidence.map((evidence, i) => (
                      <button
                        key={`${evidence.kind}-${evidence.ref}-${i}`}
                        type="button"
                        className="rubric-evidence-chip"
                        onClick={(event) => {
                          if (evidence.kind === "screenshot") {
                            imageTrigger.current = event.currentTarget;
                            setImage(evidence.ref);
                          } else reveal(evidence.kind, evidence.ref);
                        }}
                      >
                        <Icon
                          name={evidence.kind === "file" ? "file" : evidence.kind === "check" ? "checkCircle" : "image"}
                          size={12}
                        />
                        {evidence.kind === "screenshot"
                          ? (rubric.screenshots.find((item) => item.id === evidence.ref)?.name ?? evidence.ref)
                          : evidence.ref}
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {screenshot && (
        <figure className="rubric-screenshot" ref={imageContainer}>
          <figcaption>
            {screenshot.name}{" "}
            <button
              type="button"
              className="rubric-text-action"
              ref={closeImage}
              onClick={() => {
                setImage(null);
                imageTrigger.current?.focus();
              }}
            >
              Close image
            </button>
          </figcaption>
          <a href={screenshot.data} download={`${screenshot.name}.png`}>
            <img src={screenshot.data} alt={screenshot.name} />
          </a>
        </figure>
      )}
      {canRegrade && review.status === "review" && (
        <button
          type="button"
          className="button ghost small"
          title={`Up to $${rubric.capUsd.toFixed(2)} from the project budget per grade`}
          disabled={pending}
          onClick={() => rerun.mutate()}
        >
          <Icon name="refresh" size={14} />
          Re-grade · up to ${rubric.capUsd.toFixed(2)}
        </button>
      )}
    </details>
  );
}
