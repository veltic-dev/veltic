import { useQuery } from "@tanstack/react-query";
import { runSummaryContent, type RunSummaryContent, type RunSummaryDraft, type ShareableChanges } from "@veltic/shared";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { idempotencyKey, isCode, trpc, trpcClient } from "../../lib/api.ts";
import { usePeople, useProject } from "../../lib/session.ts";
import { useNotify } from "../../lib/toast.tsx";
import { StField as Field } from "../settings/parts.tsx";
import { useCollaborationMutation } from "../teams/data.ts";
import { SummaryEditor } from "../teams/run-summary.tsx";
import { errorMessage } from "../settings/data.ts";
import { useBoardDialog, useRefresh } from "./shared.tsx";
import { useChanges } from "../agents/hooks.ts";

/* integrations area: one selection flow for review publishing and teammate handoff. */
export function useShareChangesDialog() {
  const dialog = useBoardDialog();
  return (workspaceId: string, handoff = false) =>
    dialog.open({
      title: handoff ? "Hand off to a teammate" : "Share changes for review",
      body: <ShareBody key={`${workspaceId}:${handoff}`} workspaceId={workspaceId} handoff={handoff} />,
      footer: <div id="share-footer" className="share-footer-slot" />,
    });
}
function Actions({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setTarget(document.getElementById("share-footer")));
    return () => cancelAnimationFrame(frame);
  }, []);
  return target && createPortal(children, target);
}
function ShareBody({ workspaceId, handoff }: { workspaceId: string; handoff: boolean }) {
  const changes = useQuery({
    ...trpc.board.shareableChanges.queryOptions({ workspaceId }),
    staleTime: 0,
    refetchInterval: false,
  });
  const dialog = useBoardDialog();
  if (!changes.data)
    return (
      <>
        <p className="meta" role={changes.isError ? "alert" : "status"}>
          {changes.isError
            ? "This workspace couldn't load. Check your access and try again."
            : "Reading your working changes…"}
        </p>
        <Actions>
          <button className="button" onClick={dialog.close}>
            Cancel
          </button>
          {changes.isError && (
            <button className="button" onClick={() => void changes.refetch()}>
              Try again
            </button>
          )}
        </Actions>
      </>
    );
  return (
    <>
      {changes.data.warnings?.map((warning) => (
        <p className="notice warn" role="alert" key={`${warning.repo}:${warning.file}`}>
          {warning.repo} / {warning.file}: {warning.reason}. This file is excluded from sharing.
        </p>
      ))}
      <ShareForm changes={changes.data} handoff={handoff} />
    </>
  );
}
function ShareForm({ changes, handoff }: { changes: ShareableChanges; handoff: boolean }) {
  const tasks = useQuery({
    ...trpc.board.listTasks.queryOptions({ projectId: changes.projectId }),
    refetchInterval: false,
  });
  const workspace = useQuery({
    ...trpc.agents.get.queryOptions({ workspaceId: changes.workspaceId }),
    refetchInterval: false,
  });
  const members = useQuery({
    ...trpc.board.listMembers.queryOptions({ projectId: changes.projectId }),
    enabled: handoff,
    refetchInterval: false,
  });
  const { me } = usePeople();
  const project = useProject(changes.projectId);
  const writable = me?.role !== "viewer" && (project?.currentRole === "admin" || project?.currentRole === "member");
  const notify = useNotify();
  const refresh = useRefresh();
  const dialog = useBoardDialog();
  const draft = useCollaborationMutation("draftSummary");
  const approve = useCollaborationMutation("approveSummary");
  const send = useCollaborationMutation("createHandoff");
  const [step, setStep] = useState<"files" | "summary">("files");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [recipient, setRecipient] = useState("");
  const fileKey = (file: { repo: string; file: string }) => JSON.stringify([file.repo, file.file]);
  const [selected, setSelected] = useState(changes.files.filter((f) => f.selected).map(fileKey));
  const [selectionVersion, setSelectionVersion] = useState<{ revision: number; updatedAt: string } | null>(null);
  const [summaryDraft, setSummaryDraft] = useState<RunSummaryDraft | null>(null);
  const [content, setContent] = useState<RunSummaryContent | null>(null);
  const [attach, setAttach] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [published, setPublished] = useState<{ id: string; taskKey: string } | null>(null);
  const keys = useRef({
    draft: idempotencyKey(),
    share: idempotencyKey(),
    approve: idempotencyKey(),
    handoff: idempotencyKey(),
  });
  const chosenTask = taskId ?? changes.taskId ?? tasks.data?.[0]?.id ?? "";
  const files = selected.map((key) => {
    const [repo, file] = JSON.parse(key) as [string, string];
    return { repo, file };
  });
  const contentChanges = useChanges(changes.workspaceId, workspace.data?.updatedAt);
  const secretFiles = (contentChanges.data?.changes ?? []).flatMap((change) => {
    if (!files.some((file) => file.repo === change.repo && file.file === change.file)) return [];
    const name = /\[secret:([A-Z_][A-Z0-9_]*)\]/.exec(`${change.base}\n${change.content}`)?.[1];
    return name ? [{ ...change, name }] : [];
  });
  const next = async () => {
    if (!workspace.data || !chosenTask || !files.length || secretFiles.length) return;
    setPending(true);
    setError("");
    try {
      const result = await draft.mutateAsync({
        workspaceId: changes.workspaceId,
        expectedRevision: workspace.data.revision,
        idempotencyKey: keys.current.draft,
      });
      setSummaryDraft(result);
      setSelectionVersion({ revision: workspace.data.revision, updatedAt: workspace.data.updatedAt });
      setContent(result.content);
      setStep("summary");
    } catch (cause) {
      setError(errorMessage(cause));
      if (isCode(cause, "PRECONDITION_FAILED")) {
        await workspace.refetch();
        keys.current.draft = idempotencyKey();
      }
    } finally {
      setPending(false);
    }
  };
  const publish = async () => {
    if (!summaryDraft || !content || !workspace.data) return;
    const cleaned = {
      ...content,
      plan: content.plan.map((v) => v.trim()).filter(Boolean),
      commands: content.commands.map((v) => v.trim()).filter(Boolean),
      decisions: content.decisions.map((v) => v.trim()).filter(Boolean),
    };
    const valid = runSummaryContent.safeParse(cleaned);
    if ((attach || handoff) && !valid.success) {
      setError(valid.error.issues[0]?.message ?? "Check the summary fields.");
      return;
    }
    setPending(true);
    setError("");
    let snapshotPublished = Boolean(published);
    try {
      if (handoff) {
        await send.mutateAsync({
          projectId: changes.projectId,
          workspaceId: changes.workspaceId,
          taskId: chosenTask,
          files,
          recipientUserId: recipient,
          summary: valid.success ? valid.data : cleaned,
          expectedRevision: summaryDraft.workspaceRevision,
          expectedUpdatedAt: selectionVersion?.updatedAt,
          idempotencyKey: keys.current.handoff,
        });
        notify("Files and summary handed to your teammate. Your workspace stays private.");
      } else {
        const review =
          published ??
          (await trpcClient.board.shareChanges.mutate({
            workspaceId: changes.workspaceId,
            taskId: chosenTask,
            files,
            expectedRevision: selectionVersion?.revision,
            expectedUpdatedAt: selectionVersion?.updatedAt,
            idempotencyKey: keys.current.share,
          }));
        snapshotPublished = true;
        setPublished(review);
        if (attach && valid.success)
          await approve.mutateAsync({
            summaryId: summaryDraft.id,
            shareId: review.id,
            content: valid.data,
            expectedRevision: summaryDraft.revision,
            idempotencyKey: keys.current.approve,
          });
        notify(`Changes shared on ${review.taskKey} for project review.`);
      }
      refresh("agents");
      dialog.close();
    } catch (cause) {
      setError(errorMessage(cause));
      refresh("agents");
      if (isCode(cause, "PRECONDITION_FAILED") && !snapshotPublished) {
        await workspace.refetch();
        setSummaryDraft(null);
        setContent(null);
        setStep("files");
        keys.current.draft = idempotencyKey();
        keys.current.handoff = idempotencyKey();
        keys.current.share = idempotencyKey();
        setSelected((current) => current.filter((key) => changes.files.some((file) => fileKey(file) === key)));
      }
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <p className="meta">Step {step === "files" ? "1" : "2"} of 2</p>
      {!writable && <p className="notice warn">Members can share changes and hand off to teammates.</p>}
      {secretFiles.map((file) => (
        <p className="notice warn secret-share-refusal" role="alert" key={`${file.repo}:${file.file}`}>
          <span>
            {file.file} contains the value of {file.name}. Remove it, then share again.
          </span>
          <button
            type="button"
            className="text-button"
            onClick={() => {
              dialog.close();
              window.dispatchEvent(
                new CustomEvent("veltic:open-secret-file", {
                  detail: { workspaceId: changes.workspaceId, repo: file.repo, file: file.file },
                }),
              );
            }}
          >
            Open file
          </button>
        </p>
      ))}
      <form
        id="share-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (pending) return;
          void (step === "files" ? next() : publish());
        }}
      >
        <fieldset disabled={pending || !writable} className="share-fields">
          {step === "files" ? (
            <>
              <p>Publish a snapshot of these files to a shared project task. Your live workspace stays private.</p>
              <Field label="Project task">
                <select required value={chosenTask} onChange={(e) => setTaskId(e.target.value)}>
                  {(tasks.data ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.key} · {t.title}
                    </option>
                  ))}
                </select>
              </Field>
              {tasks.isPending && (
                <p className="meta" role="status">
                  Loading project tasks…
                </p>
              )}
              {tasks.isError && (
                <p role="alert">
                  Tasks couldn't load.{" "}
                  <button className="text-button" type="button" onClick={() => void tasks.refetch()}>
                    Try again
                  </button>
                </p>
              )}
              {tasks.data?.length === 0 && <p className="meta">Create a project task before sharing changes.</p>}
              <div className="field">
                <span>Files to share</span>
                {changes.files.length ? (
                  changes.files.map((c) => (
                    <label key={`${c.repo}/${c.file}`} className="check-option">
                      <input
                        type="checkbox"
                        checked={selected.includes(fileKey(c))}
                        onChange={(e) =>
                          setSelected(
                            e.target.checked ? [...selected, fileKey(c)] : selected.filter((key) => key !== fileKey(c)),
                          )
                        }
                      />
                      <span>
                        {c.file}
                        <small>{c.repo}</small>
                      </span>
                    </label>
                  ))
                ) : (
                  <p>No working changes to share.</p>
                )}
              </div>
            </>
          ) : (
            <>
              {handoff && (
                <div className="handoff-recipient">
                  <Field label="To">
                    <select required value={recipient} onChange={(e) => setRecipient(e.target.value)}>
                      <option value="">Choose a teammate</option>
                      {members.data?.members
                        .filter((m) => m.userId !== me?.userId)
                        .map((m) => (
                          <option value={m.userId} key={m.userId}>
                            {m.name}
                          </option>
                        ))}
                    </select>
                  </Field>
                </div>
              )}
              {handoff && members.isPending && (
                <p className="meta" role="status">
                  Loading teammates…
                </p>
              )}
              {handoff && members.isError && (
                <p role="alert">
                  Teammates couldn't load.{" "}
                  <button className="text-button" type="button" onClick={() => void members.refetch()}>
                    Try again
                  </button>
                </p>
              )}
              <h3 className="summary-title">How it was built</h3>
              {content && <SummaryEditor value={content} onChange={setContent} />}
              {!handoff && (
                <label className="hs-switch summary-attach">
                  <input type="checkbox" role="switch" checked={attach} onChange={(e) => setAttach(e.target.checked)} />
                  <span className="hs-switch-track" aria-hidden="true" />
                  <span>Attach to the review</span>
                </label>
              )}
              <p className="meta">
                {handoff
                  ? "They start their own agent with these files. Your conversation and terminals stay private."
                  : "Only this summary is shared, never your conversation."}
              </p>
            </>
          )}
        </fieldset>
        {error && (
          <p className="notice warn" role="alert">
            {published ? `Files are shared. The summary hasn't been attached. ${error}` : error}
          </p>
        )}
      </form>
      <Actions>
        <button className="button" disabled={pending} onClick={dialog.close}>
          {published ? "Close" : "Cancel"}
        </button>
        {step === "summary" && !published && (
          <button
            className="button ghost"
            disabled={pending}
            onClick={() => {
              setStep("files");
              keys.current.draft = idempotencyKey();
              setSelected((current) => current.filter((key) => changes.files.some((file) => fileKey(file) === key)));
            }}
          >
            Back
          </button>
        )}
        <button
          className="button primary"
          type="submit"
          form="share-form"
          disabled={
            pending ||
            !writable ||
            !workspace.data ||
            Boolean(secretFiles.length) ||
            contentChanges.isPending ||
            !files.length ||
            !chosenTask ||
            (step === "summary" && handoff && !recipient)
          }
        >
          {pending
            ? step === "files"
              ? "Drafting…"
              : "Sharing…"
            : step === "files"
              ? "Continue"
              : handoff
                ? "Hand off"
                : published
                  ? "Attach summary"
                  : "Share for review"}
        </button>
      </Actions>
    </>
  );
}
