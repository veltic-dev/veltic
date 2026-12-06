import { useMutation } from "@tanstack/react-query";
import type { ApplyFeedbackResult, Workspace } from "@veltic/shared";
import { useState, type FormEvent } from "react";
import { idempotencyKey, trpcClient } from "../../lib/api.ts";
import { useNotify } from "../../lib/toast.tsx";
import { Field } from "../../lib/ui.tsx";
import { useShareChangesDialog } from "./share.tsx";
import { errorText, useBoardDialog, useRefresh } from "./shared.tsx";

/* Review feedback inside your own workspace (mockups-mvp/reviews.js rvRender and the
   rv-apply-feedback actions). The agents area places this notice at the end of the
   conversation. Applying starts from the reviewed files, keeps a checkpoint of newer
   work, and leaves the published snapshot unchanged until you share a revision. */
const READY = "Private changes updated. Inspect the diff and share a revised snapshot.";

export function ReviewFeedbackNotice({ workspace }: { workspace: Workspace }) {
  const body = workspace.body as { rvFeedback?: unknown; rvReplaces?: unknown };
  const apply = useApplyFeedback();
  const share = useShareChangesDialog();
  if (body.rvFeedback)
    return (
      <div className="notice rv-workspace-notice" data-rv-feedback-notice="">
        <span>Review feedback is ready in this workspace.</span>
        <button className="button small" onClick={() => apply(workspace.id)}>
          Apply review feedback
        </button>
      </div>
    );
  if (body.rvReplaces)
    return (
      <div className="notice rv-workspace-notice" data-rv-revision-notice="">
        <span>Your private revision is ready to inspect.</span>
        <button className="button small" onClick={() => share(workspace.id)}>
          Share revised snapshot
        </button>
      </div>
    );
  return null;
}

export function useApplyFeedback() {
  const dialog = useBoardDialog();
  const notify = useNotify();
  const refresh = useRefresh();
  const apply = useMutation({
    mutationFn: (v: { workspaceId: string; confirm?: string }) =>
      trpcClient.board.applyFeedback.mutate({ ...v, idempotencyKey: idempotencyKey() }),
    onSuccess: (result: ApplyFeedbackResult, v) => {
      refresh("agents");
      if (result.outcome === "blocked") return notify(result.message, { tone: "warn" });
      if (result.outcome === "applied") {
        dialog.close();
        return notify(READY);
      }
      if (result.outcome === "divergent")
        return dialog.open({
          title: "Preserve your newer work",
          body: (
            <>
              <p>
                Your worktree has changed since the reviewed snapshot. Applying this correction starts from the reviewed
                files below. A checkpoint preserves your current attempt.
              </p>
              <ul>
                {result.files.map((f) => (
                  <li key={f}>{f}</li>
                ))}
              </ul>
            </>
          ),
          footer: (
            <>
              <button className="button" onClick={dialog.close}>
                Keep working
              </button>
              <button
                className="button primary"
                onClick={() => apply.mutate({ workspaceId: v.workspaceId, confirm: result.worktree })}
              >
                Save checkpoint and apply feedback
              </button>
            </>
          ),
        });
      dialog.open({
        title: "Edit the review correction",
        body: <CorrectionForm workspaceId={v.workspaceId} file={result.file} content={result.content} />,
        footer: (
          <>
            <button className="button" onClick={dialog.close}>
              Cancel
            </button>
            <button className="button primary" type="submit" form="rv-manual-feedback">
              Save private correction
            </button>
          </>
        ),
      });
    },
    onError: (error) => notify(errorText(error, "The feedback wasn’t applied. Try again."), { tone: "warn" }),
  });
  return (workspaceId: string) => apply.mutate({ workspaceId });
}

function CorrectionForm({ workspaceId, file, content }: { workspaceId: string; file: string; content: string }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const dialog = useBoardDialog();
  const [text, setText] = useState(content);
  const save = useMutation({
    mutationFn: () =>
      trpcClient.board.saveCorrection.mutate({ workspaceId, content: text, idempotencyKey: idempotencyKey() }),
    onSuccess: () => {
      refresh("agents");
      dialog.close();
      notify(READY);
    },
    onError: (error) => notify(errorText(error, "The correction wasn’t saved. Try again."), { tone: "warn" }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <>
      <p>
        This snapshot has no further scripted correction. Enter a specific change to {file}; the existing published
        version stays unchanged.
      </p>
      <form id="rv-manual-feedback" onSubmit={submit}>
        <Field label="Revised file contents">
          <textarea
            className="mono"
            name="content"
            rows={12}
            required
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </form>
    </>
  );
}
