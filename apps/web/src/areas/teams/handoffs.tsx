import { useQuery } from "@tanstack/react-query";
import type { TeammateHandoff } from "@veltic/shared";
import { trpc } from "../../lib/api.ts";
import { usePeople, useProject } from "../../lib/session.ts";
import { useBoardDialog } from "../board/shared.tsx";
import { useStartAgent } from "../agents/open.tsx";
import { useRealtimeScopes } from "../realtime/data.ts";
import { useTeammateHandoffs } from "./data.ts";
import { SummaryContent } from "./run-summary.tsx";

export function useOpenTeammateHandoff() {
  const dialog = useBoardDialog();
  return (handoff: TeammateHandoff) =>
    dialog.open({
      title: "A teammate handed you changes",
      body: <HandoffBody handoff={handoff} />,
      footer: <HandoffActions handoff={handoff} />,
    });
}
function HandoffBody({ handoff }: { handoff: TeammateHandoff }) {
  const { person } = usePeople();
  useRealtimeScopes(handoff.projectId);
  const current = useTeammateHandoffs(handoff.projectId);
  const value = current.data?.find((item) => item.id === handoff.id);
  if (current.isError)
    return (
      <p className="notice warn" role="alert">
        This handoff couldn't load.{" "}
        <button className="text-button" onClick={() => void current.refetch()}>
          Try again
        </button>
      </p>
    );
  if (!value)
    return (
      <p className="meta" role="status">
        {current.isPending ? "Loading handoff…" : "This handoff is no longer available."}
      </p>
    );
  return (
    <>
      <p>
        {person(handoff.senderUserId)?.name ?? "A teammate"} shared {handoff.changes.length}{" "}
        {handoff.changes.length === 1 ? "file" : "files"}
      </p>
      <p className="meta">Start your own agent with these files. Their conversation and terminals stay private.</p>
      {value && value.status !== "pending" && (
        <p className="notice" role="status">
          This handoff is {value.status}.
        </p>
      )}
      <details className="rv-disclosure" open>
        <summary>Published files</summary>
        {handoff.changes.map((change) => (
          <p className="mono" key={`${change.repo}/${change.file}`}>
            {change.repo} / {change.file}
          </p>
        ))}
      </details>
      <details className="rv-disclosure" open>
        <summary>How it was built</summary>
        <SummaryContent content={handoff.summary} />
      </details>
    </>
  );
}
function HandoffActions({ handoff }: { handoff: TeammateHandoff }) {
  const dialog = useBoardDialog();
  const start = useStartAgent();
  const current = useTeammateHandoffs(handoff.projectId);
  const value = current.data?.find((item) => item.id === handoff.id);
  const review = useQuery({
    ...trpc.board.getReview.queryOptions({ shareId: handoff.shareId }),
    refetchInterval: false,
  });
  const tasks = useQuery({
    ...trpc.board.listTasks.queryOptions({ projectId: handoff.projectId }),
    refetchInterval: false,
  });
  const project = useProject(handoff.projectId);
  const { me } = usePeople();
  const task = tasks.data?.find((candidate) => candidate.id === review.data?.taskId);
  const writable = me?.role !== "viewer" && (project?.currentRole === "admin" || project?.currentRole === "member");
  return (
    <>
      {(review.isPending || tasks.isPending) && (
        <span className="na-foot-note" role="status">
          Loading handoff details…
        </span>
      )}
      {(review.isError || tasks.isError) && (
        <span className="na-foot-note" role="alert">
          Details couldn't load.{" "}
          <button
            className="text-button"
            onClick={() => {
              void review.refetch();
              void tasks.refetch();
            }}
          >
            Try again
          </button>
        </span>
      )}
      {!writable && project && <span className="na-foot-note">Members can start agents.</span>}
      <button className="button" onClick={dialog.close}>
        Close
      </button>
      <button
        className="button primary"
        disabled={
          !writable ||
          !value ||
          value.status !== "pending" ||
          !review.data ||
          current.isError ||
          review.isError ||
          tasks.isError
        }
        onClick={() =>
          start({
            projectId: handoff.projectId,
            taskId: review.data?.taskId,
            name: task?.title ?? "Continue shared changes",
            prompt: "Continue from these published files and the approved summary.",
            handoff: value,
          })
        }
      >
        Start my agent
      </button>
    </>
  );
}
